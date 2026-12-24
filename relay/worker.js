// Cloudflare Worker：讓沒有對外入口的遊戲主機也能公開遊玩
//
//   瀏覽器 ⇄（WebSocket／HTTPS）⇄ 這個 Worker ⇄（HTTPS 長輪詢）⇄ bridge.js ⇄ 本機遊戲伺服器
//
// 前端三個檔案由 build.mjs 內嵌進來直接回應；其餘請求排進 Durable Object 的佇列，等 bridge 來拿。
import { ASSETS } from './assets.js';

const POLL_MS = 25_000;
const HTTP_MS = 25_000;
const HOST_GONE_MS = 40_000; // 這麼久沒有 bridge 來拿資料，就當作房間沒開
const FIRST_POLL_MS = 5_000; // 剛啟動時 bridge 若還在，幾乎馬上就會來；等這麼久沒來就是沒開
const MAX_EVENTS = 5000;

const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
const closeCode = code => (code === 1000 || (code >= 3000 && code <= 4999) ? code : 4000);

export class Relay {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    // Durable Object 隨時可能被 Cloudflare 重啟，記憶體歸零但玩家的 WebSocket 還接著。
    // bridge 靠 epoch 分辨「這是重啟後的新佇列」，才不會拿舊編號來要資料而漏掉整批訊息
    this.epoch = crypto.randomUUID();
    this.seq = 0;
    this.events = []; // 還沒被 bridge 確認收到的事件
    this.pollWaiters = [];
    this.httpWaiters = new Map(); // reqId -> resolve
    this.bridge = null;
    this.lastBatch = 0;
    this.lastPollAt = Date.now();
  }

  pushEvent(ev) {
    ev.seq = ++this.seq;
    this.events.push(ev);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    this.wakePolls();
  }

  wakePolls() {
    const waiters = this.pollWaiters;
    this.pollWaiters = [];
    for (const w of waiters) w();
  }

  hostGone() {
    return Date.now() - this.lastPollAt > (this.bridge ? HOST_GONE_MS : FIRST_POLL_MS);
  }

  clientIds() {
    return this.state.getWebSockets().map(ws => this.state.getTags(ws)[0]);
  }

  // bridge 重新啟動：它手上已經沒有原本的連線，請玩家的瀏覽器立刻重連。
  // 舊的連線事件也要丟掉，不然會替早就離開的人重播一次「加入房間」
  adoptBridge(id) {
    if (this.bridge === id) return;
    if (this.bridge) {
      for (const ws of this.state.getWebSockets()) {
        try { ws.close(4000, 'Bridge restarted'); } catch { /* 已經關了 */ }
      }
      this.events = this.events.filter(e => e.type === 'http');
    }
    this.bridge = id;
    this.lastBatch = 0;
  }

  async poll(url) {
    this.adoptBridge(url.searchParams.get('bridge') || 'legacy');
    this.lastPollAt = Date.now();
    const sameEpoch = url.searchParams.get('epoch') === this.epoch;
    const since = sameEpoch ? Number(url.searchParams.get('since')) || 0 : 0;
    this.events = this.events.filter(e => e.seq > since); // since 之前的都確認收到了
    const deadline = Date.now() + POLL_MS;
    while (sameEpoch && !this.events.length) {
      const remain = deadline - Date.now();
      if (remain <= 0) break;
      await new Promise(resolve => {
        const t = setTimeout(resolve, remain);
        this.pollWaiters.push(() => { clearTimeout(t); resolve(); });
      });
    }
    this.lastPollAt = Date.now();
    const reply = { epoch: this.epoch, events: this.events, cursor: this.events.at(-1)?.seq ?? since };
    // 佇列剛重來、或閒著沒事時順便對一次名單，讓 bridge 收掉已經離開的人
    if (!sameEpoch || !this.events.length) reply.clients = this.clientIds();
    return json(reply);
  }

  async send(request) {
    const body = await request.json();
    this.adoptBridge(body.bridge || 'legacy');
    // 回應在半路遺失時 bridge 會重送同一批，已經處理過的就不再送給玩家
    if (body.batch) {
      if (body.batch <= this.lastBatch) return json({ ok: true, duplicate: true });
      this.lastBatch = body.batch;
    }
    for (const item of body.items || []) {
      if (item.kind === 'http') {
        this.httpWaiters.get(item.reqId)?.(item);
        continue;
      }
      for (const ws of this.state.getWebSockets(item.clientId)) {
        try {
          if (item.kind === 'close') ws.close(closeCode(item.code), item.reason || '');
          else ws.send(item.data);
        } catch { /* 玩家剛好離線 */ }
      }
    }
    return json({ ok: true });
  }

  async http(request, url) {
    const closed = () => json({ error: '房間目前沒有開，請稍後再試' }, 503);
    if (this.hostGone()) return closed();
    const reqId = crypto.randomUUID();
    const body = request.method === 'GET' || request.method === 'HEAD' ? null : await request.text();
    const result = await new Promise(resolve => {
      const t = setTimeout(() => resolve(null), HTTP_MS);
      const early = setTimeout(() => { if (this.hostGone()) resolve(null); }, FIRST_POLL_MS + 100);
      this.httpWaiters.set(reqId, r => { clearTimeout(t); clearTimeout(early); resolve(r); });
      this.pushEvent({
        type: 'http',
        reqId,
        method: request.method,
        path: url.pathname + url.search,
        body,
        contentType: request.headers.get('Content-Type') || '',
      });
    });
    this.httpWaiters.delete(reqId);
    if (!result) {
      this.events = this.events.filter(e => e.reqId !== reqId); // 沒人在等了，別讓主機晚點才執行
      return this.hostGone() ? closed() : json({ error: '遊戲主機沒有回應，請稍後再試' }, 504);
    }
    const payload = result.base64 ? Uint8Array.from(atob(result.body), c => c.charCodeAt(0)) : result.body;
    return new Response(request.method === 'HEAD' ? null : payload, {
      status: result.status || 200,
      headers: { 'content-type': result.contentType || 'application/json', 'cache-control': 'no-store' },
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      const [client, server] = Object.values(new WebSocketPair());
      const clientId = crypto.randomUUID();
      this.state.acceptWebSocket(server, [clientId]);
      this.pushEvent({ type: 'connect', clientId, path: url.pathname + url.search });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname.startsWith('/relay/')) {
      if (!this.env.RELAY_KEY || request.headers.get('Authorization') !== `Bearer ${this.env.RELAY_KEY}`) {
        return new Response('unauthorized', { status: 401 });
      }
      if (url.pathname === '/relay/poll') return this.poll(url);
      if (url.pathname === '/relay/send' && request.method === 'POST') return this.send(request);
      return new Response('not found', { status: 404 });
    }
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/logs/') || url.pathname === '/health') {
      return this.http(request, url);
    }
    return new Response('not found', { status: 404 });
  }

  webSocketMessage(ws, message) {
    const [clientId] = this.state.getTags(ws);
    const data = typeof message === 'string' ? message : new TextDecoder().decode(message);
    this.pushEvent({ type: 'msg', clientId, data });
  }

  webSocketClose(ws, code) {
    const [clientId] = this.state.getTags(ws);
    this.pushEvent({ type: 'close', clientId });
    try { ws.close(closeCode(code)); } catch { /* 已經關了 */ }
  }

  webSocketError(ws) {
    const [clientId] = this.state.getTags(ws);
    this.pushEvent({ type: 'close', clientId });
  }
}

const unpacked = new Map(); // 解壓縮一次就留著重複用
async function serveAsset(asset, request) {
  const headers = { 'content-type': asset.type, etag: asset.etag, 'cache-control': 'no-cache' };
  if ((request.headers.get('If-None-Match') || '').includes(asset.etag)) return new Response(null, { status: 304, headers });
  if (!unpacked.has(asset)) {
    const gz = Uint8Array.from(atob(asset.gzip), c => c.charCodeAt(0));
    unpacked.set(asset, await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  }
  return new Response(request.method === 'HEAD' ? null : unpacked.get(asset), { headers });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const asset = ASSETS[pathname === '/' ? '/index.html' : pathname];
    if (asset && (request.method === 'GET' || request.method === 'HEAD')) return serveAsset(asset, request);
    return env.RELAY.get(env.RELAY.idFromName('draw-guess')).fetch(request);
  },
};
