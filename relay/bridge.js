// 遊戲主機端的橋接程式：用 HTTPS 長輪詢把 Worker 收到的玩家連線接到本機遊戲伺服器。
//
//   RELAY_URL=https://….workers.dev node relay/bridge.js
//
// 金鑰放在環境變數 RELAY_KEY，或 RELAY_KEY_FILE 指定的檔案（預設 relay/.relay-key，不會進 git）。
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';

const RELAY = (process.env.RELAY_URL || '').replace(/\/+$/, '');
const LOCAL = process.env.LOCAL_URL || 'http://127.0.0.1:3000';
const KEY = (process.env.RELAY_KEY
  || readFileSync(process.env.RELAY_KEY_FILE || new URL('./.relay-key', import.meta.url), 'utf8')).trim();
if (!RELAY) throw new Error('請設定 RELAY_URL');

const BRIDGE_ID = crypto.randomUUID();
const headers = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const POLL_TIMEOUT_MS = 35_000;
const SEND_TIMEOUT_MS = 8_000;
const GIVE_UP_MS = 30_000; // 送不出去超過這麼久就放棄，改請玩家重連拿最新狀態

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ===== 遊戲伺服器 → 玩家：一次只送一批，保證順序；失敗就重送同一批 =====
const clients = new Map(); // clientId -> { ws, open, queue }
let outbox = [];
let sending = false;
let batchNo = 0;

function queueOut(item) {
  outbox.push(item);
  if (!sending) flush();
}

async function flush() {
  sending = true;
  await sleep(5); // 同一瞬間廣播給多人的訊息併成一批
  while (outbox.length) {
    const items = outbox;
    outbox = [];
    const body = JSON.stringify({ bridge: BRIDGE_ID, batch: ++batchNo, items });
    const startedAt = Date.now();
    for (let tries = 0; ; tries++) {
      try {
        const res = await fetch(`${RELAY}/relay/send`, { method: 'POST', headers, body, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
        await res.arrayBuffer();
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        break;
      } catch (e) {
        if (Date.now() - startedAt > GIVE_UP_MS) {
          log(`送出失敗已放棄 ${items.length} 則：${e.message}`);
          outbox = [];
          for (const id of [...clients.keys()]) dropClient(id, true);
          break;
        }
        log(`送出失敗，重試第 ${tries + 1} 次：${e.message}`);
        await sleep(Math.min(100 * 2 ** tries, 2_000));
      }
    }
  }
  sending = false;
}

// ===== 玩家 → 遊戲伺服器 =====
function dropClient(clientId, tellPlayer = false) {
  const entry = clients.get(clientId);
  clients.delete(clientId);
  try { entry?.ws.close(); } catch { /* 還沒接通 */ }
  if (tellPlayer) queueOut({ kind: 'close', clientId, code: 4000, reason: 'Reconnect' });
}

function handleConnect({ clientId, path }) {
  if (clients.has(clientId)) return;
  const ws = new WebSocket(LOCAL.replace(/^http/, 'ws') + path);
  const entry = { ws, open: false, queue: [] };
  clients.set(clientId, entry);
  ws.on('open', () => {
    entry.open = true;
    for (const m of entry.queue) ws.send(m);
    entry.queue = [];
  });
  ws.on('message', data => {
    if (clients.get(clientId) === entry) queueOut({ kind: 'msg', clientId, data: data.toString() });
  });
  // 遊戲伺服器那頭斷了要讓玩家知道，瀏覽器才會馬上重連，而不是對著空氣說話
  ws.on('close', (code, reason) => {
    if (clients.get(clientId) !== entry) return;
    clients.delete(clientId);
    queueOut({ kind: 'close', clientId, code, reason: reason.toString() });
  });
  ws.on('error', () => {}); // 之後一定會收到 close
}

function handleMessage({ clientId, data }) {
  const entry = clients.get(clientId);
  if (!entry) return queueOut({ kind: 'close', clientId, code: 4000, reason: 'Reconnect' });
  if (entry.open) entry.ws.send(data);
  else entry.queue.push(data);
}

async function handleHttp({ reqId, method, path, body, contentType }) {
  try {
    const res = await fetch(LOCAL + path, {
      method,
      headers: contentType ? { 'content-type': contentType } : {},
      body: body || undefined,
      signal: AbortSignal.timeout(28_000),
    });
    const type = res.headers.get('content-type') || 'application/json';
    const base64 = !/^text\/|json|javascript|svg/.test(type); // 圖檔用 base64 轉送，才不會被當文字弄壞
    const raw = Buffer.from(await res.arrayBuffer());
    queueOut({ kind: 'http', reqId, status: res.status, body: raw.toString(base64 ? 'base64' : 'utf8'), base64, contentType: type });
  } catch (e) {
    log(`本機遊戲伺服器沒有回應：${e.message}`);
    queueOut({ kind: 'http', reqId, status: 502, body: '{"error":"遊戲主機沒有回應，請稍後再試"}', contentType: 'application/json' });
  }
}

const handlers = { connect: handleConnect, msg: handleMessage, close: ev => dropClient(ev.clientId), http: handleHttp };

let epoch = '';
let cursor = 0;
let fails = 0;
log('bridge 啟動', RELAY, '→', LOCAL);
while (true) {
  try {
    const q = new URLSearchParams({ bridge: BRIDGE_ID, epoch, since: cursor });
    const res = await fetch(`${RELAY}/relay/poll?${q}`, { headers, signal: AbortSignal.timeout(POLL_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (fails) log('已恢復');
    fails = 0;
    if (epoch && data.epoch !== epoch) log('中繼重新啟動過，接上新的佇列');
    epoch = data.epoch;
    cursor = data.cursor;
    if (data.clients) {
      const alive = new Set(data.clients);
      for (const id of [...clients.keys()]) if (!alive.has(id)) dropClient(id);
    }
    for (const ev of data.events) {
      try { handlers[ev.type]?.(ev); } catch (e) { log(`處理 ${ev.type} 失敗：${e.message}`); }
    }
  } catch (e) {
    fails++;
    log(`輪詢失敗第 ${fails} 次：${e.message}`);
    await sleep(Math.min(200 * 2 ** (fails - 1), 3_000));
  }
}
