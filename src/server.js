// 群組專用你畫我猜 · HTTP + WebSocket 伺服器（純繁體中文）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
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
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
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

function serveStatic(pathname, res) {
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

  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    res.writeHead(404);
    return res.end('Not found');
  }

  res.writeHead(200, {
    'content-type': MIME_TYPES[path.extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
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
      const body = JSON.parse((await readBody(req)) || '{}');
      const human = engine.authHumanToken(body.token);
      if (!human) return sendJson(res, { error: '請先加入房間' }, 401);
      try {
        const resAuth = engine.authenticateAdmin(human.id, body.passcode);
        human.hasConfirmedTransport = true;
        if (!human.connected) engine.setHumanConnected(human.id, true);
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
      const ip = getClientIp(req);
      if (!checkAuthRateLimit(ip)) {
        return sendJson(res, { error: '嘗試次數過多，請 1 分鐘後再試' }, 429);
      }
      const body = JSON.parse((await readBody(req)) || '{}');
      // 已持有效 token 重連時免再輸密碼
      const existing = body.token ? engine.authHumanToken(body.token) : null;
      if (!existing && PASSCODE && String(body.passcode ?? '').trim() !== PASSCODE) {
        recordAuthFail(ip);
        return sendJson(res, { error: '房間通關密碼錯誤' }, 401);
      }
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
      if (!human) return sendJson(res, { error: '請先加入房間' }, 401);
      // HTTP 備援輪詢也視為在線呼吸，確保無 WS 環境下同樣有房主與在線狀態
      human.hasConfirmedTransport = true;
      if (!human.connected) engine.setHumanConnected(human.id, true);
      human.lastSeen = Date.now();
      return sendJson(res, engine.stateForClient(human.id));
    }

    if (url.pathname === '/api/action' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const human = engine.authHumanToken(body.token || url.searchParams.get('token'));
      if (!human) return sendJson(res, { error: '請先加入房間' }, 401);
      human.hasConfirmedTransport = true;
      if (!human.connected) engine.setHumanConnected(human.id, true);
      human.lastSeen = Date.now();
      const result = dispatchPlayerCommand(human.id, body, null);
      return sendJson(res, { ok: true, ...result, state: engine.stateForClient(human.id) });
    }

    if (url.pathname === '/api/canvas.png' && req.method === 'GET') {
      const token = url.searchParams.get('token');
      if (!engine.authAnyToken(token)) {
        return sendJson(res, { error: '請先加入房間（token 無效）' }, 401);
      }
      const png = renderCanvasToPng(engine.round?.actions || [], Date.now(), 1.0);
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      return res.end(png);
    }

    // ===== 外部 AI Agent HTTP 參賽介面（如 Muse 免 API Key 直接參賽） =====
    if (url.pathname === '/api/agent/join' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const existing = body.token ? engine.authAnyToken(body.token) : null;
      if (!existing && PASSCODE && String(body.passcode ?? '').trim() !== PASSCODE) {
        return sendJson(res, { error: '房間通關密碼錯誤' }, 401);
      }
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
      const body = JSON.parse((await readBody(req)) || '{}');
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
      const body = JSON.parse((await readBody(req)) || '{}');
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
      const body = JSON.parse((await readBody(req)) || '{}');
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

    serveStatic(url.pathname, res);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[HTTP 錯誤]', err);
    sendJson(res, { error: err.message || '伺服器錯誤' }, status);
  }
});

// ===== WebSocket 即時同步 =====
// 關閉 perMessageDeflate，避免部分雲端反向代理／Tunnel 壓縮幀卡住或丟失
const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: false });
const socketsByPlayer = new Map(); // playerId -> Set<ws>

function sendWs(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch (err) {
      console.error('[WS 傳送失敗]', err.message);
    }
  }
}

function broadcastState() {
  for (const [playerId, set] of socketsByPlayer.entries()) {
    try {
      const state = engine.stateForClient(playerId);
      const serialized = JSON.stringify({ type: 'state', data: state });
      for (const ws of set) {
        if (ws.readyState === ws.OPEN) {
          try { ws.send(serialized); } catch { /* ignore */ }
        }
      }
    } catch (err) {
      console.error(`[廣播狀態失敗 ${playerId}]`, err.message);
    }
  }
}

engine.on('broadcast', broadcastState);

engine.on('actions-added', ({ actions, drawer }) => {
  const msg = JSON.stringify({ type: 'actions', actions, drawer, serverNow: Date.now() });
  for (const set of socketsByPlayer.values()) {
    for (const ws of set) {
      if (ws.readyState === ws.OPEN) ws.send(msg);
    }
  }
});

engine.on('live-stroke', ({ drawer, stroke }) => {
  const msg = JSON.stringify({ type: 'live_stroke', drawer, stroke });
  for (const [playerId, set] of socketsByPlayer.entries()) {
    if (playerId === drawer) continue;
    for (const ws of set) {
      if (ws.readyState === ws.OPEN) ws.send(msg);
    }
  }
});

engine.on('kicked', ({ targetId }) => {
  const set = socketsByPlayer.get(targetId);
  if (!set) return;
  for (const client of set) {
    sendWs(client, { type: 'error', code: 'KICKED', message: '你已被管理員移出房間' });
    setTimeout(() => { try { client.close(4002, 'Kicked'); } catch { /* ignore */ } }, 50);
  }
  socketsByPlayer.delete(targetId);
});

// 統一指令分派（同時給 WebSocket 與 HTTP /api/action 備援共用）
function dispatchPlayerCommand(playerId, msg, ws) {
  let toastPayload = null;
  const replyToast = (level, message) => {
    toastPayload = { level, message };
    if (ws) sendWs(ws, { type: 'toast', level, message });
  };

  switch (msg.type) {
    case 'ping':
      if (ws) sendWs(ws, { type: 'pong', serverNow: Date.now() });
      return { serverNow: Date.now() };
    case 'sync':
      if (ws) sendWs(ws, { type: 'state', data: engine.stateForClient(playerId) });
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
      for (const set of socketsByPlayer.values()) {
        for (const client of set) {
          sendWs(client, { type: 'toast', level: 'err', message: '管理員已關閉伺服器' });
        }
      }
      console.log('[管理員] 收到安全關閉伺服器指令，正在結束程式…');
      setTimeout(() => {
        server.close(() => process.exit(0));
        process.exit(0);
      }, 300);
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
    case 'draw':
      engine.draw(playerId, msg.actions);
      return {};
    case 'live_stroke':
      engine.updateLiveStroke(playerId, msg.stroke);
      return {};
    case 'chat': {
      const res = engine.chatOrGuess(playerId, msg.text);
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
      if (ws) ws.close(1000, 'Left');
      return {};
    default: {
      const err = new Error('不支援的操作指令');
      err.status = 400;
      throw err;
    }
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let playerId = null;

  const bindPlayer = token => {
    const human = engine.authHumanToken(token);
    if (!human) return false;
    playerId = human.id;
    const existingSet = socketsByPlayer.get(playerId);
    if (existingSet && existingSet.size > 0) {
      for (const oldWs of existingSet) {
        if (oldWs === ws) continue;
        try {
          sendWs(oldWs, { type: 'error', code: 'REPLACED', message: '偵測到你在新視窗重新連線，已切換至最新連線' });
          setTimeout(() => { try { oldWs.close(4003, 'Replaced'); } catch { /* ignore */ } }, 50);
        } catch { /* ignore */ }
      }
      existingSet.clear();
    }
    if (!socketsByPlayer.has(playerId)) socketsByPlayer.set(playerId, new Set());
    socketsByPlayer.get(playerId).add(ws);
    engine.setHumanConnected(playerId, true);
    return true;
  };

  // 支援兩種 WS 認證：URL ?token= 或連線後首包 { type: 'auth', token }（相容會吃掉 query string 的反向代理！）
  const queryToken = url.searchParams.get('token');
  if (queryToken) {
    if (!bindPlayer(queryToken)) {
      sendWs(ws, { type: 'error', message: '連線憑證已過期，正在重新連線', code: 'UNAUTHORIZED' });
      setTimeout(() => { try { ws.close(4001, 'Unauthorized'); } catch { /* ignore */ } }, 50);
      return;
    }
  }

  ws.lastHeartbeat = Date.now();
  ws.on('pong', () => { ws.lastHeartbeat = Date.now(); });

  ws.on('message', raw => {
    ws.lastHeartbeat = Date.now();
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return sendWs(ws, { type: 'toast', level: 'err', message: '訊息格式錯誤' });
    }

    if (msg.type === 'auth') {
      if (!playerId) {
        if (!bindPlayer(msg.token)) {
          sendWs(ws, { type: 'error', message: '連線憑證已過期，正在重新連線', code: 'UNAUTHORIZED' });
          setTimeout(() => { try { ws.close(4001, 'Unauthorized'); } catch { /* ignore */ } }, 50);
          return;
        }
      }
      sendWs(ws, { type: 'state', data: engine.stateForClient(playerId) });
      return;
    }

    if (!playerId) {
      sendWs(ws, { type: 'error', message: '尚未認證連線，請重新連線', code: 'UNAUTHORIZED' });
      setTimeout(() => { try { ws.close(4001, 'Unauthorized'); } catch { /* ignore */ } }, 50);
      return;
    }

    try {
      dispatchPlayerCommand(playerId, msg, ws);
    } catch (err) {
      sendWs(ws, { type: 'toast', level: 'err', message: err.message || '操作失敗' });
    }
  });

  ws.on('close', () => {
    if (!playerId) return;
    const set = socketsByPlayer.get(playerId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) {
        socketsByPlayer.delete(playerId);
        engine.setHumanConnected(playerId, false);
      }
    }
  });
});

// 100ms 遊戲倒數與自動流程
setInterval(() => engine.tick(), 100);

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
}, 15_000);

server.listen(PORT, HOST, () => {
  console.log(`\n🎨 群組你畫我猜已啟動！`);
  console.log(`   網址：http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`   已載入題庫：${[...engine.themes.values()].map(t => `${t.name}(${t.words.length})`).join('、')}`);
  console.log(`   AI 狀態：Gemini=${providerStatus.gemini ? '已就緒' : '未設定 Key'} ｜ OpenAI=${providerStatus.openai ? '已就緒' : '未設定 Key'}`);
  console.log(`   房間密碼：${PASSCODE ? '已啟用' : '未設定（公開進入）'} ｜ 管理員密碼：${ADMIN_PASSCODE ? '已啟用' : '未設定'}\n`);
});

process.on('SIGINT', () => {
  botRunner.stopAll();
  process.exit(0);
});
process.on('SIGTERM', () => {
  botRunner.stopAll();
  process.exit(0);
});
process.on('unhandledRejection', err => {
  console.error('[未處理的非同步錯誤]', err?.message || err);
});
process.on('uncaughtException', err => {
  console.error('[未捕獲的伺服器異常]', err?.stack || err);
});
