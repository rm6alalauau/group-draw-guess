// 群組專用你畫我猜 · HTTP + WebSocket 伺服器（純繁體中文）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { loadEnv } from './env.js';
import { getProviderStatus, listAllProviderModels } from './ai-providers.js';
import { GameEngine } from './game-engine.js';
import { BotRunner } from './bot-runner.js';
import { renderCanvasToPng, hasVisibleInk } from './canvas-render.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
loadEnv(ROOT);

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PASSCODE = (process.env.ROOM_PASSCODE || '').trim();
const ADMIN_PASSCODE = (process.env.ADMIN_PASSCODE || '').trim();
const PUBLIC_DIR = path.join(ROOT, 'public');
const LOG_DIR = path.join(ROOT, 'logs');

const providerStatus = getProviderStatus();
const engine = new GameEngine({ rootDir: ROOT, providerStatus, adminPasscode: ADMIN_PASSCODE });
const botRunner = new BotRunner(engine);

// 簡易 IP 密碼錯誤防爆破限流（每分鐘最多 12 次失敗嘗試）
const authFailsByIp = new Map();
function getClientIp(req) {
  const remote = req.socket?.remoteAddress || 'unknown';
  // 只有連線來自本機／內網代理時才採信 X-Forwarded-For，並取最後一段（代理自己加上的），避免偽造標頭繞過限流
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()
    && /^(::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|^::1$|^f[cd]/i.test(remote)) {
    return fwd.split(',').at(-1).trim();
  }
  return remote;
}
function checkAuthRateLimit(ip) {
  const now = Date.now();
  const entry = authFailsByIp.get(ip);
  if (!entry || now - entry.windowStart > 60_000) return true;
  return entry.count < 12;
}
function recordAuthFail(ip) {
  const now = Date.now();
  const entry = authFailsByIp.get(ip);
  if (!entry || now - entry.windowStart > 60_000) {
    authFailsByIp.set(ip, { count: 1, windowStart: now });
  } else {
    entry.count++;
  }
}
// 房間密碼檢查（真人與外部 Agent 共用）。通過回傳 null，否則回傳要給前端的錯誤
function checkRoomPasscode(req, passcode) {
  if (!PASSCODE) return null;
  const given = String(passcode ?? '').trim();
  if (!given) return { status: 401, error: '請輸入房間通關密碼' }; // 沒填不算猜錯，不計入限流
  const ip = getClientIp(req);
  if (!checkAuthRateLimit(ip)) return { status: 429, error: '嘗試次數過多，請 1 分鐘後再試' };
  if (given === PASSCODE) return null;
  recordAuthFail(ip);
  return { status: 401, error: '房間通關密碼錯誤' };
}

// 外部 AI Agent（如 Muse）長輪詢等候佇列
const agentWaiters = new Set();
function notifyAgentWaiters() {
  for (const w of agentWaiters) w.check();
}
function waitForAgentTurn(playerId, gameId, afterRound, res) {
  const ready = () => {
    const g = engine.game;
    const r = engine.round;
    if (gameId && g && g.id !== gameId) return true;
    if (gameId && !g) return true;
    if (g && engine.matchOver() && r?.phase === 'ended' && r.no > afterRound) return true;
    return Boolean(r && r.phase === 'drawing' && r.no > afterRound);
  };
  if (ready() || res.destroyed) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timeout);
      agentWaiters.delete(waiter);
      res.off('close', finish);
      resolve();
    };
    // 最多掛起 55 秒後回傳目前狀態，避免反向代理或 curl 超時中斷，Agent 收到後可再重連
    const timeout = setTimeout(finish, 55_000);
    const waiter = { playerId, check: () => { if (ready()) finish(); } };
    agentWaiters.add(waiter);
    res.once('close', finish);
  });
}
engine.on('broadcast', notifyAgentWaiters);
engine.on('round-start', notifyAgentWaiters);
engine.on('round-end', notifyAgentWaiters);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sendJson(res, obj, status = 200) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', c => {
      total += c.length;
      if (total > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error('請求內容過大'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const text = await readBody(req);
  let body;
  try {
    body = JSON.parse(text || '{}');
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const err = new Error('請求內容必須是 JSON 物件');
    err.status = 400;
    throw err;
  }
  return body;
}

function sendNeedJoin(res, token) {
  return engine.kickedTokens.has(token)
    ? sendJson(res, { error: '你已被管理員移出房間', code: 'KICKED' }, 403)
    : sendJson(res, { error: '請先加入房間' }, 401);
}

// HTTP 備援請求也視為在線呼吸，確保無 WS 環境下同樣有房主與在線狀態
function touchHuman(human) {
  human.hasConfirmedTransport = true;
  human.lastSeen = Date.now();
  if (!human.connected) engine.setHumanConnected(human.id, true);
}

// 前端檔案放記憶體並預先壓縮；沒改過就回 304，手機重新整理不用整包重抓
const assetCache = new Map();
function loadAsset(file, stat) {
  const cached = assetCache.get(file);
  if (cached?.mtimeMs === stat.mtimeMs) return cached;
  const raw = fs.readFileSync(file);
  const asset = {
    mtimeMs: stat.mtimeMs,
    raw,
    gzip: zlib.gzipSync(raw),
    etag: `"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`,
  };
  assetCache.set(file, asset);
  return asset;
}

function serveStatic(pathname, req, res) {
  const isReplay = pathname.startsWith('/logs/');
  const base = isReplay ? LOG_DIR : PUBLIC_DIR;
  let rel;
  try {
    rel = isReplay
      ? decodeURIComponent(pathname.slice('/logs/'.length))
      : pathname === '/'
        ? 'index.html'
        : decodeURIComponent(pathname.slice(1));
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }

  const file = path.resolve(base, rel);
  if (!file.startsWith(base + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  // 回放安全檢查：只允許讀取已結束的回合 JSON，不可偷看進行中的題目
  if (isReplay) {
    const validRel = /^\d{8}-\d{6}-\d{3}\/round-\d{2,}\.json$/.test(rel.replace(/\\/g, '/'));
    const activeRoundFile = engine.game && engine.round && engine.round.phase !== 'ended'
      ? path.join(engine.gameDir(), engine.roundFile(engine.round.no))
      : null;
    if (!validRel || (activeRoundFile && file === activeRoundFile)) {
      res.writeHead(404);
      return res.end('Not found');
    }
  }

  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    res.writeHead(404);
    return res.end('Not found');
  }

  const type = MIME_TYPES[path.extname(file)] || 'application/octet-stream';
  if (!isReplay) {
    const asset = loadAsset(file, stat);
    const headers = { 'content-type': type, 'cache-control': 'no-cache', etag: asset.etag, vary: 'accept-encoding' };
    if (req.headers['if-none-match'] === asset.etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, gzip ? { ...headers, 'content-encoding': 'gzip' } : headers);
    return res.end(gzip ? asset.gzip : asset.raw);
  }

  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    if (!URL.canParse(req.url, 'http://localhost')) return sendJson(res, { error: '網址格式錯誤' }, 400);
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/bootstrap' && req.method === 'GET') {
      return sendJson(res, {
        passcodeRequired: Boolean(PASSCODE),
        adminPasswordEnabled: Boolean(ADMIN_PASSCODE),
        providers: providerStatus,
        themes: [...engine.themes.values()].map(t => ({
          id: t.id,
          name: t.name,
          description: t.description,
          count: t.words.length,
        })),
      });
    }

    if (url.pathname === '/api/admin/auth' && req.method === 'POST') {
      const ip = getClientIp(req);
      if (!checkAuthRateLimit(ip)) {
        return sendJson(res, { error: '嘗試次數過多，請 1 分鐘後再試' }, 429);
      }
      const body = await readJson(req);
      const human = engine.authHumanToken(body.token);
      if (!human) return sendJson(res, { error: '請先加入房間' }, 401);
      try {
        const resAuth = engine.authenticateAdmin(human.id, body.passcode);
        touchHuman(human);
        return sendJson(res, { ...resAuth, state: engine.stateForClient(human.id) });
      } catch (err) {
        if (err.status === 401) recordAuthFail(ip);
        throw err;
      }
    }

    if (url.pathname === '/api/models' && req.method === 'GET') {
      const token = url.searchParams.get('token');
      if (!engine.authHumanToken(token)) {
        return sendJson(res, { error: '請先加入房間' }, 401);
      }
      const force = url.searchParams.get('refresh') === '1';
      const providers = await listAllProviderModels(force);
      return sendJson(res, { providers, personas: engine.personas });
    }

    if (url.pathname === '/api/join' && req.method === 'POST') {
      const body = await readJson(req);
      // 已持有效 token 重連時免再輸密碼
      const existing = body.token ? engine.authHumanToken(body.token) : null;
      const denied = existing ? null : checkRoomPasscode(req, body.passcode);
      if (denied) return sendJson(res, { error: denied.error }, denied.status);
      const player = engine.joinHuman({
        name: body.name,
        color: body.color,
        token: body.token,
        clientId: body.clientId,
      });
      return sendJson(res, {
        ok: true,
        playerId: player.id,
        token: player.token,
        name: player.name,
        color: player.color,
        isHost: player.isHost,
        state: engine.stateForClient(player.id),
      });
    }

    if (url.pathname === '/api/room-state' && req.method === 'GET') {
      const token = url.searchParams.get('token');
      const human = engine.authHumanToken(token);
      if (!human) return sendNeedJoin(res, token);
      touchHuman(human);
      let cursor = null;
      try { cursor = JSON.parse(url.searchParams.get('cursor') || 'null'); } catch { /* 格式不對就送完整狀態 */ }
      return sendJson(res, engine.stateForClient(human.id, cursor, { live: true }));
    }

    if (url.pathname === '/api/action' && req.method === 'POST') {
      const body = await readJson(req);
      const token = body.token || url.searchParams.get('token');
      const human = engine.authHumanToken(token);
      if (!human) return sendNeedJoin(res, token);
      touchHuman(human);
      const result = dispatchPlayerCommand(human.id, body, null);
      if (body.type === 'leave') return sendJson(res, { ok: true });
      return sendJson(res, { ok: true, ...result, state: engine.stateForClient(human.id, body.cursor || null) });
    }

    // .b64 版給連線會弄壞二進位內容的外部 Agent（例如經文字中繼連進來的）：同一張圖包成 JSON
    if ((url.pathname === '/api/canvas.png' || url.pathname === '/api/canvas.b64') && req.method === 'GET') {
      const token = url.searchParams.get('token');
      if (!engine.authAnyToken(token)) {
        return sendJson(res, { error: '請先加入房間（token 無效）' }, 401);
      }
      const png = renderCanvasToPng(engine.round?.actions || [], Date.now(), 1.0);
      if (url.pathname === '/api/canvas.b64') {
        return sendJson(res, { ok: true, contentType: 'image/png', base64: png.toString('base64') });
      }
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      return res.end(png);
    }

    // ===== 外部 AI Agent HTTP 參賽介面（如 Muse 免 API Key 直接參賽） =====
    if (url.pathname === '/api/agent/join' && req.method === 'POST') {
      const body = await readJson(req);
      const existing = body.token ? engine.authAnyToken(body.token) : null;
      const denied = existing ? null : checkRoomPasscode(req, body.passcode);
      if (denied) return sendJson(res, { error: denied.error }, denied.status);
      const agent = engine.joinExternalAgent({
        name: body.name || 'Muse',
        color: body.color,
        model: body.model || 'Muse Agent',
        nickname: body.nickname || body.name || 'Muse',
        style: body.style || '',
        token: body.token,
      });
      return sendJson(res, {
        ok: true,
        playerId: agent.id,
        token: agent.token,
        name: agent.name,
        message: '已加入房間！請呼叫 GET /api/state?token=...&wait=1&afterRound=0 等待房主開局',
      });
    }

    if (url.pathname === '/api/state' && req.method === 'GET') {
      const token = url.searchParams.get('token');
      const player = engine.authAnyToken(token);
      if (!player) return sendJson(res, { error: 'token 無效' }, 401);

      const gameId = url.searchParams.get('gameId') || '';
      const wait = url.searchParams.get('wait');
      if (wait && wait !== '0') {
        const afterRound = Number(url.searchParams.get('afterRound') ?? 0);
        if (!Number.isSafeInteger(afterRound) || afterRound < 0) {
          return sendJson(res, { error: 'afterRound 必須是非負整數' }, 400);
        }
        await waitForAgentTurn(player.id, gameId, afterRound, res);
        if (res.destroyed) return;
      }
      return sendJson(res, engine.agentStateFor(player.id, hasVisibleInk));
    }

    if (url.pathname === '/api/draw' && req.method === 'POST') {
      const body = await readJson(req);
      const player = engine.authAnyToken(body.token || url.searchParams.get('token'));
      if (!player) return sendJson(res, { error: 'token 無效' }, 401);
      if (body.gameId && engine.game?.id !== body.gameId) {
        return sendJson(res, { error: '比賽已切換，請重新查看 /api/state' }, 409);
      }
      if (body.round !== undefined && Number(body.round) !== (engine.round?.no ?? 0)) {
        return sendJson(res, { error: '輪次已切換，請重新查看 /api/state' }, 409);
      }
      const result = engine.draw(player.id, body.actions);
      if (body.say) engine.say(player.id, body.say);
      return sendJson(res, result);
    }

    if (url.pathname === '/api/guess' && req.method === 'POST') {
      const body = await readJson(req);
      const player = engine.authAnyToken(body.token || url.searchParams.get('token'));
      if (!player) return sendJson(res, { error: 'token 無效' }, 401);
      if (body.gameId && engine.game?.id !== body.gameId) {
        return sendJson(res, { error: '比賽已切換，請重新查看 /api/state' }, 409);
      }
      if (body.round !== undefined && Number(body.round) !== (engine.round?.no ?? 0)) {
        return sendJson(res, { error: '輪次已切換，請重新查看 /api/state' }, 409);
      }
      if (body.say) engine.say(player.id, body.say);
      return sendJson(res, engine.guess(player.id, body.text));
    }

    if (url.pathname === '/api/say' && req.method === 'POST') {
      const body = await readJson(req);
      const player = engine.authAnyToken(body.token || url.searchParams.get('token'));
      if (!player) return sendJson(res, { error: 'token 無效' }, 401);
      return sendJson(res, engine.say(player.id, body.text));
    }

    if (url.pathname === '/health') {
      return sendJson(res, {
        ok: true,
        humans: engine.humans.size,
        phase: engine.round?.phase || 'lobby',
        providers: providerStatus,
      });
    }

    return serveStatic(url.pathname, req, res);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[HTTP 錯誤]', err);
    sendJson(res, { error: err.message || '伺服器錯誤' }, status);
  }
});

// 反向代理會重用連線；Node 預設 5 秒就關閒置連線，容易撞出偶發 502
server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

// ===== WebSocket 即時同步 =====
// 關閉 perMessageDeflate，避免部分雲端反向代理／Tunnel 壓縮幀卡住或丟失
const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: false, maxPayload: 1024 * 1024 });
const socketsByPlayer = new Map(); // playerId -> Set<ws>（同一人可同時開多個分頁）
const OFFLINE_GRACE_MS = 6_000; // 重新整理、切換網路造成的短暫斷線不通知全房
const MAX_TABS = 6;
const BACKLOG_STATE = 512 * 1024; // 對方網路太慢、還有這麼多資料沒送完時先不塞，等消化完再補差異
const BACKLOG_LIVE = 64 * 1024; // 即時筆畫預覽可以掉，門檻低一點

function sendWs(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    } catch (err) {
      console.error('[WS 傳送失敗]', err.message);
    }
  }
}

function* allSockets() {
  for (const set of socketsByPlayer.values()) yield* set;
}

// 每條連線記住自己同步到哪（ws.cursor），只送之後新增的筆畫與聊天。
// ws.delta 為 false 的是更新前就開著的舊版前端，維持送完整狀態。
function sendState(ws) {
  if (ws.readyState !== ws.OPEN) return;
  if (ws.bufferedAmount > BACKLOG_STATE) {
    ws.dirty = true;
    return;
  }
  try {
    const state = engine.stateForClient(ws.playerId, ws.delta ? ws.cursor : null);
    ws.cursor = state.cursor;
    ws.dirty = false;
    sendWs(ws, { type: 'state', data: state });
  } catch (err) {
    console.error(`[傳送狀態失敗 ${ws.playerId}]`, err.message);
  }
}

// 同一瞬間的多次變動合併成一次廣播
let broadcastTimer = null;
engine.on('broadcast', () => {
  broadcastTimer ??= setTimeout(() => {
    broadcastTimer = null;
    for (const ws of allSockets()) sendState(ws);
  }, 25);
});

setInterval(() => {
  for (const ws of allSockets()) if (ws.dirty) sendState(ws);
}, 250);

engine.on('actions-added', ({ actions, drawer, roundUid }) => {
  const firstId = actions[0].id;
  const lastId = actions.at(-1).id;
  const msg = JSON.stringify({ type: 'actions', actions, drawer, round: roundUid, serverNow: Date.now() });
  for (const ws of allSockets()) {
    if (!ws.delta) {
      sendWs(ws, msg);
    } else if (ws.bufferedAmount > BACKLOG_STATE) {
      ws.dirty = true;
    } else if (ws.cursor?.round === roundUid && ws.cursor.actions === firstId - 1) {
      sendWs(ws, msg);
      ws.cursor = { ...ws.cursor, actions: lastId };
    } else {
      sendState(ws); // 中間有缺，直接補差異
    }
  }
});

engine.on('live-stroke', ({ drawer, stroke, patch }) => {
  const full = JSON.stringify({ type: 'live_stroke', drawer, stroke });
  const part = patch ? JSON.stringify({ type: 'live_stroke', drawer, patch }) : full;
  for (const ws of allSockets()) {
    if (ws.playerId === drawer || ws.bufferedAmount > BACKLOG_LIVE) continue;
    sendWs(ws, ws.delta ? part : full);
  }
});

// 通知該玩家的所有分頁後關閉（被踢或在其他分頁按了離開）
function closePlayerSockets(playerId, { code, closeCode, message, except = null }) {
  for (const client of socketsByPlayer.get(playerId) || []) {
    if (client !== except) sendWs(client, { type: 'error', code, message });
    setTimeout(() => { try { client.close(closeCode, code); } catch { /* ignore */ } }, 50);
  }
  socketsByPlayer.delete(playerId);
}

// 最後一條 WS 關閉後先等一下：很快連回來，或改用 HTTP 備援在輪詢，都不算離線
function scheduleOffline(playerId) {
  const human = engine.humans.get(playerId);
  if (!human) return;
  const closedAt = Date.now();
  human.lastSeen = closedAt;
  setTimeout(() => {
    if (socketsByPlayer.has(playerId)) return;
    const h = engine.humans.get(playerId);
    if (h?.connected && h.lastSeen <= closedAt) engine.setHumanConnected(playerId, false);
  }, OFFLINE_GRACE_MS);
}

engine.on('kicked', ({ targetId }) => {
  closePlayerSockets(targetId, { code: 'KICKED', closeCode: 4002, message: '你已被管理員移出房間' });
});

const recentChatIds = new Map(); // playerId -> 最近處理過的聊天 cid
engine.on('human-removed', id => recentChatIds.delete(id));

// 統一指令分派（同時給 WebSocket 與 HTTP /api/action 備援共用）
function dispatchPlayerCommand(playerId, msg, ws) {
  let toastPayload = null;
  const replyToast = (level, message) => {
    toastPayload = { level, message };
    if (ws) sendWs(ws, { type: 'toast', level, message });
  };

  switch (msg.type) {
    case 'ping':
      if (ws) sendWs(ws, { type: 'pong', t: msg.t, serverNow: Date.now() });
      return { serverNow: Date.now() };
    case 'sync':
      if (ws) {
        ws.cursor = null;
        sendState(ws);
      }
      return {};
    case 'update_settings':
      engine.updateSettings(playerId, msg.settings || {});
      return {};
    case 'add_bot': {
      const added = engine.addBot(playerId, { provider: msg.provider, model: msg.model });
      replyToast('ok', `已加入 AI 模型：${added.name}`);
      return { toast: toastPayload };
    }
    case 'remove_bot':
      engine.removeBot(playerId, msg.botId);
      replyToast('', '已移除該 AI 模型');
      return { toast: toastPayload };
    case 'admin_claim_host':
      engine.adminClaimHost(playerId);
      replyToast('ok', '已接管房主權限');
      return { toast: toastPayload };
    case 'admin_halt_ai':
      engine.adminSetAiHalted(playerId, Boolean(msg.halted));
      replyToast(msg.halted ? 'err' : 'ok', msg.halted ? '已緊急停止所有 AI 並暫停自動流程' : '已解除 AI 煞車');
      return { toast: toastPayload };
    case 'admin_clear_bots':
      engine.adminClearBots(playerId);
      replyToast('ok', '已移除所有 API AI 模型');
      return { toast: toastPayload };
    case 'admin_reset_lobby':
      engine.adminResetLobby(playerId);
      replyToast('ok', '已強制結束並重置大廳');
      return { toast: toastPayload };
    case 'admin_shutdown':
      engine.assertAdmin(playerId);
      botRunner.stopAll();
      for (const client of allSockets()) {
        sendWs(client, { type: 'toast', level: 'err', message: '管理員已關閉伺服器' });
      }
      console.log('[管理員] 收到安全關閉伺服器指令，正在結束程式…');
      setTimeout(shutdown, 300);
      return { toast: { level: 'err', message: '管理員已關閉伺服器' } };
    case 'start_match':
      engine.startMatch(playerId);
      return {};
    case 'return_lobby':
      engine.returnToLobby(playerId);
      return {};
    case 'new_round':
      engine.newRound(playerId, msg.drawer || undefined);
      return {};
    case 'force_start':
      engine.forceStartRound(playerId);
      return {};
    case 'end_round':
      engine.endRound(playerId);
      return {};
    case 'toggle_auto':
      engine.toggleAutoPause(playerId, msg.paused);
      return {};
    case 'transfer_host':
      engine.transferHost(playerId, msg.targetId);
      return {};
    case 'kick_player': {
      const kicked = engine.kickPlayer(playerId, msg.targetId);
      replyToast('ok', `已將「${kicked.name}」移出房間`);
      return { toast: toastPayload };
    }
    case 'choose_word':
      engine.chooseWord(playerId, msg.word);
      return {};
    case 'reroll_words':
      engine.rerollWords(playerId, msg.left);
      return {};
    case 'mark_unknown':
      engine.markUnknown(playerId, { round: msg.round, unknown: Boolean(msg.unknown) });
      return {};
    case 'submit_word':
      replyToast('ok', engine.submitWord(playerId, msg));
      return { toast: toastPayload };
    case 'remove_word':
      engine.removeSubmittedWord(playerId, msg.word);
      return {};
    case 'draw':
      engine.draw(playerId, msg.actions);
      return {};
    case 'live_stroke':
      engine.updateLiveStroke(playerId, msg.stroke);
      return {};
    case 'chat': {
      // 處理完回報「收到了」；玩家端沒等到就會補送，所以同一句（cid 相同）只處理一次
      const cid = typeof msg.cid === 'string' ? msg.cid.slice(0, 40) : '';
      const seen = recentChatIds.get(playerId) || [];
      const ack = retry => { if (cid && ws) sendWs(ws, { type: 'chat_ack', cid, retry }); };
      if (cid && seen.includes(cid)) {
        ack(false);
        return {};
      }
      let res;
      try {
        res = engine.chatOrGuess(playerId, msg.text);
      } catch (err) {
        const tooFast = err.status === 429;
        ack(tooFast);
        if (tooFast && cid && ws) return {}; // 打太快時不丟掉，請網頁晚一點再送同一句
        throw err;
      }
      if (cid) recentChatIds.set(playerId, [...seen.slice(-29), cid]);
      ack(false);
      if (res?.correct && res.message) {
        replyToast('ok', res.message);
      } else if (res?.close) {
        replyToast('warn', '很接近了！再調整一下字詞～');
      }
      return { toast: toastPayload };
    }
    case 'guess': {
      const res = engine.guess(playerId, msg.text);
      if (res?.message) {
        replyToast(res.correct ? 'ok' : '', res.message);
      }
      return { toast: toastPayload };
    }
    case 'say':
      engine.say(playerId, msg.text);
      return {};
    case 'leave':
      engine.leaveHuman(playerId);
      closePlayerSockets(playerId, { code: 'LEFT', closeCode: 4004, message: '你已離開房間', except: ws });
      return {};
    default: {
      const err = new Error('不支援的操作指令');
      err.status = 400;
      throw err;
    }
  }
}

wss.on('connection', (ws, req) => {
  ws.playerId = null;
  ws.cursor = null;
  ws.delta = false;
  ws.dirty = false;
  ws.lastHeartbeat = Date.now();
  // 一定要接 error，否則單一客戶端送來壞封包就會變成整個程式的未捕獲例外
  ws.on('error', err => console.warn('[WS 連線錯誤]', err.message));

  const bindPlayer = (token, tabId = '') => {
    const human = engine.authHumanToken(token);
    if (!human) return false;
    ws.playerId = human.id;
    ws.tabId = tabId;
    const set = socketsByPlayer.get(human.id) || new Set();
    // 同一個分頁重連時收掉它自己的舊連線；不同分頁可以並存，不再互相踢掉
    for (const old of set) {
      if ((tabId && old.tabId === tabId) || set.size >= MAX_TABS) {
        set.delete(old);
        old.playerId = null;
        try { old.close(4003, 'Replaced'); } catch { /* ignore */ }
      }
    }
    set.add(ws);
    socketsByPlayer.set(human.id, set);
    engine.setHumanConnected(human.id, true);
    return true;
  };
  const reject = token => {
    const kicked = engine.kickedTokens.has(token);
    sendWs(ws, kicked
      ? { type: 'error', message: '你已被管理員移出房間', code: 'KICKED' }
      : { type: 'error', message: '連線憑證已過期，正在重新連線', code: 'UNAUTHORIZED' });
    setTimeout(() => { try { ws.close(kicked ? 4002 : 4001, 'Unauthorized'); } catch { /* ignore */ } }, 50);
  };

  // 新版前端以首包 { type: 'auth', token } 認證；URL ?token= 保留給更新前就開著的分頁
  const queryToken = new URLSearchParams(String(req.url).split('?')[1] || '').get('token');
  if (queryToken && !bindPlayer(queryToken)) return reject(queryToken);

  const authTimer = setTimeout(() => { if (!ws.playerId) ws.terminate(); }, 20_000);

  ws.on('pong', () => { ws.lastHeartbeat = Date.now(); });

  ws.on('message', raw => {
    ws.lastHeartbeat = Date.now();
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch { /* 下面統一處理 */ }
    if (!msg || typeof msg !== 'object') {
      return sendWs(ws, { type: 'toast', level: 'err', message: '訊息格式錯誤' });
    }

    if (msg.type === 'auth') {
      if (msg.v >= 2) {
        ws.delta = true;
        ws.cursor = msg.cursor && typeof msg.cursor === 'object' ? msg.cursor : null;
      }
      if (!ws.playerId && !bindPlayer(msg.token, String(msg.tab || '').slice(0, 40))) return reject(msg.token);
      sendState(ws);
      return;
    }

    if (!ws.playerId) return reject(null);

    try {
      dispatchPlayerCommand(ws.playerId, msg, ws);
    } catch (err) {
      if (!err.status) console.error('[WS 指令錯誤]', err);
      if (msg.type === 'draw' && Array.isArray(msg.actions)) {
        sendWs(ws, { type: 'draw_rejected', ids: msg.actions.map(a => a?.clientOpId).filter(Boolean) });
        // 網路延遲時，最後一筆常在本輪剛結束後才送到，這不是畫手的錯，不跳錯誤提示
        if (engine.round?.phase !== 'drawing') return;
      }
      sendWs(ws, { type: 'toast', level: 'err', message: err.message || '操作失敗' });
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    const set = socketsByPlayer.get(ws.playerId);
    if (!set?.delete(ws) || set.size > 0) return;
    socketsByPlayer.delete(ws.playerId);
    scheduleOffline(ws.playerId);
  });
});

// 100ms 遊戲倒數與自動流程
setInterval(() => {
  try {
    engine.tick();
  } catch (err) {
    console.error('[遊戲主迴圈錯誤]', err);
  }
}, 100);

// WebSocket 呼吸心跳巡檢＋HTTP 備援連線逾時檢查
setInterval(() => {
  const now = Date.now();
  for (const ws of wss.clients) {
    if (now - (ws.lastHeartbeat || 0) > 40_000) {
      ws.terminate();
      continue;
    }
    try { ws.ping(); } catch { /* ignore */ }
  }
  for (const h of engine.humans.values()) {
    const hasWs = (socketsByPlayer.get(h.id)?.size || 0) > 0;
    const timeoutMs = h.hasConfirmedTransport ? 35_000 : 18_000;
    if (h.connected && !hasWs && now - (h.lastSeen || 0) > timeoutMs) {
      engine.setHumanConnected(h.id, false);
    }
  }
  for (const [ip, entry] of authFailsByIp) if (now - entry.windowStart > 60_000) authFailsByIp.delete(ip);
}, 15_000);

server.on('error', err => {
  console.error(err.code === 'EADDRINUSE' ? `[啟動失敗] 連接埠 ${PORT} 已被占用，請先關閉另一個伺服器或改用其他 PORT` : err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`\n🎨 群組你畫我猜已啟動！`);
  console.log(`   網址：http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`   已載入題庫：${[...engine.themes.values()].map(t => `${t.name}(${t.words.length})`).join('、')}`);
  console.log(`   AI 狀態：Gemini=${providerStatus.gemini ? '已就緒' : '未設定 Key'} ｜ OpenAI=${providerStatus.openai ? '已就緒' : '未設定 Key'}`);
  console.log(`   房間密碼：${PASSCODE ? '已啟用' : '未設定（公開進入）'} ｜ 管理員密碼：${ADMIN_PASSCODE ? '已啟用' : '未設定'}\n`);
});

function shutdown() {
  botRunner.stopAll();
  engine.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', err => {
  console.error('[未處理的非同步錯誤]', err?.message || err);
});
process.on('uncaughtException', err => {
  console.error('[未捕獲的伺服器異常]', err?.stack || err);
});
