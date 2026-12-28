// 群組專用你畫我猜 · 前端（零延遲本地樂觀繪圖、Gartic.io 全圖形工具、動態 API 模型選單、純繁體中文）
const qs = new URLSearchParams(location.search);
const REPLAY_URL = qs.get('replay');
let replaySpeed = Number(qs.get('speed')) || 1;
let replayReveal = qs.has('reveal');

const W = 800;
const H = 600;
const SPEECH_MS = 6000;
const SHAPE_TOOLS = new Set(['line', 'rect', 'rect_fill', 'circle', 'circle_fill']);

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ICONS = {
  pen: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  fill: '<path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z"/><path d="m5 2 5 5"/><path d="M2 13h15"/><path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z"/>',
  eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  line: '<line x1="5" y1="19" x2="19" y2="5"/>',
  rect: '<rect x="4" y="5" width="16" height="14" rx="1.5"/>',
  rect_fill: '<rect x="4" y="5" width="16" height="14" rx="1.5" fill="currentColor"/>',
  circle: '<ellipse cx="12" cy="12" rx="8.5" ry="7.5"/>',
  circle_fill: '<ellipse cx="12" cy="12" rx="8.5" ry="7.5" fill="currentColor"/>',
  expand: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  crown: '<path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"/><path d="M5 21h14"/>',
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
  settings: '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  mute: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
document.querySelectorAll('[data-icon]').forEach(el => { el.outerHTML = icon(el.dataset.icon); });

const AVATAR_COLORS = ['#e84393', '#5b5bf0', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
const PALETTE_COLORS = [
  '#ffffff', '#c1c1c1', '#ef130b', '#ff7100', '#ffe400', '#00cc00', '#00b2ff', '#231fd3', '#a300ba', '#d37caa', '#a0522d', '#592f2a', '#ecbcb4',
  '#000000', '#4c4c4c', '#740b07', '#c23800', '#e8a200', '#005510', '#00569e', '#0e0865', '#550069', '#a75574', '#63300d', '#492f31', '#d1a3a4',
];

const board = $('#board');
const ctx = board.getContext('2d');
const paper = document.createElement('canvas');
paper.width = W;
paper.height = H;
const pctx = paper.getContext('2d', { willReadFrequently: true });

let opSeq = 1;
const nextOpId = () => `op_${Date.now().toString(36)}_${opSeq++}`;

// 每台瀏覽器固定一組裝置 ID，避免重整／伺服器重啟後產生重複分身
let CLIENT_ID = localStorage.getItem('draw_client_id');
if (!CLIENT_ID) {
  CLIENT_ID = `cid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  localStorage.setItem('draw_client_id', CLIENT_ID);
}

// 每個分頁自己的 ID：同分頁重連時伺服器會收掉舊連線，不同分頁則可並存
const TAB_ID = `tab_${Math.random().toString(36).slice(2, 12)}`;

const S = {
  token: localStorage.getItem('draw_token') || sessionStorage.getItem('draw_token') || '',
  you: null,
  isHost: false,
  isAdmin: false,
  adminPasswordEnabled: false,
  aiHalted: false,
  ws: null,
  wsReady: false, // 必須實際收到伺服器的 state／pong 才視為 WS 真實可用（防止代理假連線吃掉按鈕事件）
  intentionalLeave: false,
  passcode: sessionStorage.getItem('draw_passcode') || '', // 伺服器重啟後自動重新加入用
  cursor: null, // 已同步到哪裡（伺服器只補送之後的差異）
  lastStateAt: 0,
  waiting: false,
  connected: false,
  httpFallback: false, // 當環境代理擋掉 WebSocket 時自動啟用 HTTP 相容模式
  offset: 0,
  t0: 0,

  players: [],
  byId: {},
  config: { width: W, height: H, roundSeconds: 75, totalRounds: 6, maxGuesses: 5 },
  settings: null,
  providers: { gemini: false, openai: false },
  personas: {},
  selectedBots: [],
  availableModels: { gemini: null, openai: null }, // 從 /api/models 動態拉取
  loadingModels: false,
  themes: [],
  myWords: [], // 自己投稿的梗（別人的看不到）
  myUnknown: null, // { round, unknown }：剛按下的「沒聽過」，不等伺服器回應就先顯示
  game: null,
  round: null,
  chatLog: [],
  chatEpoch: '',
  auto: null,
  autoPaused: false,
  replays: [],

  // 零延遲本地樂觀繪圖佇列（不受遠端延遲影響！）
  pendingOps: [], // [{ clientOpId, action, sentAt, via }]，via 是送出時用的 WebSocket（null 代表走 HTTP）
  remoteLiveStroke: null,
  drawing: null, // 正在拖曳中的筆畫或幾何圖形
  activePointerId: null, // 鎖定單指觸控，避免手機手掌／多指誤觸扯斷筆畫
  lastLiveSent: 0,
  liveSid: '',
  liveCount: 0, // 目前這一筆已送出幾個點，之後只送新增的
  muted: localStorage.getItem('draw_muted') === '1',
  lastTickSecond: -1,

  tool: 'pen',
  color: '#000000',
  size: 7,
  chatMode: 'guess',
  mobileTab: 'chat',
  customWordsDraft: localStorage.getItem('draw_custom_words') || '',
  lobbyRenderSig: '',
  lastRoundKey: '',
};

const now = () => (REPLAY_URL ? S.round.startAt - 1800 + (Date.now() - S.t0) * replaySpeed : Date.now() + S.offset);
const roundKey = () => (S.round ? `${S.game?.id || 'replay'}#${S.round.no}` : 'lobby');

function toast(msg, cls = '') {
  const el = document.createElement('div');
  el.className = `toast ${cls}`;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 2600);
}

function sendWs(payload, { silent = false } = {}) {
  // 只有在 WebSocket 已實際完成認證（S.wsReady === true）時才走 WS；否則一律立即走 HTTP /api/action 備援！
  if (S.ws && S.ws.readyState === WebSocket.OPEN && S.wsReady) {
    S.ws.send(JSON.stringify(payload));
    return true;
  }
  const quiet = silent || payload?.type === 'ping' || payload?.type === 'live_stroke';
  if (quiet) return false;
  // 若 WebSocket 無法連通或尚未認證完成，直接改走 HTTP /api/action 備援送出指令，絕不讓任何按鈕失靈！
  if (S.token) {
    sendActionHttp(payload);
    return true;
  }
  toast('連線重連中，請稍候再試…', 'warn');
  return false;
}

// HTTP 備援指令依序送出，避免網路抖動時筆畫順序顛倒
let httpQueue = Promise.resolve();
function sendActionHttp(payload) {
  httpQueue = httpQueue.then(() => postAction(payload));
}

// 回傳伺服器有沒有處理到；quiet 時連不上不跳提示，由呼叫端決定要不要重試
async function postAction(payload, { quiet = false } = {}) {
  if (!S.token) return true;
  try {
    const t0 = Date.now();
    const res = await fetch('/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, token: S.token, cursor: S.cursor }),
      signal: AbortSignal.timeout(12_000),
    });
    const data = await res.json().catch(() => ({}));
    if (handleAuthFailure(res.status, data)) return true;
    if (!res.ok) {
      if (quiet && (res.status >= 500 || res.status === 429)) return false;
      if (payload.type === 'draw') {
        if (res.status < 500) dropPendingOps(payload.actions.map(a => a.clientOpId));
        if (!canDraw() || res.status >= 500) return false; // 本輪剛好結束或稍後會補送，不用打擾畫手
      }
      toast(data.error || '操作失敗', 'err');
      return true;
    }
    if (data.toast?.message) toast(data.toast.message, data.toast.level || '');
    if (data.state) applyServerState(data.state, t0);
    return true;
  } catch {
    // 筆畫會自動補送，不用打擾畫手
    if (payload.type !== 'draw' && !quiet) toast('網路連線不穩定，請稍候再試', 'err');
    return false;
  }
}

// 聊天與猜題：等伺服器回報收到；沒等到就改走 HTTP 補送同一句，伺服器會自動去重
const chatAcks = new Map(); // cid -> 收到回報時呼叫（retry：打太快，晚點再送）
async function sendChat(text) {
  const cid = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const payload = { type: 'chat', text, cid };
  const sentAt = Date.now();
  let done = false;
  let wake = () => {};
  chatAcks.set(cid, retry => {
    if (!retry) done = true;
    wake();
  });
  const wait = ms => new Promise(resolve => { wake = resolve; setTimeout(resolve, ms); });
  if (S.ws?.readyState === WebSocket.OPEN && S.wsReady) {
    S.ws.send(JSON.stringify(payload));
    await wait(4_000);
    if (!done && S.wsReady && lastRx < sentAt) lostWs(); // 送出後完全沒動靜：連線已經斷了，立刻重連
  }
  while (!done && S.token && Date.now() - sentAt < 20_000) {
    if (await postAction(payload, { quiet: true })) done = true;
    else await wait(1_500);
  }
  chatAcks.delete(cid);
  if (done || !S.token) return;
  toast('剛才那句沒送出去，請再試一次', 'err');
  const input = $('#chat-input');
  if (!input.value) input.value = text;
}

// 回傳 true 代表這次失敗與身分有關，已處理
function handleAuthFailure(status, data) {
  if (data?.code === 'KICKED') {
    endSession(data.error);
    return true;
  }
  if (status === 401) {
    trySilentRejoin('');
    return true;
  }
  return false;
}

// ===== 零依賴 Web Audio API 輕量遊戲音效 =====
let audioCtx = null;
function playTone(freqs, dur = 0.11, vol = 0.08, type = 'sine') {
  if (S.muted || REPLAY_URL) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const start = audioCtx.currentTime;
    freqs.forEach((f, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f, start + idx * dur * 0.85);
      gain.gain.setValueAtTime(vol, start + idx * dur * 0.85);
      gain.gain.exponentialRampToValueAtTime(0.001, start + idx * dur * 0.85 + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(start + idx * dur * 0.85);
      osc.stop(start + idx * dur * 0.85 + dur + 0.02);
    });
  } catch { /* ignore */ }
}
function syncSoundBtn() {
  const btn = $('#sound-toggle');
  if (!btn) return;
  btn.innerHTML = icon(S.muted ? 'mute' : 'volume');
  btn.title = S.muted ? '已靜音（點擊開啟音效）' : '音效開啟中（點擊靜音）';
}
syncSoundBtn();
$('#sound-toggle')?.addEventListener('click', () => {
  S.muted = !S.muted;
  localStorage.setItem('draw_muted', S.muted ? '1' : '0');
  syncSoundBtn();
  if (!S.muted) playTone([523, 659], 0.08, 0.06);
});

// ===== 動態拉取各廠商 API 模型清單 =====
async function fetchAvailableModels(force = false) {
  if (!S.token || S.loadingModels) return;
  if (!S.providers.gemini && !S.providers.openai) return;
  S.loadingModels = true;
  S.lobbyRenderSig = '';
  updateUI();
  try {
    const res = await fetch(`/api/models?token=${encodeURIComponent(S.token)}${force ? '&refresh=1' : ''}`);
    if (res.ok) {
      const data = await res.json();
      S.availableModels = data.providers || { gemini: null, openai: null };
      if (data.personas) S.personas = data.personas;
    }
  } catch (err) {
    console.warn('拉取模型清單失敗', err);
  } finally {
    S.loadingModels = false;
    S.lobbyRenderSig = '';
    updateUI();
  }
}

// ===== 畫布繪圖（支援 Gartic.io 全套圖形工具） =====
function clearPaper() {
  pctx.fillStyle = '#ffffff';
  pctx.fillRect(0, 0, W, H);
}
clearPaper();

function strokePath(c, a, p) {
  const pts = a.points;
  if (!pts || !pts.length) return;
  c.strokeStyle = c.fillStyle = a.tool === 'eraser' ? '#ffffff' : a.color;
  c.lineWidth = a.size;
  c.lineCap = c.lineJoin = 'round';
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  if (total === 0) {
    c.beginPath();
    c.arc(pts[0][0], pts[0][1], a.size / 2, 0, Math.PI * 2);
    c.fill();
    return;
  }
  let left = total * Math.min(1, p);
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length && left > 0; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const seg = Math.hypot(x1 - x0, y1 - y0);
    if (seg <= left) {
      c.lineTo(x1, y1);
      left -= seg;
    } else {
      const k = left / seg;
      c.lineTo(x0 + (x1 - x0) * k, y0 + (y1 - y0) * k);
      left = 0;
    }
  }
  c.stroke();
}

function drawShape(c, a) {
  if (!a.from || !a.to) return;
  const [x1, y1] = a.from;
  const [x2, y2] = a.to;
  c.strokeStyle = c.fillStyle = a.color;
  c.lineWidth = a.size || 6;
  c.lineCap = c.lineJoin = 'round';

  if (a.tool === 'line') {
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
    return;
  }

  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);

  if (a.tool === 'rect') {
    c.strokeRect(x, y, w, h);
  } else if (a.tool === 'rect_fill') {
    c.fillRect(x, y, w, h);
  } else if (a.tool === 'circle' || a.tool === 'circle_fill') {
    c.beginPath();
    c.ellipse(x + w / 2, y + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
    if (a.tool === 'circle_fill') c.fill();
    else c.stroke();
  }
}

function floodFill(c, x, y, hex) {
  const img = c.getImageData(0, 0, W, H);
  const d = new Uint32Array(img.data.buffer);
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const fill = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  const start = Math.min(H - 1, Math.max(0, y | 0)) * W + Math.min(W - 1, Math.max(0, x | 0));
  const target = d[start];
  if (target === fill) return;
  const tr = target & 255;
  const tg = (target >> 8) & 255;
  const tb = (target >> 16) & 255;
  const match = v => Math.abs((v & 255) - tr) + Math.abs(((v >> 8) & 255) - tg) + Math.abs(((v >> 16) & 255) - tb) < 90;
  const seen = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  let sp = 0;
  stack[sp++] = start;
  seen[start] = 1;

  while (sp > 0) {
    const i = stack[--sp];
    if (!match(d[i])) continue;
    d[i] = fill;
    const px = i % W;
    if (px > 0 && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
    if (px < W - 1 && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
    if (i >= W && !seen[i - W]) { seen[i - W] = 1; stack[sp++] = i - W; }
    if (i < W * (H - 1) && !seen[i + W]) { seen[i + W] = 1; stack[sp++] = i + W; }
  }
  c.putImageData(img, 0, 0);
}

function applyAction(c, a) {
  if (a.tool === 'clear') { c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, H); }
  else if (a.tool === 'fill') floodFill(c, a.at[0], a.at[1], a.color);
  else if (SHAPE_TOOLS.has(a.tool)) drawShape(c, a);
  else strokePath(c, a, 1);
}

// ===== 零延遲本地樂觀渲染引擎 =====
// 同一筆在「本地暫存」與「伺服器已確認」時要用同一個 key，否則每次確認都會被當成不同筆畫而整張重畫
const opKey = a => a.clientOpId || `s${a.id}`;
const MAX_SNAPSHOTS = 6;
let drawnKeys = [];
let paperKey = '';
let snapshots = []; // [{ n, canvas }]：畫完前 n 筆時的畫面。復原時從最近的快照接著畫，不必從頭重算油漆桶
let boardDirty = true; // 畫面上有預覽或 paper 有變，下一格要整張貼上
let liveDrawn = { sid: '', n: 0 }; // 正在畫的那一筆已經畫到第幾個點，之後只補新增的線段

function takeSnapshot(n) {
  const canvas = snapshots.length >= MAX_SNAPSHOTS ? snapshots.shift().canvas : document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(paper, 0, 0);
  snapshots.push({ n, canvas });
}

// 讓 paper 的內容等於 done 這串動作；只補畫新增的部分
function syncPaper(done) {
  const rk = roundKey();
  let same = 0;
  if (rk === paperKey) {
    while (same < drawnKeys.length && same < done.length && drawnKeys[same] === done[same].key) same++;
  } else {
    snapshots = [];
  }
  if (rk === paperKey && same === drawnKeys.length && same === done.length) return;
  if (rk !== paperKey || same < drawnKeys.length) {
    // 有筆畫被復原或順序改變：退回最近一張仍然有效的快照
    while (snapshots.length && snapshots.at(-1).n > same) snapshots.pop();
    const snap = snapshots.at(-1);
    if (snap) pctx.drawImage(snap.canvas, 0, 0);
    else clearPaper();
    same = snap ? snap.n : 0;
  }
  for (let i = same; i < done.length; i++) {
    applyAction(pctx, done[i].action);
    if (done[i].action.tool === 'fill' || i + 1 - (snapshots.at(-1)?.n || 0) >= 40) takeSnapshot(i + 1);
  }
  paperKey = rk;
  drawnKeys = done.map(x => x.key);
  boardDirty = true;
}

function renderBoard() {
  const r = S.round;
  const isLocalDrawer = !REPLAY_URL && r && r.drawer === S.you;
  const t = r ? Math.min(now(), r.endedAt ?? r.endAt ?? Infinity) : 0;
  const done = [];
  let partial = null;

  if (r && r.actions) {
    // 1. 伺服器已確認的動作：若是本地畫手自己，完全忽略時間軸延遲，即時完整顯示！
    for (const a of r.actions) {
      if (!isLocalDrawer) {
        if (a.start > t) break;
        if (a.end > t) {
          partial = { a, p: (t - a.start) / Math.max(1, a.end - a.start) };
          break;
        }
      }
      if (a.tool === 'undo') done.pop();
      else done.push({ key: opKey(a), action: a });
    }

    // 2. 疊加尚未被伺服器確認的本地操作（確認後會從 pendingOps 移除，key 不變所以畫面不動）
    if (isLocalDrawer) {
      for (const op of S.pendingOps) {
        if (op.action.tool === 'undo') done.pop();
        else done.push({ key: opKey(op.action), action: op.action });
      }
    }
  }

  syncPaper(done);

  // 正在進行中的那一筆：畫手看自己的，其他人看遠端預覽
  const live = isLocalDrawer
    ? (canDraw() ? S.drawing : null)
    : (!REPLAY_URL && r?.phase === 'drawing' ? S.remoteLiveStroke : null);

  // 自由筆畫只補新增的線段，筆畫再長也不會越畫越慢
  if (!boardDirty && !partial && live?.points && live.sid && live.sid === liveDrawn.sid) {
    if (live.points.length > liveDrawn.n) {
      strokePath(ctx, { ...live, points: live.points.slice(liveDrawn.n - 1) }, 1);
      liveDrawn.n = live.points.length;
    }
    return;
  }
  if (!boardDirty && !partial && !live && !liveDrawn.sid) return; // 畫面沒有變化

  ctx.drawImage(paper, 0, 0);
  liveDrawn = { sid: '', n: 0 };
  if (partial) {
    if (partial.a.tool === 'pen' || partial.a.tool === 'eraser') strokePath(ctx, partial.a, partial.p);
    else if (SHAPE_TOOLS.has(partial.a.tool)) drawShape(ctx, partial.a);
  }
  if (live) {
    applyAction(ctx, live);
    if (live.points && live.sid) liveDrawn = { sid: live.sid, n: live.points.length };
  }
  // 有動畫或圖形預覽時，下一格要先蓋掉重貼
  boardDirty = Boolean(partial || (live && !liveDrawn.sid));
}
// 切回分頁或繪圖環境被系統回收後，強制整張重貼
for (const [target, type] of [[document, 'visibilitychange'], [window, 'pageshow'], [board, 'contextrestored']]) {
  target.addEventListener(type, () => { boardDirty = true; });
}

// ===== 狀態輔助 =====
function phaseOf(r, t) {
  if (!r) return 'lobby';
  if (!REPLAY_URL) return r.phase;
  if (t < r.startAt) return 'ready';
  if (r.endedAt && t >= r.endedAt) return 'ended';
  return 'drawing';
}

const canDraw = () => !REPLAY_URL && S.round?.drawer === S.you && S.round?.phase === 'drawing';

function canGuess() {
  const r = S.round;
  if (REPLAY_URL || !r || r.phase !== 'drawing' || r.drawer === S.you) return false;
  const g = r.guesses?.[S.you];
  if (!g) return true;
  if (g.rank) return false;
  return r.maxGuesses === 0 || g.count < r.maxGuesses;
}

function scoresOf(r, evs) {
  const delta = Object.fromEntries(S.players.map(p => [p.id, 0]));
  const base = r ? (r.totalsBefore || {}) : (S.game?.totals || {});
  for (const e of evs) {
    if (e.type !== 'correct') continue;
    delta[e.player] = (delta[e.player] || 0) + e.points;
    delta[r.drawer] = (delta[r.drawer] || 0) + e.drawerPoints;
  }
  const total = Object.fromEntries(S.players.map(p => [p.id, (base[p.id] || 0) + (delta[p.id] || 0)]));
  return { total, delta };
}

const avatarText = p => esc([...(p?.name || '?')][0]);
const ava = p => `<div class="ava" style="--c:${p?.color || '#5b5bf0'}" aria-hidden="true">${avatarText(p)}</div>`;

function autoLeft(action) {
  if (REPLAY_URL || !S.auto || S.auto.action !== action) return 0;
  return Math.max(0, Math.ceil((S.auto.at - now()) / 1000));
}

// ===== UI 渲染 =====
function wordHtml(r, ph) {
  if (ph === 'lobby') return `<span class="dim">${S.waiting ? '等待玩家' : '大廳準備中'}</span>`;
  if (ph === 'ready') {
    return `<span class="dim">${!REPLAY_URL && r.drawer === S.you ? '請選擇題目' : '等待開局'}</span>`;
  }
  const show = ph === 'ended' || (REPLAY_URL && replayReveal) || (!REPLAY_URL && r.drawer === S.you);
  const chars = r.word ? [...r.word] : [];
  if (show && r.word) {
    // 有空白的英文題（Yuri is master）一個單字一格，手機折行時才不會從單字中間斷開
    const parts = r.word.trim().split(/\s+/);
    if (parts.length > 1) return parts.map(p => `<span class="ch on whole">${esc(p)}</span>`).join('');
    return chars.map(ch => `<span class="ch on">${esc(ch)}</span>`).join('');
  }
  const len = chars.filter(ch => ch.trim()).length || r.wordLength || 0; // 英文題中間的空白不算字
  return '<span class="ch"></span>'.repeat(len) + `<span class="len">${len} 個字</span>`;
}

function playersHtml(r, ph, evs, total, delta) {
  const vals = Object.values(total);
  const max = vals.length ? Math.max(...vals) : 0;

  return S.players.map(p => {
    const isDrawer = r && r.drawer === p.id;
    const correct = evs.find(e => e.type === 'correct' && e.player === p.id);
    const misses = evs.filter(e => e.type === 'guess' && e.player === p.id).length;

    let status = '';
    if (p.human && p.connected === false) {
      status = '<span class="tag off">已離線</span>';
    } else if (isDrawer) {
      status = `<span class="tag drawer">${icon('pen')}畫手</span>`;
    } else if (correct) {
      status = `<span class="tag ok">${icon('check')}第 ${correct.rank} 名</span>`;
    } else if (!p.human) {
      const badge = p.externalAgent ? '外部 AI' : p.provider === 'gemini' ? 'Gemini' : 'OpenAI';
      status = `<span class="tag off">${badge}</span>`;
    }

    const crown = max > 0 && total[p.id] === max ? `<span class="crown">${icon('crown')}</span>` : '';
    const meTag = p.id === S.you ? '<span class="me-tag">我</span>' : '';
    const plus = r && delta[p.id] ? `<small>+${delta[p.id]}</small>` : '';
    const subtitle = p.human
      ? (p.isHost ? '房主' : '真人玩家')
      : p.externalAgent
        ? (p.model || '外部 AI')
        : (p.vendorName || (p.provider === 'gemini' ? 'Google Gemini' : 'OpenAI'));
    const cls = [isDrawer && 'drawer', correct && 'correct', p.human && p.connected === false && 'offline'].filter(Boolean).join(' ');

    return `<div id="player-${p.id}" class="player ${cls}" style="--c:${p.color}">
      ${ava(p)}
      <div class="pinfo">
        <div class="pname" title="${esc(p.name)}">${esc(p.name)}${meTag}${crown}</div>
        <div class="pmodel">${esc(subtitle)}</div>
        <div class="speech-bubble" hidden></div>
        <div class="pbottom">${status}<div class="pscore">${plus}${total[p.id] ?? 0}</div></div>
      </div>
    </div>`;
  }).join('');
}

function updateSpeech(evs, t) {
  const latest = new Map();
  for (const e of evs) {
    if (e.type === 'say' && t - e.at < SPEECH_MS) latest.set(e.player, e);
  }
  const mobileLines = [];
  for (const p of S.players) {
    const card = $(`#player-${p.id}`);
    const event = latest.get(p.id);
    if (card) {
      const bubble = card.querySelector('.speech-bubble');
      if (bubble) {
        bubble.hidden = !event;
        card.classList.toggle('talking', Boolean(event));
        if (event && bubble.textContent !== event.text) bubble.textContent = event.text;
      }
    }
    if (event) {
      mobileLines.push(`<div class="m-bubble" style="--c:${p.color}">${esc(p.name)}：${esc(event.text)}</div>`);
    }
  }
  // 聊天室就在畫板下方時不疊泡泡，免得擋住正在畫的地方；切到其他分頁才顯示
  const showMobile = window.innerWidth <= 900 && S.mobileTab !== 'chat' && mobileLines.length > 0;
  $('#mobile-speech').classList.toggle('hidden', !showMobile);
  if (showMobile) setEl('#mobile-speech', mobileLines.slice(-2).join(''), true);
}

function feedHtml(r, e) {
  const p = S.byId[e.player] || { name: e.playerName || e.player, color: e.playerColor || '#5b5bf0' };
  const msg = (cls, tag, text) => `<div class="msg ${cls}" style="--c:${p.color}">
    <div class="mava" aria-hidden="true">${avatarText(p)}</div>
    <div class="mbody"><div class="mname">${esc(p.name)}${tag}</div><div class="mtext">${esc(text)}</div></div>
  </div>`;
  const rNo = e.roundNo || r?.no || '';
  switch (e.type) {
    case 'start': return `<div class="sys">第 ${rNo} 輪開始 · <b>${esc(p.name)}</b> 作畫</div>`;
    case 'say': return msg('', '', e.text);
    case 'guess': return msg('guess', '', e.text);
    case 'hurry': return `<div class="sys">真人都猜中了，剩 ${e.seconds} 秒留給 AI</div>`;
    case 'correct': return `<div class="sys ok">${icon('check')} ${esc(p.name)} 猜對了！+${e.points} 分</div>`;
    case 'end': {
      const reason = { all: '全員猜對', time: '時間到', host: '房主結束', drawer: '畫手離開或無法作畫' }[e.reason] || '本輪結束';
      const ans = e.word || r?.word || '';
      return `<div class="sys">${reason} · 答案是 <b>${esc(ans)}</b></div>`;
    }
    default: return '';
  }
}

function renderVendorCard(providerKey) {
  const persona = S.personas[providerKey] || {};
  const vendorTitle = persona.vendorName || (providerKey === 'gemini' ? 'Google Gemini' : 'OpenAI');
  const configured = Boolean(S.providers?.[providerKey]);
  const info = S.availableModels?.[providerKey];
  const models = info?.models || [];

  let bodyHtml = '';
  if (!configured) {
    bodyHtml = '<div class="muted">未設定 API Key（不影響真人或外部 Agent 遊玩）</div>';
  } else if (S.loadingModels && !models.length) {
    bodyHtml = '<div class="muted">正在向 API 查詢可用模型…</div>';
  } else if (info?.error && !models.length) {
    bodyHtml = `<div class="muted" style="color:var(--red)">讀取失敗：${esc(info.error)}</div>`;
  } else if (!models.length) {
    bodyHtml = '<div class="muted">尚未載入模型，請點右上「重新整理」</div>';
  } else {
    const opts = models.map(m => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`).join('');
    bodyHtml = `<div class="vendor-row">
      <select data-vendor-select="${providerKey}">${opts}</select>
      <button type="button" class="btn small primary" data-add-bot="${providerKey}">＋加入</button>
    </div>`;
  }

  return `<div class="vendor-card">
    <div class="vendor-head">
      <span>${esc(vendorTitle)}</span>
      <span class="pill ${configured ? 'ok' : ''}">${configured ? 'API 已就緒' : '未設定 Key'}</span>
    </div>
    ${bodyHtml}
  </div>`;
}

const AI_LEVEL_LABELS = {
  easy: '禮讓：真人幾乎都猜完才出手',
  normal: '平衡：圖畫得差不多了才開始猜',
  hard: '全力：看到線條就搶答',
};
const aiLevelOptions = current => Object.entries(AI_LEVEL_LABELS)
  .map(([k, label]) => `<option value="${k}" ${current === k ? 'selected' : ''}>${label}</option>`).join('');

function buildLobbyOverlayHtml() {
  const st = S.settings;
  if (!st) return '<div class="card"><h2>載入房間中…</h2></div>';

  const onlineHumans = S.players.filter(p => p.human && p.connected !== false).length;
  const externalAgents = S.players.filter(p => p.externalAgent && p.connected !== false);
  const activeBots = S.selectedBots.length + externalAgents.length;
  const totalReady = onlineHumans + activeBots;

  const themeOptions = S.themes.map(t =>
    `<option value="${esc(t.id)}" ${st.themeId === t.id ? 'selected' : ''}>${esc(t.name)}（${t.count} 題）</option>`
  ).join('') + `<option value="custom" ${st.themeId === 'custom' ? 'selected' : ''}>群組自訂題庫（已填 ${st.customWordsCount} 題）</option>`;

  const currentThemeObj = S.themes.find(t => t.id === st.themeId);
  const extras = [
    currentThemeObj?.submitted ? `${currentThemeObj.submitted} 題是大家偷偷投稿的` : '',
    currentThemeObj?.aiOnly ? `${currentThemeObj.aiOnly} 題太難畫，只有 AI 畫的時候會出` : '',
  ].filter(Boolean).join('，');
  const pitchHtml = S.themes.some(t => t.id === 'memes')
    ? '<div class="lobby-pitch"><span class="muted">想到大家都懂的梗？投進「網路梗」題庫，別人看不到內容</span><button type="button" class="btn small" data-open-submit>偷偷投稿</button></div>'
    : '';
  const themeDesc = st.themeId === 'custom'
    ? '每行一題，冒號後面可加同義詞。冷門的梗建議用「|」補上說明和畫法，AI 才畫得出來：題目:同義詞 | 這是什麼梗 | 可以畫什麼 | 出自哪個梗（最後一格相同的題目不會同時出現在三選一）'
    : (currentThemeObj?.description || '') + (extras ? `。其中 ${extras}` : '');

  const canControl = S.isHost || S.isAdmin;
  if (!canControl) {
    const chosenName = st.themeId === 'custom' ? st.customThemeName : (currentThemeObj?.name || st.themeId);
    const botNames = [
      ...externalAgents.map(a => a.name),
      ...S.selectedBots.map(b => b.name),
    ].join('、') || '無（純真人）';
    const hostPlayer = S.players.find(p => p.human && p.isHost);
    const hostLabel = hostPlayer ? `目前房主：${hostPlayer.name}，等待開局中…` : '等待房主設定題庫並按下「開始遊戲」…';
    return `<div class="card lobby-card">
      <div class="lobby-head">
        <h2>大廳等待開局</h2>
        <span class="chip">目前參賽 ${totalReady} 人</span>
      </div>
      <div class="muted">${esc(hostLabel)}（若需接管開局，可點右上設定開啟「管理員主控台」）</div>
      <div class="lobby-grid">
        <div class="lobby-block"><label class="lbl">題庫主題</label><div><b>${esc(chosenName)}</b></div></div>
        <div class="lobby-block"><label class="lbl">AI 參賽選手</label><div><b>${esc(botNames)}</b></div></div>
        <div class="lobby-block"><label class="lbl">每輪作畫時間</label><div><b>${st.roundSeconds} 秒</b></div></div>
        <div class="lobby-block"><label class="lbl">作答方式</label><div><b>聊天即猜題（不限次數）</b></div></div>
        <div class="lobby-block"><label class="lbl">AI 猜題節奏</label><div><b>${esc(AI_LEVEL_LABELS[st.aiLevel] || '')}</b></div></div>
      </div>
      ${pitchHtml}
    </div>`;
  }

  const selectedChips = S.selectedBots.length
    ? S.selectedBots.map(b =>
        `<span class="bot-chip" style="--c:${b.color}">
          <span>${esc(b.name)}</span>
          <small class="muted">${esc(b.provider === 'gemini' ? 'Gemini' : 'OpenAI')}</small>
          <button type="button" data-remove-bot="${esc(b.id)}" title="移除">×</button>
        </span>`
      ).join('')
    : '<span class="muted">尚未加入 API 模型（若已有外部 Agent 或兩位以上真人即可直接開局）</span>';

  const hasAnyProvider = Boolean(S.providers?.gemini || S.providers?.openai);
  const haltWarn = S.aiHalted
    ? '<div class="form-error">目前管理員已開啟「AI 緊急煞車」，開局後 API AI 將暫停運作；可於右上房間面板解除。</div>'
    : '';
  const customTooFew = st.themeId === 'custom' && (st.customWordsCount || 0) < 3;
  const startBlockedReason = totalReady < 2
    ? '至少需要 2 位參賽者才能開局'
    : customTooFew
      ? `自訂題庫至少需要 3 題（目前 ${st.customWordsCount || 0} 題），填寫後請先按「套用自訂題庫」`
      : '所有設定已即時同步給全房';

  return `<div class="card lobby-card">
    <div class="lobby-head">
      <h2>${S.isAdmin && !S.isHost ? '管理員開局設定' : '房主開局設定'}</h2>
      <span class="chip">真人 ${onlineHumans} ＋ AI ${activeBots} ＝ ${totalReady} 人</span>
    </div>
    ${haltWarn}

    <div class="lobby-block">
      <label class="lbl">選擇題庫主題（參考 Gartic.io 分類，純繁體中文）</label>
      <select id="lobby-theme">${themeOptions}</select>
      <div class="muted">${esc(themeDesc)}</div>
      ${pitchHtml}
    </div>

    <div id="custom-words-box" class="lobby-block ${st.themeId === 'custom' ? '' : 'hidden'}">
      <label class="lbl">自訂題庫內容（每行一題，至少 3 題，填完點擊套用）</label>
      <textarea id="lobby-custom-words" rows="4" placeholder="範例：&#10;珍珠奶茶:珍奶,波霸奶茶&#10;半夜吃鹽酥雞&#10;驚訝皮卡丘:皮卡丘嚇到 | 皮卡丘張大嘴的截圖，用在早就知道的結果 | 黃色大臉、張開的嘴 | 皮卡丘">${esc(S.customWordsDraft)}</textarea>
      <div style="display:flex;justify-content:flex-end">
        <button type="button" id="btn-apply-custom" class="btn small">套用自訂題庫</button>
      </div>
    </div>

    <div class="lobby-grid">
      <div class="lobby-block">
        <label class="lbl">每輪作畫秒數</label>
        <select id="lobby-seconds">
          ${[45, 60, 75, 90, 120].map(sec => `<option value="${sec}" ${st.roundSeconds === sec ? 'selected' : ''}>${sec} 秒</option>`).join('')}
        </select>
      </div>
      <div class="lobby-block">
        <label class="lbl">AI 猜題節奏</label>
        <select data-ai-level>${aiLevelOptions(st.aiLevel)}</select>
      </div>
    </div>

    <div class="lobby-block">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <label class="lbl">API 模型選配（從可用清單挑選加入本場 AI 選手）</label>
        ${hasAnyProvider ? `<button type="button" id="btn-refresh-models" class="btn small" ${S.loadingModels ? 'disabled' : ''}>${S.loadingModels ? '查詢中…' : '重新整理模型'}</button>` : ''}
      </div>
      <div class="vendor-grid">
        ${renderVendorCard('gemini')}
        ${renderVendorCard('openai')}
      </div>
      <div class="selected-bots">${selectedChips}</div>
    </div>

    <div class="lobby-actions">
      <span class="muted">${esc(startBlockedReason)}</span>
      <button type="button" id="btn-start-match" class="btn primary" ${totalReady < 2 || customTooFew ? 'disabled' : ''}>開始遊戲</button>
    </div>
  </div>`;
}

function waitingHtml() {
  const back = S.isHost || S.isAdmin
    ? '<button type="button" class="btn" data-host="return_lobby">結束比賽回大廳</button>'
    : '';
  return `<div class="countdown">人數不足，等待其他玩家加入後自動繼續…</div>${back}`;
}

function overlayHtml(r, ph, total, delta) {
  if (ph === 'lobby' && S.waiting) return `<div class="card"><h2>比賽暫停中</h2>${waitingHtml()}</div>`;
  if (ph === 'lobby') return buildLobbyOverlayHtml();

  if (ph === 'ready') {
    const d = S.byId[r.drawer] || { name: r.drawer, color: '#5b5bf0' };
    const startSec = autoLeft('start');
    const chooseSec = autoLeft('auto-choose');

    if (!REPLAY_URL && r.drawer === S.you) {
      const cd = chooseSec ? `<div class="countdown"><b>${chooseSec}</b>秒後自動選</div>` : '';
      const reroll = r.rerolls ? '<button type="button" class="btn small" data-reroll>都沒聽過，換三題</button>' : '';
      const notes = r.notes || {};
      const hasNotes = Object.keys(notes).length > 0;
      const btns = (r.candidates || []).map(w => {
        const { about, draw } = notes[w] || {};
        const note = `${about ? `<small>${esc(about)}</small>` : ''}${draw ? `<small class="tip">可以畫：${esc(draw)}</small>` : ''}`;
        return `<button type="button" data-word="${esc(w)}">${note ? `<b>${esc(w)}</b>${note}` : esc(w)}</button>`;
      }).join('');
      return `<div class="card">
        ${ava(d)}
        <div class="sub">第 ${r.no} / ${r.totalRounds} 輪 · 主題「${esc(r.theme)}」</div>
        <h2>輪到你作畫！請三選一</h2>
        <div class="choices${hasNotes ? ' noted' : ''}">${btns}</div>
        <div class="pick-foot">${reroll}${cd}</div>
      </div>`;
    }

    const extra = REPLAY_URL
      ? '<div class="muted">即將開始回放</div>'
      : startSec
        ? `<div class="countdown"><b>${startSec}</b>秒後開局</div>`
        : chooseSec
          ? `<div class="countdown">等待 ${esc(d.name)} 選題（<b>${chooseSec}</b>秒）</div>`
          : '<div class="muted">準備開局中…</div>';

    return `<div class="card">
      ${ava(d)}
      <div class="sub">第 ${r.no} / ${r.totalRounds} 輪 · 主題「${esc(r.theme)}」</div>
      <h2>${esc(d.name)} 作畫</h2>
      ${extra}
    </div>`;
  }

  if (ph === 'ended') {
    const gains = S.players.map(p =>
      `<div class="gain">${ava(p)}<b class="${delta[p.id] ? '' : 'zero'}">+${delta[p.id] || 0}</b></div>`
    ).join('');

    let finalHtml = '';
    if (!REPLAY_URL && S.game?.matchOver) {
      const sorted = [...S.players].sort((a, b) => (total[b.id] || 0) - (total[a.id] || 0));
      finalHtml = '<div class="ranking">' + sorted.map((p, i) =>
        `<div class="rank"><span class="no">${i + 1}</span>${ava(p)}<span>${esc(p.name)}</span><b>${total[p.id] || 0} 分</b></div>`
      ).join('') + '</div>';
      if (S.isHost || S.isAdmin) {
        finalHtml += '<div style="display:flex;gap:8px;margin-top:6px"><button type="button" class="btn primary" data-host="return_lobby">回到大廳開新局</button></div>';
      }
    }

    // 公布答案時順手回報沒聽過的梗；太多人不懂的題目以後就不再出
    let unknownHtml = '';
    if (!REPLAY_URL && r.memeWords) {
      const mine = S.myUnknown?.round === r.uid ? S.myUnknown.unknown : r.unknown.includes(S.you);
      const others = r.unknown.filter(id => id !== S.you).length;
      const count = others + (mine ? 1 : 0);
      unknownHtml = `<button type="button" class="btn small${mine ? ' on' : ''}" data-unknown="${mine ? '' : '1'}">${mine ? `${icon('check')}沒聽過` : '沒聽過這個梗'}${count ? `（${count} 人）` : ''}</button>`;
    }

    const nextSec = autoLeft('next');
    const nextHtml = S.waiting && !REPLAY_URL
      ? waitingHtml()
      : nextSec ? `<div class="countdown"><b>${nextSec}</b>秒後進入下一輪</div>` : '';
    return `<div class="card">
      <div class="sub">本輪答案</div>
      <h1>${esc(r.word)}</h1>
      ${r.about ? `<div class="about">${esc(r.about)}</div>` : ''}
      <div class="gains">${gains}</div>
      ${finalHtml}
      <div class="pick-foot">${unknownHtml}${nextHtml}</div>
    </div>`;
  }

  return '';
}

const seenFx = new Set();
function effects(evs, t) {
  for (const e of evs) {
    if (!['start', 'correct', 'end'].includes(e.type) || t - e.at > 3000) continue;
    const k = `${roundKey()}:${e.id}`;
    if (seenFx.has(k)) continue;
    seenFx.add(k);
    if (e.type === 'correct') {
      const p = S.byId[e.player];
      pop(`${icon('check')} ${esc(p?.name || e.player)} 猜對了！+${e.points}`);
      playTone([523.25, 659.25, 783.99], 0.09, 0.08, 'triangle');
    } else if (e.type === 'start') {
      pop('開始作畫！', 'info');
      playTone([440, 587.33], 0.1, 0.07, 'sine');
    } else if (e.type === 'end') {
      const txt = { all: '全員猜對！', time: '時間到！', host: '本輪結束', drawer: '畫手離開，換下一位' }[e.reason] || '本輪結束';
      pop(txt, 'info');
      playTone([523.25, 392], 0.14, 0.07, 'sine');
    }
  }
}

function pop(html, cls = '') {
  const el = document.createElement('div');
  el.className = `pop ${cls}`;
  el.innerHTML = html;
  el.addEventListener('animationend', () => el.remove());
  $('#round-effects').append(el);
}

const cache = {};
function setEl(sel, value, html = false) {
  if (cache[sel] === value) return;
  cache[sel] = value;
  const el = $(sel);
  if (!el) return;
  if (html) el.innerHTML = value;
  else el.textContent = value;
}

function updateChatInput() {
  if (REPLAY_URL) {
    $('#chat-form').classList.add('hidden');
    return;
  }
  const input = $('#chat-input');
  const submit = $('#input-row button');
  submit.disabled = !S.connected;

  if (!S.round) {
    input.placeholder = '在大廳直接跟大家聊天…';
  } else if (S.round.phase !== 'drawing') {
    input.placeholder = '跟大家聊聊…';
  } else if (S.round.drawer === S.you) {
    input.placeholder = '跟大家聊聊…（輸入答案會自動打碼）';
  } else if (canGuess()) {
    input.placeholder = '直接輸入繁體中文猜題或聊天…';
  } else {
    input.placeholder = '已猜對！繼續聊天互動…';
  }
}

function updateDrawerPanel() {
  if (REPLAY_URL) return;
  $('#submit-section').classList.toggle('hidden', !S.themes.some(t => t.id === 'memes'));
  setEl('#my-words', S.myWords.map(w =>
    `<span class="bot-chip" title="${esc(w.about)}">${esc(w.word)}<button type="button" data-remove-word="${esc(w.word)}" title="刪掉這一題">×</button></span>`
  ).join(''), true);
  const canHost = S.isHost || S.isAdmin;
  $('#host-controls').classList.toggle('hidden', !canHost);
  if (canHost) {
    const ph = S.round?.phase;
    $('#drawer-panel [data-host="force_start"]').disabled = ph !== 'ready';
    $('#drawer-panel [data-host="end_round"]').disabled = ph !== 'drawing';
    $('#btn-auto').textContent = S.autoPaused ? '恢復自動' : '暫停自動';
    setEl('#panel-ai-level', aiLevelOptions(S.settings?.aiLevel), true);

    const otherHumans = S.players.filter(p => p.human && p.connected !== false && p.id !== S.you);
    const selHtml = otherHumans.length
      ? otherHumans.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')
      : '<option value="">無其他在線真人</option>';
    setEl('#transfer-select', selHtml, true);
    $('#btn-transfer').disabled = otherHumans.length === 0;
  }

  // 管理員主控台顯示邏輯
  const canAdmin = S.adminPasswordEnabled ? S.isAdmin : S.isHost;
  $('#admin-auth-form').classList.toggle('hidden', !S.adminPasswordEnabled || S.isAdmin);
  $('#admin-controls').classList.toggle('hidden', !canAdmin);
  const noteEl = $('#admin-note');
  if (!S.adminPasswordEnabled && !S.isHost) {
    noteEl.textContent = '伺服器尚未設定 ADMIN_PASSCODE，目前僅限房主使用管理功能。';
    noteEl.classList.remove('hidden');
  } else if (!S.adminPasswordEnabled && S.isHost) {
    noteEl.textContent = '提示：建議於 .env 設定 ADMIN_PASSCODE，即可隨時以管理員密碼接管控制。';
    noteEl.classList.remove('hidden');
  } else {
    noteEl.classList.add('hidden');
  }

  if (canAdmin) {
    $('#ai-halt-banner').classList.toggle('hidden', !S.aiHalted);
    const haltBtn = $('#btn-halt-ai');
    haltBtn.textContent = S.aiHalted ? '解除 AI 煞車' : '緊急停止所有 AI';
    haltBtn.className = S.aiHalted ? 'btn primary' : 'btn danger';

    // 管理員踢人名單（排除自己，列出所有真人／離線殘留／外部 AI／API 模型）
    const kickables = S.players.filter(p => p.id !== S.you);
    const kickHtml = kickables.length
      ? kickables.map(p => {
          const stateLabel = p.human
            ? (p.connected === false ? '已離線' : '在線')
            : p.externalAgent ? '外部 AI' : 'API 模型';
          return `<option value="${esc(p.id)}">${esc(p.name)}（${stateLabel}）</option>`;
        }).join('')
      : '<option value="">房內無其他玩家可踢除</option>';
    setEl('#admin-kick-select', kickHtml, true);
    $('#btn-kick-player').disabled = kickables.length === 0;
  }

  const me = S.byId[S.you];
  if (me) {
    const tags = [S.isHost && '房主', S.isAdmin && '管理員'].filter(Boolean).join('・');
    setEl('#me-label', tags ? `${me.name}（${tags}）` : me.name);
  }

  const groups = [];
  if (S.game?.rounds?.length) {
    groups.push({ id: S.game.id, theme: `${S.game.theme}（本場）`, rounds: S.game.rounds });
  }
  for (const g of S.replays || []) {
    if (g.id !== S.game?.id && g.rounds?.length) groups.push(g);
  }
  const repHtml = groups.length
    ? groups.map(g =>
        `<div class="replay-group-title">${esc(g.theme)} · ${esc(g.id.slice(0, 8))}</div>` +
        g.rounds.map(x => {
          const dName = x.drawerName || S.byId[x.drawer]?.name || x.drawer;
          return `<a href="/?replay=${encodeURIComponent(x.url)}" target="_blank">
            <span>第 ${x.no} 輪 · ${esc(dName)} 畫「${esc(x.word)}」</span>${icon('play')}
          </a>`;
        }).join('')
      ).join('')
    : '<div class="muted">目前還沒有已完成的回合紀錄</div>';
  setEl('#replay-list', repHtml, true);
}

let feedKey = '';
let feedLast = 0;
let feedCount = 0;
// 智慧自動捲動：玩家往上翻舊紀錄時才停止跟著捲。要記住狀態而不是每次量距離，
// 否則手機輪到自己畫、工具列把聊天室擠矮之後，就會誤判成「正在翻舊紀錄」而不再捲動
let feedStick = true;
{
  const feedEl = $('#feed');
  feedEl.addEventListener('scroll', () => {
    feedStick = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 64;
  }, { passive: true });
  new ResizeObserver(() => { if (feedStick) feedEl.scrollTop = feedEl.scrollHeight; }).observe(feedEl);
}
// 聊天室只補新增的訊息。以前每則訊息都重建全部 300 則，人一多手機就會卡到畫圖
function updateFeed(r, evs) {
  const items = REPLAY_URL ? evs : S.chatLog;
  const idOf = e => e.logId || e.id || 0;
  const key = REPLAY_URL ? roundKey() : `${S.game?.id || 'lobby'}|${S.chatEpoch}`;
  const last = items.length ? idOf(items.at(-1)) : 0;
  if (key === feedKey && last === feedLast && (items.length > 0) === (feedCount > 0)) return;

  const feedEl = $('#feed');
  const stick = feedStick; // 重建內容時瀏覽器可能先觸發捲動事件，所以先記下來
  const canAppend = key === feedKey && feedCount > 0 && last > feedLast && idOf(items[0]) <= feedLast + 1;
  if (canAppend) {
    feedEl.insertAdjacentHTML('beforeend', items.filter(e => idOf(e) > feedLast).map(e => feedHtml(r, e)).join(''));
    while (feedEl.childElementCount > 300) feedEl.firstElementChild.remove();
  } else {
    feedEl.innerHTML = items.length
      ? items.map(e => feedHtml(r, e)).join('')
      : '<div class="sys">歡迎來到群組你畫我猜！直接打字即可聊天與猜題</div>';
  }
  feedKey = key;
  feedLast = last;
  feedCount = items.length;
  if (stick) feedEl.scrollTop = feedEl.scrollHeight;
}

function updateUI() {
  const r = S.round;
  const t = r ? now() : Date.now();
  const ph = phaseOf(r, t);
  const evs = !r ? [] : REPLAY_URL ? r.events.filter(e => e.at <= t) : r.events;
  const { total, delta } = scoresOf(r, evs);

  const dot = $('#conn-dot');
  dot.className = `conn-dot ${REPLAY_URL ? '' : S.connected ? 'on' : 'off'}`;

  setEl('#round-no', r ? `第 ${r.no} / ${r.totalRounds || S.config.totalRounds} 輪` : '大廳準備中');
  const themeName = r?.theme || S.game?.theme || S.themes.find(x => x.id === S.settings?.themeId)?.name || S.settings?.customThemeName || '';
  setEl('#theme', themeName);
  setEl('#mobile-player-count', String(S.players.length));

  const roundSecs = r?.roundSeconds || S.config.roundSeconds || 75;
  const ms = ph === 'drawing' ? Math.max(0, r.endAt - t) : ph === 'ended' ? 0 : roundSecs * 1000;
  const left = Math.ceil(ms / 1000);
  setEl('#time', String(left));
  $('#timer-ring').style.strokeDashoffset = 131.95 * (1 - ms / (roundSecs * 1000));
  $('#timer').classList.toggle('urgent', ph === 'drawing' && left <= 10);
  if (ph === 'drawing' && left > 0 && left <= 10 && left !== S.lastTickSecond) {
    S.lastTickSecond = left;
    playTone([880], 0.04, 0.035, 'sine');
  } else if (ph !== 'drawing') {
    S.lastTickSecond = -1;
  }

  setEl('#word', wordHtml(r, ph), true);
  setEl('#players', playersHtml(r, ph, evs, total, delta), true);
  updateSpeech(REPLAY_URL ? evs : S.chatLog, t);

  document.body.dataset.phase = ph === 'ended' && S.game?.matchOver ? 'over' : ph;
  const overlayEl = $('#overlay');
  overlayEl.className = ph === 'drawing' ? '' : `show ${ph}`;
  if (ph === 'lobby' && !S.waiting) {
    // 重要：清除 #overlay 的 setEl 快取，避免返回大廳再開新局時畫面沒更新
    delete cache['#overlay'];
    if ((S.isHost || S.isAdmin) && (S.providers.gemini || S.providers.openai) && !S.availableModels.gemini && !S.availableModels.openai && !S.loadingModels) {
      fetchAvailableModels(false);
    }
    const sig = JSON.stringify({
      isHost: S.isHost,
      isAdmin: S.isAdmin,
      aiHalted: S.aiHalted,
      settings: S.settings,
      providers: S.providers,
      selectedBots: S.selectedBots.map(b => b.id),
      loadingModels: S.loadingModels,
      modelsCount: [S.availableModels.gemini?.models?.length, S.availableModels.openai?.models?.length, S.availableModels.gemini?.error, S.availableModels.openai?.error],
      humans: S.players.filter(p => p.human).map(p => [p.id, p.connected]),
      agents: S.players.filter(p => p.externalAgent).map(p => [p.id, p.connected]),
      themeCounts: S.themes.map(t => t.count),
    });
    if (sig !== S.lobbyRenderSig) {
      // 重繪前先記住使用者在下拉選單選好的模型，避免點「加入」後跳回第一個
      const prevGem = overlayEl.querySelector('[data-vendor-select="gemini"]')?.value;
      const prevOai = overlayEl.querySelector('[data-vendor-select="openai"]')?.value;
      // 有人進出會觸發重繪：保留房主正在輸入的自訂題庫游標與捲動位置
      const ta = $('#lobby-custom-words');
      const typing = ta && document.activeElement === ta
        ? { start: ta.selectionStart, end: ta.selectionEnd, top: ta.scrollTop }
        : null;
      S.lobbyRenderSig = sig;
      overlayEl.innerHTML = buildLobbyOverlayHtml();
      const gemSel = overlayEl.querySelector('[data-vendor-select="gemini"]');
      const oaiSel = overlayEl.querySelector('[data-vendor-select="openai"]');
      if (gemSel && prevGem && [...gemSel.options].some(o => o.value === prevGem)) gemSel.value = prevGem;
      const newTa = $('#lobby-custom-words');
      if (typing && newTa) {
        newTa.focus({ preventScroll: true });
        newTa.setSelectionRange(typing.start, typing.end);
        newTa.scrollTop = typing.top;
      }
      if (oaiSel && prevOai && [...oaiSel.options].some(o => o.value === prevOai)) oaiSel.value = prevOai;
    }
  } else {
    S.lobbyRenderSig = '';
    setEl('#overlay', overlayHtml(r, ph, total, delta), true);
  }

  updateFeed(r, evs);
  effects(evs, t);

  const drawable = canDraw();
  $('#toolbar').classList.toggle('off', !drawable);
  // 輪到自己選題或作畫時收起鍵盤，把畫面還給畫板
  const myTurn = !REPLAY_URL && r?.drawer === S.you && ph !== 'ended' ? `${roundKey()}/${ph}` : '';
  if (myTurn && myTurn !== S.lastTurnKey && document.body.dataset.kb === 'chat') $('#chat-input').blur();
  // 全螢幕只在自己作畫時需要；部分 Android 全螢幕時鍵盤會直接蓋住輸入框，所以畫完就退出
  if (!myTurn && S.lastTurnKey && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  S.lastTurnKey = myTurn;
  board.classList.toggle('drawable', drawable);

  updateChatInput();
  updateDrawerPanel();
}

// ===== 本地樂觀送出動作（0ms 即時顯示，絕不閃爍） =====
function commitLocalAction(action) {
  const clientOpId = nextOpId();
  const op = { clientOpId, action: { ...action, clientOpId }, sentAt: 0, via: null };
  S.pendingOps.push(op);
  sendDraw([op]);
}

function sendDraw(ops) {
  // 還有筆畫走 HTTP 在路上時，後面的也跟著走 HTTP，避免兩條路先後順序顛倒
  const ws = !httpDrawBusy && S.wsReady && S.ws?.readyState === WebSocket.OPEN ? S.ws : null;
  for (const op of ops) {
    op.sentAt = Date.now();
    op.via = ws;
  }
  if (ws) ws.send(JSON.stringify({ type: 'draw', actions: ops.map(op => op.action) }));
  else sendDrawHttp(ops);
}

// HTTP 備援時一個請求帶走所有累積的筆畫，不要一筆等一次來回
let httpDrawOps = [];
let httpDrawBusy = false;
function sendDrawHttp(ops) {
  httpDrawOps.push(...ops);
  if (httpDrawBusy) return;
  httpDrawBusy = true;
  const next = () => {
    httpQueue = httpQueue.then(async () => {
      const batch = httpDrawOps.splice(0, 40).filter(op => S.pendingOps.includes(op));
      if (batch.length && canDraw()) await postAction({ type: 'draw', actions: batch.map(op => op.action) });
      if (httpDrawOps.length) next();
      else httpDrawBusy = false;
    });
  };
  next();
}

// 斷線期間畫的筆畫伺服器可能沒收到：依原順序補送（伺服器會依 clientOpId 去重）。
// 同一條 WebSocket 還活著就一定會依序送達，只是慢，這時重送反而讓網路更塞。
function flushPendingOps() {
  if (!canDraw() || !S.pendingOps.length || httpDrawBusy) return;
  const t = Date.now();
  const lost = op => (op.via ? op.via !== S.ws || t - op.sentAt > 8000 : t - op.sentAt > 4000);
  if (!lost(S.pendingOps[0])) return;
  sendDraw(S.pendingOps.slice(0, 40));
}

function dropPendingOps(ids) {
  const gone = new Set(ids);
  const newest = S.pendingOps.filter(op => gone.has(op.clientOpId)).at(-1);
  // 同一條連線會照順序送達：後面的筆畫都確認了，前面還沒確認的就是掉了，下次檢查立刻補送（伺服器會去重）
  for (const op of S.pendingOps) {
    if (op === newest) break;
    if (newest && op.via === newest.via) op.sentAt = 0;
  }
  S.pendingOps = S.pendingOps.filter(op => !gone.has(op.clientOpId));
}

// 即時預覽：第一次送完整筆畫，之後只送新增的點（否則一筆越長、重複傳送越多）
function sendLiveStroke(a) {
  const nowMs = performance.now();
  if (nowMs - S.lastLiveSent <= 70) return;
  S.lastLiveSent = nowMs;
  if (!S.wsReady) {
    S.liveSid = '';
    return;
  }
  if (!a.points) {
    sendWs({ type: 'live_stroke', stroke: { tool: a.tool, color: a.color, size: a.size, from: a.from, to: a.to } });
    return;
  }
  const stroke = S.liveSid === a.sid
    ? { sid: a.sid, at: S.liveCount, append: a.points.slice(S.liveCount) }
    : { sid: a.sid, tool: a.tool, color: a.color, size: a.size, points: a.points };
  if (stroke.append && !stroke.append.length) return;
  S.liveSid = a.sid;
  S.liveCount = a.points.length;
  sendWs({ type: 'live_stroke', stroke });
}

const MAX_STROKE_POINTS = 1500; // 伺服器單筆上限 2000 點，超長筆畫自動接續成下一筆

// ===== 觸控與滑鼠畫畫（自由畫筆 + Gartic.io 幾何圖形） =====
function pointerPos(e, rect = board.getBoundingClientRect()) {
  return [
    Math.min(W, Math.max(0, Math.round(((e.clientX - rect.left) * W) / rect.width))),
    Math.min(H, Math.max(0, Math.round(((e.clientY - rect.top) * H) / rect.height))),
  ];
}

function snapShapePoint(tool, from, to, shiftKey) {
  if (!shiftKey) return to;
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  if (tool === 'line') {
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const len = Math.hypot(dx, dy);
    return [
      Math.min(W, Math.max(0, Math.round(from[0] + Math.cos(angle) * len))),
      Math.min(H, Math.max(0, Math.round(from[1] + Math.sin(angle) * len))),
    ];
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return [
    Math.min(W, Math.max(0, from[0] + Math.sign(dx || 1) * side)),
    Math.min(H, Math.max(0, from[1] + Math.sign(dy || 1) * side)),
  ];
}

board.addEventListener('pointerdown', e => {
  // 鍵盤開著時點畫板＝收起鍵盤。版面會跟著變大，所以這一下不當成下筆
  if (document.body.dataset.kb) {
    document.activeElement?.blur();
    return;
  }
  if (!canDraw()) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  // 系統手勢偶爾會吃掉「手指離開」的通知。同類型的新主指標出現代表上一筆早就結束，先收掉，免得之後都畫不出來
  if (S.drawing && e.isPrimary && e.pointerType === S.activePointerType && e.pointerId !== S.activePointerId) finishStroke();
  // 鎖定單指觸控，避免手機繪圖時第二根手指或掌心誤觸扯斷筆畫
  if (S.drawing && S.activePointerId !== null && e.pointerId !== S.activePointerId) return;
  e.preventDefault();
  const p = pointerPos(e);
  if (S.tool === 'fill') {
    commitLocalAction({ tool: 'fill', color: S.color, at: p });
    return;
  }
  S.activePointerId = e.pointerId;
  S.activePointerType = e.pointerType;
  try { board.setPointerCapture(e.pointerId); } catch { /* ignore */ }

  if (SHAPE_TOOLS.has(S.tool)) {
    S.drawing = {
      tool: S.tool,
      color: S.color,
      size: S.size,
      from: p,
      to: p,
      t0: performance.now(),
    };
    return;
  }

  const eraser = S.tool === 'eraser';
  S.drawing = {
    tool: S.tool,
    color: eraser ? '#ffffff' : S.color,
    size: eraser ? Math.min(48, Math.round(S.size * 1.8)) : S.size,
    points: [p],
    sid: nextOpId(),
    t0: performance.now(),
  };
});

board.addEventListener('pointermove', e => {
  const a = S.drawing;
  if (!a || (S.activePointerId !== null && e.pointerId !== S.activePointerId)) return;
  e.preventDefault();

  if (SHAPE_TOOLS.has(a.tool)) {
    a.to = snapShapePoint(a.tool, a.from, pointerPos(e), e.shiftKey);
    sendLiveStroke(a);
    return;
  }

  // 手機忙不過來時瀏覽器會把好幾個觸控點合併成一次事件，要全部取出來，線條才不會變成一段段直線
  const merged = e.getCoalescedEvents?.() || [];
  const rect = board.getBoundingClientRect();
  let added = false;
  for (const ev of merged.length ? merged : [e]) {
    const p = pointerPos(ev, rect);
    const last = a.points.at(-1);
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 2.5) continue;
    a.points.push(p);
    added = true;
  }
  if (!added) return;
  if (a.points.length >= MAX_STROKE_POINTS) {
    commitStroke(a);
    S.drawing = { ...a, points: [a.points.at(-1)], sid: nextOpId(), t0: performance.now() };
    return;
  }
  sendLiveStroke(a);
});

function commitStroke(a) {
  commitLocalAction({
    tool: a.tool,
    color: a.color,
    size: a.size,
    points: a.points,
    duration: Math.round(performance.now() - a.t0),
  });
}

function finishStroke(e) {
  const a = S.drawing;
  if (!a) return;
  if (e && S.activePointerId !== null && e.pointerId !== S.activePointerId) return;
  S.drawing = null;
  S.activePointerId = null;

  // 若剛好在放開手指前本輪已結束，不要再送出無效封包避免跳錯誤提示
  if (!canDraw()) return;

  if (SHAPE_TOOLS.has(a.tool)) {
    if (Math.hypot(a.to[0] - a.from[0], a.to[1] - a.from[1]) < 2) {
      sendWs({ type: 'live_stroke', stroke: null });
      return;
    }
    commitLocalAction({
      tool: a.tool,
      color: a.color,
      size: a.size,
      from: a.from,
      to: a.to,
      duration: Math.round(performance.now() - a.t0),
    });
    return;
  }

  commitStroke(a);
}
board.addEventListener('pointerup', finishStroke);
board.addEventListener('pointercancel', finishStroke);
board.addEventListener('lostpointercapture', finishStroke);
board.addEventListener('contextmenu', e => { if (canDraw()) e.preventDefault(); });

// ===== 手機作畫防誤觸 =====
// 光靠 CSS 擋不住：iPhone 的長按選字、放大鏡、左右滑返回，都要在手指碰到的當下取消才有用。
// 輪到自己畫時，畫板和周圍空白處一律取消；按鈕、輸入框與可捲動的清單照常
const TOUCH_KEEP = 'button, input, select, textarea, label, a, #feed, #players, #overlay.show';
$('#app').addEventListener('touchstart', e => {
  if (!canDraw() || !e.cancelable) return;
  // 畫到一半手掌碰到工具列：不要變成按下「清空」
  const palm = S.drawing && e.touches.length > 1;
  if (palm || !e.target.closest(TOUCH_KEEP)) e.preventDefault();
}, { passive: false });
board.addEventListener('touchmove', e => { if (canDraw() && e.cancelable) e.preventDefault(); }, { passive: false });

// 返回手勢防呆：先墊一筆瀏覽紀錄，誤觸返回時只會退掉這一筆，人還留在遊戲裡
const isTouch = matchMedia('(pointer: coarse)').matches;
let backArmed = Boolean(history.state?.stay);
let backWarnedAt = 0;
function armBackGuard() {
  if (backArmed || REPLAY_URL || !isTouch || !S.token || S.intentionalLeave) return;
  if (Date.now() - backWarnedAt < 3000) return; // 剛提醒過，讓真的想離開的人走得掉
  backArmed = true;
  history.pushState({ stay: true }, '');
}
addEventListener('popstate', () => {
  if (!backArmed) return;
  backArmed = false;
  if (!S.token || S.intentionalLeave) {
    history.back();
    return;
  }
  if (!$('#drawer-panel').classList.contains('hidden')) {
    setDrawerOpen(false);
    armBackGuard();
    return;
  }
  if (canDraw()) {
    armBackGuard();
    toast('已擋下返回，可以繼續畫');
    return;
  }
  backWarnedAt = Date.now();
  toast('再返回一次就會離開遊戲', 'warn');
  setTimeout(armBackGuard, 3100);
});
// 瀏覽器只認「使用者點過畫面之後」墊的紀錄，所以跟著點擊補
addEventListener('click', armBackGuard, true);

// 全螢幕：Android 進全螢幕後系統會停用邊緣返回手勢。iPhone 的網頁不支援，改用「加入主畫面」
const canFullscreen = isTouch && Boolean(document.fullscreenEnabled);
$('#fullscreen-btn').classList.toggle('hidden', !canFullscreen);
function enterFullscreen() {
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
}
$('#fullscreen-btn').addEventListener('click', () => {
  const on = !document.fullscreenElement;
  localStorage.setItem('draw_fullscreen', on ? '1' : '0');
  if (on) enterFullscreen();
  else document.exitFullscreen().catch(() => {});
});
document.addEventListener('fullscreenchange', () => $('#fullscreen-btn').classList.toggle('on', Boolean(document.fullscreenElement)));

// ===== 手機鍵盤：跳出時把介面縮進剩下的空間，打字時也看得到畫板 =====
const vv = window.visualViewport;
const fullHeights = new Map(); // 螢幕寬度 → 沒有鍵盤時的高度（直拿、橫拿分開記；取最大值，鍵盤收到一半時才不會記錯）
let kbCheckTimer = null;
function kbField() {
  const el = document.activeElement;
  if (el === $('#chat-input')) return 'chat';
  return el?.matches?.('#overlay textarea, #overlay input:not([type="checkbox"]):not([type="radio"]):not([type="range"])') ? 'form' : '';
}
function fitKeyboard() {
  if (!vv || !isTouch) return;
  const field = kbField();
  const width = Math.round(vv.width * vv.scale);
  if (!field && !document.fullscreenElement) fullHeights.set(width, Math.max(innerHeight, vv.height, fullHeights.get(width) || 0));
  const full = fullHeights.get(width) || innerHeight;
  // 差不到 120px 的是網址列伸縮；放大畫面時高度也會變小，不能當成鍵盤
  const open = field && vv.scale < 1.05 && full - vv.height > 120;
  const body = document.body;
  if (!open) {
    if (body.dataset.kb) {
      delete body.dataset.kb;
      scrollTo(0, 0);
    }
    return;
  }
  if (scrollY) scrollTo(0, 0); // iPhone 會自己把頁面往上推，先推回來再貼齊看得到的範圍
  body.style.setProperty('--kb-h', `${Math.round(vv.height)}px`);
  body.style.setProperty('--kb-top', `${Math.round(vv.offsetTop)}px`);
  if (body.dataset.kb !== field) {
    body.dataset.kb = field;
    if (field === 'form') document.activeElement.scrollIntoView({ block: 'center' });
  }
}
vv?.addEventListener('resize', fitKeyboard);
vv?.addEventListener('scroll', fitKeyboard);
document.addEventListener('focusin', () => {
  fitKeyboard();
  // 全螢幕時有些手機不會通知網頁鍵盤的高度，輸入框會被蓋住：等一下還量不到就退出全螢幕
  if (isTouch && document.fullscreenElement && kbField()) {
    setTimeout(() => {
      if (kbField() && !document.body.dataset.kb && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }, 900);
  }
});
document.addEventListener('focusout', () => {
  // 大廳重繪會讓焦點短暫離開又回來，稍等一下再判斷
  clearTimeout(kbCheckTimer);
  kbCheckTimer = setTimeout(fitKeyboard, 60);
});
fitKeyboard();
// 按「送出」不要讓輸入框失去焦點，否則鍵盤會收起來，連續猜題時畫面一直跳
$('#input-row button').addEventListener('mousedown', e => e.preventDefault());

// 工具列初始化
$('#palette').innerHTML = PALETTE_COLORS.map(c => `<button type="button" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('');
function syncToolbar() {
  document.querySelectorAll('[data-color]').forEach(b => b.classList.toggle('on', b.dataset.color === S.color));
  document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === S.tool));
  document.querySelectorAll('[data-size]').forEach(b => b.classList.toggle('on', +b.dataset.size === S.size));
  const picker = $('#custom-color');
  if (picker && picker.value.toLowerCase() !== S.color.toLowerCase()) {
    picker.value = S.color;
  }
}
$('#custom-color').addEventListener('input', e => {
  S.color = e.target.value.toLowerCase();
  if (S.tool === 'eraser') S.tool = 'pen';
  syncToolbar();
});
$('#toolbar').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.color) { S.color = b.dataset.color; if (S.tool === 'eraser') S.tool = 'pen'; }
  if (b.dataset.tool) S.tool = b.dataset.tool;
  if (b.dataset.size) S.size = +b.dataset.size;
  if (b.dataset.act && canDraw()) {
    // 畫布完全空白時略過無意義的復原／清空封包
    if (drawnKeys.length === 0 && S.pendingOps.length === 0) return;
    commitLocalAction({ tool: b.dataset.act });
  }
  syncToolbar();
});
syncToolbar();

// ===== Overlay 互動（大廳設定 / 選詞 / 模型增減 / 回大廳） =====
$('#overlay').addEventListener('click', e => {
  const wordBtn = e.target.closest('[data-word]');
  if (wordBtn) {
    sendWs({ type: 'choose_word', word: wordBtn.dataset.word });
    // 上次開過全螢幕的人，之後輪到自己畫就自動進入（瀏覽器規定要由點擊觸發）
    if (canFullscreen && !document.fullscreenElement && localStorage.getItem('draw_fullscreen') === '1') enterFullscreen();
    return;
  }
  const rerollBtn = e.target.closest('[data-reroll]');
  if (rerollBtn) {
    rerollBtn.disabled = true; // 等新題目來，避免連按一次換掉兩批
    sendWs({ type: 'reroll_words', left: S.round?.rerolls });
    return;
  }
  const unknownBtn = e.target.closest('[data-unknown]');
  if (unknownBtn && S.round) {
    S.myUnknown = { round: S.round.uid, unknown: Boolean(unknownBtn.dataset.unknown) };
    sendWs({ type: 'mark_unknown', ...S.myUnknown });
    updateUI();
    return;
  }
  if (e.target.closest('[data-open-submit]')) {
    setDrawerOpen(true);
    $('#submit-section').scrollIntoView({ block: 'start' });
    $('#submit-word').focus();
    return;
  }
  const startBtn = e.target.closest('#btn-start-match');
  if (startBtn && !startBtn.disabled) {
    startBtn.disabled = true;
    startBtn.textContent = '開局中…';
    setTimeout(() => {
      const btn = $('#btn-start-match');
      if (btn && btn.textContent === '開局中…') {
        btn.disabled = false;
        btn.textContent = '開始遊戲';
      }
    }, 2500);
    sendWs({ type: 'start_match' });
    return;
  }
  if (e.target.closest('#btn-refresh-models')) {
    fetchAvailableModels(true);
    return;
  }
  const addBotBtn = e.target.closest('[data-add-bot]');
  if (addBotBtn) {
    const provider = addBotBtn.dataset.addBot;
    const sel = $(`#overlay [data-vendor-select="${provider}"]`);
    const model = sel?.value;
    if (model) sendWs({ type: 'add_bot', provider, model });
    return;
  }
  const rmBotBtn = e.target.closest('[data-remove-bot]');
  if (rmBotBtn) {
    sendWs({ type: 'remove_bot', botId: rmBotBtn.dataset.removeBot });
    return;
  }
  if (e.target.closest('#btn-apply-custom')) {
    const txt = $('#lobby-custom-words')?.value || '';
    S.customWordsDraft = txt;
    localStorage.setItem('draw_custom_words', txt);
    sendWs({ type: 'update_settings', settings: { themeId: 'custom', customWordsText: txt } });
    toast('已套用自訂題庫', 'ok');
    return;
  }
  const hostBtn = e.target.closest('[data-host]');
  if (hostBtn) {
    sendWs({ type: hostBtn.dataset.host });
  }
});

document.addEventListener('change', e => {
  if (e.target.matches('[data-ai-level]')) {
    sendWs({ type: 'update_settings', settings: { aiLevel: e.target.value } });
  }
});
$('#overlay').addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'lobby-theme') {
    const themeId = t.value;
    const patch = { themeId };
    if (themeId === 'custom' && S.customWordsDraft.trim()) {
      patch.customWordsText = S.customWordsDraft;
    }
    sendWs({ type: 'update_settings', settings: patch });
  } else if (t.id === 'lobby-seconds') {
    sendWs({ type: 'update_settings', settings: { roundSeconds: Number(t.value) } });
  } else if (t.id === 'lobby-guesses') {
    sendWs({ type: 'update_settings', settings: { maxGuesses: Number(t.value) } });
  }
});

$('#overlay').addEventListener('input', e => {
  if (e.target.id !== 'lobby-custom-words') return;
  S.customWordsDraft = e.target.value;
  localStorage.setItem('draw_custom_words', e.target.value);
});

// ===== 合併聊天與猜詞表單 =====
$('#chat-form').addEventListener('submit', e => {
  e.preventDefault();
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text || !S.token) return; // 斷線中也能送，接回來會自動補上
  input.value = '';
  sendChat(text);
});

// ===== 抽屜與手機分頁 =====
function setDrawerOpen(open) {
  $('#drawer-panel').classList.toggle('hidden', !open);
  $('#drawer-backdrop').classList.toggle('hidden', !open);
}
$('#panel-toggle').addEventListener('click', () => setDrawerOpen($('#drawer-panel').classList.contains('hidden')));
$('#panel-close').addEventListener('click', () => setDrawerOpen(false));
$('#drawer-backdrop').addEventListener('click', () => setDrawerOpen(false));

$('#admin-auth-form').addEventListener('submit', async e => {
  e.preventDefault();
  const input = $('#admin-passcode-input');
  const passcode = input.value.trim();
  if (!passcode) return;
  try {
    const res = await fetch('/api/admin/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: S.token, passcode }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401 && /加入房間/.test(data.error || '')) {
        toast('連線已過期，正在自動重新連線…', 'warn');
        trySilentRejoin('');
        return;
      }
      throw new Error(data.error || '驗證失敗');
    }
    input.value = '';
    if (data.state) applyServerState(data.state);
    toast('管理員權限已解鎖', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// 偷偷投稿：送出後清空並回到第一格，方便一題接一題
$('#submit-form').addEventListener('submit', e => {
  e.preventDefault();
  const [word, alias, about] = ['#submit-word', '#submit-alias', '#submit-about'].map(sel => $(sel).value.trim());
  if (!word) return toast('請先寫下題目', 'warn');
  if (sendWs({ type: 'submit_word', word, alias, about })) $('#submit-form').reset();
  $('#submit-word').focus();
});
$('#my-words').addEventListener('click', e => {
  const b = e.target.closest('[data-remove-word]');
  if (b) sendWs({ type: 'remove_word', word: b.dataset.removeWord });
});

$('#drawer-panel').addEventListener('click', e => {
  const hb = e.target.closest('[data-host]');
  if (hb) {
    const cmd = hb.dataset.host;
    if (cmd === 'return_lobby' && !confirm('確定結束目前比賽並回到大廳嗎？')) return;
    if (cmd === 'toggle_auto') sendWs({ type: 'toggle_auto', paused: !S.autoPaused });
    else sendWs({ type: cmd });
    return;
  }
  if (e.target.closest('#btn-halt-ai')) {
    sendWs({ type: 'admin_halt_ai', halted: !S.aiHalted });
    return;
  }
  const ab = e.target.closest('[data-admin]');
  if (ab) {
    const cmd = ab.dataset.admin;
    if (cmd === 'admin_shutdown') {
      if (!confirm('確定要直接關閉伺服器嗎？關閉後需重新啟動主機程式才能再連線。')) return;
    } else if (cmd === 'admin_reset_lobby') {
      if (!confirm('確定強制中止所有 AI 並重置大廳？')) return;
    }
    sendWs({ type: cmd });
    return;
  }
  if (e.target.closest('#btn-kick-player')) {
    const targetId = $('#admin-kick-select').value;
    if (!targetId) return;
    const targetName = S.byId[targetId]?.name || '該玩家';
    if (!confirm(`確定要將「${targetName}」踢出房間嗎？`)) return;
    sendWs({ type: 'kick_player', targetId });
    return;
  }
  if (e.target.closest('#btn-transfer')) {
    const targetId = $('#transfer-select').value;
    if (targetId) sendWs({ type: 'transfer_host', targetId });
    return;
  }
  if (e.target.closest('#btn-copy-link')) {
    const url = location.origin + '/';
    navigator.clipboard?.writeText(url)
      .then(() => toast('已複製房間邀請連結！', 'ok'))
      .catch(() => prompt('請手動複製房間網址：', url));
    return;
  }
  if (e.target.closest('#btn-leave')) {
    if (!confirm('確定要離開房間嗎？')) return;
    leaveRoom();
  }
});

async function leaveRoom() {
  S.intentionalLeave = true;
  stopHttpFallbackPolling();
  // 等伺服器確實收到再重新整理，否則其他人會看到你一直掛在名單上
  await fetch('/api/action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'leave', token: S.token }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
  forgetToken();
  sessionStorage.removeItem('draw_passcode');
  location.reload();
}

document.body.dataset.mobileTab = 'chat';
$('#mobile-tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  const tab = b.dataset.tab;
  if (tab === 'panel') {
    setDrawerOpen(true);
    return;
  }
  S.mobileTab = tab;
  document.body.dataset.mobileTab = tab;
  document.querySelectorAll('#mobile-tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === tab));
});

addEventListener('keydown', e => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && canDraw()) {
    e.preventDefault();
    commitLocalAction({ tool: 'undo' });
    return;
  }
  if (!REPLAY_URL && (e.key === 'h' || e.key === 'H')) {
    setDrawerOpen($('#drawer-panel').classList.contains('hidden'));
  }
  if (REPLAY_URL && (e.key === 'r' || e.key === 'R')) {
    S.t0 = Date.now();
    seenFx.clear();
  }
});

// ===== 狀態同步 =====
// 用來回時間估算伺服器時鐘，倒數才不會因為網路忽快忽慢而跳動
let clockRtt = Infinity;
let clockAt = 0;
function syncClock(serverNow, sentAt) {
  if (!serverNow) return;
  const t = Date.now();
  const rtt = t - sentAt;
  if (rtt < 0 || (rtt > clockRtt * 1.3 && t - clockAt < 60_000)) return;
  clockRtt = rtt;
  clockAt = t;
  S.offset = serverNow + rtt / 2 - t;
}

let fullSyncAt = 0;
function requestFullSync() {
  // 完整狀態還在路上時，中途收到的差異都接不起來；不要每則都再要一次
  if (S.cursor === null && Date.now() - fullSyncAt < 5000) return;
  fullSyncAt = Date.now();
  S.cursor = null;
  if (S.wsReady) sendWs({ type: 'sync' });
  else fetchRoomStateFallback();
}

function clearLiveStroke() {
  S.remoteLiveStroke = null;
}

// sentAt：這份狀態若是 HTTP 回應，帶入送出請求的時間以校正時鐘
function applyServerState(d, sentAt = 0) {
  if (!d) return;
  // HTTP 回應可能比較晚到：忽略比目前還舊的狀態
  if (d.serverNow < S.lastStateAt && S.lastStateAt - d.serverNow < 60_000) return;

  const sameRound = Boolean(d.round && S.round && d.round.uid === S.round.uid);
  const sameChat = Boolean(S.cursor && d.cursor.epoch === S.cursor.epoch);
  const haveActions = sameRound ? S.round.actions.length : 0;
  const haveChat = sameChat ? (S.chatLog.at(-1)?.logId || 0) : 0;
  // 差異接不起來（中間漏了一段）就要求完整狀態
  if ((d.round && d.actionsFrom > haveActions) || (d.chatFrom > 0 && !sameChat)) {
    requestFullSync();
    return;
  }

  S.lastStateAt = d.serverNow;
  if (sentAt) syncClock(d.serverNow, sentAt);
  else if (!clockAt) S.offset = d.serverNow - Date.now();

  if (d.round) {
    const incoming = d.round.actions;
    d.round.actions = d.actionsFrom > 0
      ? S.round.actions.concat(incoming.filter(a => a.id > haveActions))
      : incoming.length >= haveActions ? incoming : S.round.actions;
  }
  S.chatLog = d.chatFrom > 0
    ? S.chatLog.concat(d.chatLog.filter(e => e.logId > haveChat)).slice(-300)
    : d.chatLog;
  S.cursor = d.cursor;
  S.chatEpoch = d.cursor.epoch;

  const oldRk = S.lastRoundKey;
  S.you = d.you;
  S.isHost = d.isHost;
  S.isAdmin = Boolean(d.isAdmin);
  S.adminPasswordEnabled = Boolean(d.adminPasswordEnabled);
  S.aiHalted = Boolean(d.aiHalted);
  S.config = d.config || S.config;
  S.settings = d.settings || S.settings;
  S.providers = d.providers || { gemini: false, openai: false };
  S.selectedBots = d.selectedBots || [];
  if (d.themes) {
    S.themes = d.themes;
    S.personas = d.personas || {};
    S.replays = d.replays || [];
    S.myWords = d.myWords || [];
  }
  S.players = d.players || [];
  S.byId = Object.fromEntries(S.players.map(p => [p.id, p]));
  S.game = d.game;
  S.round = d.round;
  if (d.liveStroke !== undefined) S.remoteLiveStroke = d.liveStroke;
  S.auto = d.auto;
  S.autoPaused = d.autoPaused;
  S.waiting = Boolean(d.waitingForPlayers);

  const newRk = roundKey();
  if (newRk !== oldRk || S.round?.phase !== 'drawing') {
    S.drawing = null;
    S.activePointerId = null;
  }
  if (newRk !== oldRk) {
    S.lastRoundKey = newRk;
    S.pendingOps = [];
    if (d.liveStroke === undefined) clearLiveStroke();
  } else if (S.round?.actions?.length && S.pendingOps.length) {
    dropPendingOps(S.round.actions.map(a => a.clientOpId).filter(Boolean));
  }
  flushPendingOps();
  if (!S.drawing) updateUI(); // 手指正在畫時不搶著重繪介面，交給下面的定時更新
}

function applyActions(msg) {
  if (!S.round || msg.round !== S.round.uid) return; // 狀態封包稍後會帶來完整內容
  const have = S.round.actions.length;
  if (msg.actions[0].id > have + 1) {
    requestFullSync();
    return;
  }
  S.round.actions.push(...msg.actions.filter(a => a.id > have));
  if (S.cursor) S.cursor.actions = S.round.actions.length;
  if (S.pendingOps.length) dropPendingOps(msg.actions.map(a => a.clientOpId).filter(Boolean));
  clearLiveStroke();
}

function applyLiveStroke(msg) {
  if (!msg.patch) {
    S.remoteLiveStroke = msg.stroke;
    return;
  }
  const cur = S.remoteLiveStroke;
  if (cur?.points && cur.sid === msg.patch.sid && cur.points.length === msg.patch.at) {
    cur.points.push(...msg.patch.append);
  }
}

// ===== 連線狀態提示 =====
let lostSince = 0;
function markOnline() {
  if (lostSince) toast('已重新連線', 'ok');
  lostSince = 0;
  S.connected = true;
}
function markOffline() {
  if (S.connected) toast('連線中斷，正在自動重新連線…', 'warn');
  lostSince ||= Date.now();
  S.connected = false;
}

function forgetToken() {
  localStorage.removeItem('draw_token');
  sessionStorage.removeItem('draw_token');
  S.token = '';
}
function saveToken(token) {
  S.token = token;
  localStorage.setItem('draw_token', token);
  sessionStorage.setItem('draw_token', token);
}

// 被踢出或已離開：停止所有連線並回到加入畫面
function endSession(message) {
  dropWs();
  clearTimeout(reconnectTimer);
  stopHttpFallbackPolling();
  S.connected = false;
  lostSince = 0;
  forgetToken();
  showJoinModal(message || '');
}

// ===== HTTP 備援（WebSocket 被代理擋掉或正在重連時使用） =====
let httpPollTimer = null;
let httpInFlight = false;
let httpFails = 0;
function startHttpFallbackPolling() {
  if (httpPollTimer || REPLAY_URL || !S.token) return;
  S.httpFallback = true;
  httpFails = 0;
  fetchRoomStateFallback();
  httpPollTimer = setInterval(() => {
    if (!S.token || document.visibilityState === 'hidden') return;
    fetchRoomStateFallback();
  }, 800);
}
function stopHttpFallbackPolling() {
  clearInterval(httpPollTimer);
  httpPollTimer = null;
  S.httpFallback = false;
}

async function fetchRoomStateFallback() {
  // 上一次還沒回來就不再疊加請求，否則網路慢時會越塞越慢
  if (!S.token || httpInFlight) return;
  httpInFlight = true;
  try {
    const t0 = Date.now();
    const q = new URLSearchParams({ token: S.token });
    if (S.cursor) q.set('cursor', JSON.stringify(S.cursor));
    const res = await fetch(`/api/room-state?${q}`, { signal: AbortSignal.timeout(12_000) });
    const data = await res.json().catch(() => null);
    if (handleAuthFailure(res.status, data)) {
      stopHttpFallbackPolling();
      return;
    }
    if (!res.ok || !data) throw new Error('bad response');
    httpFails = 0;
    markOnline();
    applyServerState(data, t0);
  } catch {
    if (++httpFails >= 3 && !S.wsReady) markOffline();
  } finally {
    httpInFlight = false;
  }
}

// ===== WebSocket 連線、心跳與自動重連 =====
const RETRY_DELAYS = [500, 1000, 2000, 4000, 8000];
let reconnectTimer = null;
let retryCount = 0;
let lastRx = 0;

function sendPing() {
  if (S.ws?.readyState === WebSocket.OPEN) S.ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
}

setInterval(() => {
  if (!S.wsReady) return;
  // 背景分頁交給瀏覽器底層回覆伺服器的 WS ping，不在這裡判斷逾時
  if (document.visibilityState === 'hidden') {
    lastRx = Date.now();
    return;
  }
  if (Date.now() - lastRx > 25_000) {
    lostWs();
    return;
  }
  sendPing();
  flushPendingOps();
}, 8_000);

// 丟棄目前連線。網路已斷時瀏覽器的 close 事件可能晚幾十秒才來，所以不等它
function dropWs() {
  const ws = S.ws;
  S.ws = null;
  S.wsReady = false;
  if (ws && ws.readyState <= WebSocket.OPEN) {
    try { ws.close(1000, 'Drop'); } catch { /* ignore */ }
  }
}

function lostWs() {
  dropWs();
  if (!S.token || S.intentionalLeave) return;
  startHttpFallbackPolling();
  clearTimeout(reconnectTimer);
  const delay = RETRY_DELAYS[Math.min(retryCount++, RETRY_DELAYS.length - 1)];
  reconnectTimer = setTimeout(connectWs, delay + Math.random() * 400); // 加一點隨機，避免全房同時重連
}

function connectWs() {
  if (!S.token || S.intentionalLeave) return;
  clearTimeout(reconnectTimer);
  dropWs();
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  S.ws = ws;

  // 3 秒還沒接通就先用 HTTP 備援頂著，但不切斷正在建立的連線；真的 15 秒都沒動靜才重來
  const softTimer = setTimeout(() => { if (S.ws === ws) startHttpFallbackPolling(); }, 3_000);
  const hardTimer = setTimeout(() => { if (S.ws === ws && !S.wsReady) lostWs(); }, 15_000);
  const clearTimers = () => {
    clearTimeout(softTimer);
    clearTimeout(hardTimer);
  };

  ws.addEventListener('open', () => {
    if (S.ws !== ws) return;
    ws.send(JSON.stringify({ type: 'auth', v: 2, token: S.token, tab: TAB_ID, cursor: S.cursor }));
    sendPing();
  });

  ws.addEventListener('message', ev => {
    if (S.ws !== ws) return;
    lastRx = Date.now();
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    switch (msg.type) {
      case 'pong':
        syncClock(msg.serverNow, msg.t);
        break;
      case 'state':
        clearTimers();
        S.wsReady = true;
        retryCount = 0;
        markOnline();
        stopHttpFallbackPolling();
        applyServerState(msg.data);
        break;
      case 'actions':
        applyActions(msg);
        break;
      case 'live_stroke':
        applyLiveStroke(msg);
        break;
      case 'draw_rejected':
        dropPendingOps(msg.ids);
        break;
      case 'chat_ack':
        chatAcks.get(msg.cid)?.(msg.retry);
        break;
      case 'toast':
        toast(msg.message, msg.level || '');
        break;
      case 'error':
        clearTimers();
        if (msg.code === 'UNAUTHORIZED') {
          // 憑證過期（例如主機重啟或離線太久）：嘗試無縫重新加入，失敗才跳回加入視窗
          dropWs();
          trySilentRejoin('');
        } else {
          endSession(msg.message);
        }
        break;
    }
  });

  ws.addEventListener('close', () => {
    clearTimers();
    if (S.ws === ws) lostWs(); // 已被新連線取代的舊連線不處理
  });
}

let silentRejoinInFlight = false;
async function trySilentRejoin(fallbackErr = '') {
  if (silentRejoinInFlight) return;
  const savedName = (localStorage.getItem('draw_name') || '').trim();
  if (!savedName) return endSession(fallbackErr);
  silentRejoinInFlight = true;
  try {
    const res = await fetch('/api/join', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: savedName, color: selectedColor, clientId: CLIENT_ID, passcode: S.passcode }),
      signal: AbortSignal.timeout(12_000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status >= 500) throw new Error('server');
    if (!res.ok) return endSession(fallbackErr || data.error);
    enterRoom(data);
  } catch {
    // 伺服器暫時連不上（例如正在重啟）：保留身分稍後再試，不要把人踢回加入畫面
    markOffline();
    setTimeout(() => trySilentRejoin(fallbackErr), 3000);
  } finally {
    silentRejoinInFlight = false;
  }
}

function enterRoom(data) {
  saveToken(data.token);
  $('#join-modal').classList.add('hidden');
  // 換了伺服器或重新加入：舊的同步進度全部作廢
  S.cursor = null;
  S.lastStateAt = 0;
  clockAt = 0;
  clockRtt = Infinity;
  markOnline();
  applyServerState(data.state);
  retryCount = 0;
  connectWs();
}

// 切回分頁或網路恢復時立即檢查連線，不等下一次心跳
function checkConnectionNow() {
  if (REPLAY_URL || !S.token || S.intentionalLeave) return;
  if (S.wsReady && S.ws?.readyState === WebSocket.OPEN) {
    const ws = S.ws;
    const probeAt = Date.now();
    sendPing();
    setTimeout(() => {
      if (S.ws === ws && lastRx < probeAt && document.visibilityState === 'visible') lostWs();
    }, 6_000);
  } else if (!S.ws || S.ws.readyState !== WebSocket.CONNECTING) {
    retryCount = 0;
    fetchRoomStateFallback();
    connectWs();
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkConnectionNow();
});
window.addEventListener('online', checkConnectionNow);
window.addEventListener('pageshow', e => { if (e.persisted) checkConnectionNow(); });

// ===== 加入房間彈窗 =====
let selectedColor = localStorage.getItem('draw_color') || AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];

function renderJoinColors() {
  $('#join-colors').innerHTML = AVATAR_COLORS.map(c =>
    `<button type="button" data-jc="${c}" style="background:${c}" class="${c === selectedColor ? 'on' : ''}"></button>`
  ).join('');
}
$('#join-colors').addEventListener('click', e => {
  const b = e.target.closest('[data-jc]');
  if (!b) return;
  selectedColor = b.dataset.jc;
  renderJoinColors();
});

function showJoinModal(errMsg = '') {
  $('#join-name').value = localStorage.getItem('draw_name') || '';
  renderJoinColors();
  const errEl = $('#join-error');
  if (errMsg) {
    errEl.textContent = errMsg;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
  $('#join-modal').classList.remove('hidden');
  // iPhone 加入主畫面後沒有網址列，也不會從通訊軟體的內建瀏覽器滑出去
  if (/iPhone|iPod/.test(navigator.userAgent) && !navigator.standalone) {
    $('#install-tip').textContent = '小提醒：用 Safari 的「分享 → 加入主畫面」開啟，畫面更大，也比較不會誤觸返回。';
    $('#install-tip').classList.remove('hidden');
  }
  setTimeout(() => $('#join-name').focus(), 50);
}

$('#join-form').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('#join-name').value.trim();
  const passcode = $('#join-passcode').value.trim();
  const errEl = $('#join-error');
  errEl.classList.add('hidden');
  if (!name) return;

  $('#join-submit').disabled = true;
  try {
    const res = await fetch('/api/join', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, color: selectedColor, passcode, token: S.token || undefined, clientId: CLIENT_ID }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '加入失敗');

    localStorage.setItem('draw_name', name);
    localStorage.setItem('draw_color', selectedColor);
    S.passcode = passcode;
    sessionStorage.setItem('draw_passcode', passcode);
    enterRoom(data);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    $('#join-submit').disabled = false;
  }
});

// ===== 啟動：直播模式 vs 回放模式 =====
async function initLive() {
  let boot = null;
  while (!boot) {
    try {
      const res = await fetch('/api/bootstrap', { signal: AbortSignal.timeout(12_000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '');
      boot = data;
    } catch (e) {
      const closed = /房間目前沒有開/.test(e.message);
      toast(closed ? '房間目前沒有開，開房後會自動接上' : '暫時連不上伺服器，3 秒後重試…', 'warn');
      await new Promise(r => setTimeout(r, 3000));
    }
  }
  if (boot.passcodeRequired) {
    $('#passcode-field').classList.remove('hidden');
  }

  if (S.token) {
    // 已加入過：帶舊 token 接回原座位；主機重啟過則會換發新 token
    const res = await fetch('/api/join', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: S.token,
        clientId: CLIENT_ID,
        name: localStorage.getItem('draw_name') || '',
        color: selectedColor,
        passcode: S.passcode,
      }),
    }).catch(() => null);
    if (!res || res.status >= 500) {
      trySilentRejoin('');
      return;
    }
    if (res.ok) {
      enterRoom(await res.json());
      return;
    }
    forgetToken();
  }

  showJoinModal();
}

async function initReplay() {
  const r = await fetch(REPLAY_URL).then(x => {
    if (!x.ok) throw new Error('找不到這筆回放紀錄');
    return x.json();
  });
  S.players = r.players || [];
  S.byId = Object.fromEntries(S.players.map(p => [p.id, p]));
  S.config = {
    width: W,
    height: H,
    totalRounds: r.totalRounds || 1,
    maxGuesses: r.maxGuesses ?? 5,
    roundSeconds: r.roundSeconds || Math.round((r.endAt - r.startAt) / 1000) || 75,
  };
  S.round = r;
  S.t0 = Date.now();
  $('#panel-toggle').classList.add('hidden');
  $('#replay-controls').classList.remove('hidden');
  $('#replay-speed').textContent = `${replaySpeed}x`;
  $('#replay-reveal').textContent = replayReveal ? '隱藏答案' : '顯示答案';

  $('#replay-speed').addEventListener('click', () => {
    replaySpeed = replaySpeed === 1 ? 2 : replaySpeed === 2 ? 4 : 1;
    $('#replay-speed').textContent = `${replaySpeed}x`;
  });
  $('#replay-reveal').addEventListener('click', () => {
    replayReveal = !replayReveal;
    $('#replay-reveal').textContent = replayReveal ? '隱藏答案' : '顯示答案';
  });
  $('#replay-restart').addEventListener('click', () => {
    S.t0 = Date.now();
    seenFx.clear();
  });
}

function loop() {
  renderBoard();
  requestAnimationFrame(loop);
}

(REPLAY_URL ? initReplay() : initLive())
  .then(() => {
    loop();
    updateUI();
    setInterval(updateUI, 120);
  })
  .catch(err => {
    toast(err.message || '載入失敗', 'err');
  });
