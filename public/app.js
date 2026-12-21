// 群組專用你畫我猜 · 前端（WebSocket 即時同步、純繁體中文、桌機與手機響應式、回放模式）
const qs = new URLSearchParams(location.search);
const REPLAY_URL = qs.get('replay');
let replaySpeed = Number(qs.get('speed')) || 1;
let replayReveal = qs.has('reveal');

const W = 800;
const H = 600;
const SPEECH_MS = 6000;

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ICONS = {
  pen: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  fill: '<path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z"/><path d="m5 2 5 5"/><path d="M2 13h15"/><path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z"/>',
  eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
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

const S = {
  token: sessionStorage.getItem('draw_token') || '',
  you: null,
  isHost: false,
  ws: null,
  connected: false,
  offset: 0,
  t0: 0,

  players: [],
  byId: {},
  config: { width: W, height: H, roundSeconds: 75, totalRounds: 6, maxGuesses: 5 },
  settings: null,
  themes: [],
  bots: [],
  game: null,
  round: null,
  auto: null,
  autoPaused: false,
  replays: [],

  remoteLiveStroke: null,
  locals: [],
  drawing: null,
  lastLiveSent: 0,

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

function sendWs(payload) {
  if (S.ws && S.ws.readyState === WebSocket.OPEN) {
    S.ws.send(JSON.stringify(payload));
  }
}

// ===== 畫布繪圖 =====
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
  else strokePath(c, a, 1);
}

let drawnIds = [];
let paperKey = '';

function renderBoard() {
  const r = S.round;
  const t = r ? Math.min(now(), r.endedAt ?? r.endAt ?? Infinity) : 0;
  const done = [];
  let partial = null;

  if (r && r.actions) {
    for (const a of r.actions) {
      if (a.start > t) break;
      if (a.end > t) {
        partial = { a, p: (t - a.start) / Math.max(1, a.end - a.start) };
        break;
      }
      if (a.tool === 'undo') done.pop();
      else done.push(a);
    }
  }

  const ids = done.map(a => a.id);
  const key = roundKey();
  if (key !== paperKey || drawnIds.length > ids.length || drawnIds.some((id, i) => ids[i] !== id)) {
    clearPaper();
    drawnIds = [];
    paperKey = key;
  }
  for (const a of done.slice(drawnIds.length)) applyAction(pctx, a);
  drawnIds = ids;

  ctx.drawImage(paper, 0, 0);
  if (partial && (partial.a.tool === 'pen' || partial.a.tool === 'eraser')) {
    strokePath(ctx, partial.a, partial.p);
  }
  if (!REPLAY_URL && S.remoteLiveStroke && r?.phase === 'drawing' && !canDraw()) {
    strokePath(ctx, S.remoteLiveStroke, 1);
  }
  if (canDraw() && t < r.endAt) {
    for (const a of S.locals) strokePath(ctx, a, 1);
  }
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
  if (ph === 'lobby') return '<span class="dim">大廳準備中</span>';
  if (ph === 'ready') {
    return `<span class="dim">${!REPLAY_URL && r.drawer === S.you ? '請選擇題目' : '等待開局'}</span>`;
  }
  const show = ph === 'ended' || (REPLAY_URL && replayReveal) || (!REPLAY_URL && r.drawer === S.you);
  const chars = r.word ? [...r.word] : [];
  if (show && r.word) {
    return chars.map(ch => `<span class="ch on">${esc(ch)}</span>`).join('');
  }
  const len = chars.length || r.wordLength || 0;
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
    } else if (r && ph !== 'ready') {
      const limit = r.maxGuesses;
      if (limit > 0 && limit <= 6) {
        const slots = Array.from({ length: limit }, (_, i) => (i < misses ? icon('x') : '<i></i>'));
        status = `<span class="dots" title="剩餘 ${Math.max(0, limit - misses)} 次機會">${slots.join('')}</span>`;
      } else if (limit === 0) {
        status = `<span class="tag off">已猜 ${misses} 次</span>`;
      } else {
        status = `<span class="tag off">剩 ${Math.max(0, limit - misses)} 次</span>`;
      }
    } else if (!p.human) {
      const badge = p.externalAgent ? '外部 AI' : p.provider === 'gemini' ? 'Gemini AI' : 'OpenAI';
      status = `<span class="tag off">${badge}</span>`;
    }

    const crown = max > 0 && total[p.id] === max ? `<span class="crown">${icon('crown')}</span>` : '';
    const meTag = p.id === S.you ? '<span class="me-tag">我</span>' : '';
    const plus = r && delta[p.id] ? `<small>+${delta[p.id]}</small>` : '';
    const cls = [isDrawer && 'drawer', correct && 'correct', p.human && p.connected === false && 'offline'].filter(Boolean).join(' ');

    return `<div id="player-${p.id}" class="player ${cls}" style="--c:${p.color}">
      ${ava(p)}
      <div class="pinfo">
        <div class="pname">${esc(p.name)}${meTag}${crown}</div>
        <div class="pmodel">${esc(p.model || (p.isHost ? '房主' : '真人玩家'))}</div>
        <div class="pbottom">${status}<div class="pscore">${plus}${total[p.id] ?? 0}</div></div>
      </div>
      <div class="speech-bubble" hidden><span></span></div>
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
        if (event && bubble.firstElementChild.textContent !== event.text) {
          bubble.firstElementChild.textContent = event.text;
        }
      }
    }
    if (event) {
      mobileLines.push(`<div class="m-bubble" style="--c:${p.color}">${esc(p.name)}：${esc(event.text)}</div>`);
    }
  }
  const ms = $('#mobile-speech');
  if (window.innerWidth <= 900 && mobileLines.length) {
    ms.classList.remove('hidden');
    ms.innerHTML = mobileLines.slice(-2).join('');
  } else {
    ms.classList.add('hidden');
  }
}

function feedHtml(r, e) {
  const p = S.byId[e.player] || { name: e.player, color: '#5b5bf0' };
  const msg = (cls, tag, text) => `<div class="msg ${cls}" style="--c:${p.color}">
    <div class="mava" aria-hidden="true">${avatarText(p)}</div>
    <div class="mbody"><div class="mname">${esc(p.name)}${tag}</div><div class="mtext">${esc(text)}</div></div>
  </div>`;
  switch (e.type) {
    case 'start': return `<div class="sys">第 ${r.no} 輪開始 · <b>${esc(p.name)}</b> 作畫</div>`;
    case 'say': return msg('', '', e.text);
    case 'guess': return msg('guess', `<span class="mini miss">${icon('x')}猜錯</span>`, e.text);
    case 'correct': return `<div class="sys ok">${icon('check')} ${esc(p.name)} 猜對了！+${e.points} 分</div>`;
    case 'end': {
      const reason = { all: '全員猜對', time: '時間到', host: '房主結束' }[e.reason] || '本輪結束';
      return `<div class="sys">${reason} · 答案是 <b>${esc(r.word)}</b></div>`;
    }
    default: return '';
  }
}

function buildLobbyOverlayHtml() {
  const st = S.settings;
  if (!st) return '<div class="card"><h2>載入房間中…</h2></div>';

  const onlineHumans = S.players.filter(p => p.human && p.connected !== false).length;
  const externalAgents = S.players.filter(p => p.externalAgent);
  const activeBots = S.bots.filter(b => b.enabled && b.configured).length + externalAgents.length;
  const totalReady = onlineHumans + activeBots;

  const themeOptions = S.themes.map(t =>
    `<option value="${esc(t.id)}" ${st.themeId === t.id ? 'selected' : ''}>${esc(t.name)}（${t.count} 題）</option>`
  ).join('') + `<option value="custom" ${st.themeId === 'custom' ? 'selected' : ''}>群組自訂題庫（已填 ${st.customWordsCount} 題）</option>`;

  const currentThemeObj = S.themes.find(t => t.id === st.themeId);
  const themeDesc = st.themeId === 'custom'
    ? '每行輸入一題，可選用冒號加同義詞，例如：珍珠奶茶:珍奶,波霸奶茶'
    : (currentThemeObj?.description || '');

  const botCards = S.bots.map(b => {
    const disabled = !S.isHost || !b.configured;
    const providerTag = b.provider === 'gemini' ? 'Gemini' : 'OpenAI';
    return `<label class="bot-item ${b.enabled && b.configured ? 'on' : ''} ${!b.configured ? 'disabled' : ''}" style="--c:${b.color}">
      <input type="checkbox" data-bot-id="${esc(b.id)}" ${b.enabled && b.configured ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
      <div class="bot-meta">
        <b>${esc(b.name)} <span class="pill">${providerTag}</span>${!b.configured ? '<span class="pill warn">未設定 Key</span>' : ''}</b>
        <small>${esc(b.model)} · ${esc(b.nickname || '')}</small>
      </div>
    </label>`;
  }).join('');

  if (!S.isHost) {
    const chosenName = st.themeId === 'custom' ? st.customThemeName : (currentThemeObj?.name || st.themeId);
    const botNames = [
      ...externalAgents.map(a => a.name),
      ...S.bots.filter(b => b.enabled && b.configured).map(b => b.name),
    ].join('、') || '無（純真人）';
    return `<div class="card lobby-card">
      <div class="lobby-head">
        <h2>大廳等待開局</h2>
        <span class="chip">目前參賽 ${totalReady} 人</span>
      </div>
      <div class="muted">等待房主設定題庫並按下「開始遊戲」…</div>
      <div class="lobby-grid">
        <div class="lobby-block"><label class="lbl">題庫主題</label><div><b>${esc(chosenName)}</b></div></div>
        <div class="lobby-block"><label class="lbl">AI 參賽選手</label><div><b>${esc(botNames)}</b></div></div>
        <div class="lobby-block"><label class="lbl">每輪作畫時間</label><div><b>${st.roundSeconds} 秒</b></div></div>
        <div class="lobby-block"><label class="lbl">猜題次數限制</label><div><b>${st.maxGuesses === 0 ? '不限次數' : `每輪 ${st.maxGuesses} 次`}</b></div></div>
      </div>
    </div>`;
  }

  return `<div class="card lobby-card">
    <div class="lobby-head">
      <h2>房主開局設定</h2>
      <span class="chip">真人 ${onlineHumans} ＋ AI ${activeBots} ＝ ${totalReady} 人</span>
    </div>

    <div class="lobby-block">
      <label class="lbl">選擇題庫主題（參考 Gartic.io 分類，純繁體中文）</label>
      <select id="lobby-theme">${themeOptions}</select>
      <div class="muted">${esc(themeDesc)}</div>
    </div>

    <div id="custom-words-box" class="lobby-block ${st.themeId === 'custom' ? '' : 'hidden'}">
      <label class="lbl">自訂題庫內容（每行一題，至少 3 題，填完點擊套用）</label>
      <textarea id="lobby-custom-words" rows="4" placeholder="範例：&#10;珍珠奶茶:珍奶,波霸奶茶&#10;群組老大&#10;半夜吃鹽酥雞">${esc(S.customWordsDraft)}</textarea>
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
        <label class="lbl">每人每輪猜題次數</label>
        <select id="lobby-guesses">
          <option value="3" ${st.maxGuesses === 3 ? 'selected' : ''}>3 次（刺激模式）</option>
          <option value="5" ${st.maxGuesses === 5 ? 'selected' : ''}>5 次（預設）</option>
          <option value="0" ${st.maxGuesses === 0 ? 'selected' : ''}>不限次數（Gartic 風格）</option>
        </select>
      </div>
    </div>

    <div class="lobby-block">
      <label class="lbl">勾選本場 AI 選手（於 bots.json 自訂人設與模型）</label>
      <div class="bot-list">${botCards}</div>
    </div>

    <div class="lobby-actions">
      <span class="muted">${totalReady < 2 ? '至少需要 2 位參賽者才能開局' : '所有設定已即時同步給全房'}</span>
      <button type="button" id="btn-start-match" class="btn primary" ${totalReady < 2 ? 'disabled' : ''}>開始遊戲</button>
    </div>
  </div>`;
}

function overlayHtml(r, ph, total, delta) {
  if (ph === 'lobby') return buildLobbyOverlayHtml();

  if (ph === 'ready') {
    const d = S.byId[r.drawer] || { name: r.drawer, color: '#5b5bf0' };
    const startSec = autoLeft('start');
    const chooseSec = autoLeft('auto-choose');

    if (!REPLAY_URL && r.drawer === S.you) {
      const cd = chooseSec ? `<div class="countdown"><b>${chooseSec}</b>秒後自動幫你選題</div>` : '';
      const btns = (r.candidates || []).map(w => `<button type="button" data-word="${esc(w)}">${esc(w)}</button>`).join('');
      return `<div class="card">
        ${ava(d)}
        <div class="sub">第 ${r.no} / ${r.totalRounds} 輪 · 主題「${esc(r.theme)}」</div>
        <h2>輪到你作畫！請三選一</h2>
        <div class="choices">${btns}</div>
        ${cd}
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
      if (S.isHost) {
        finalHtml += '<div style="display:flex;gap:8px;margin-top:6px"><button type="button" class="btn primary" data-host="return_lobby">回到大廳開新局</button></div>';
      }
    }

    const nextSec = autoLeft('next');
    const nextHtml = nextSec ? `<div class="countdown"><b>${nextSec}</b>秒後進入下一輪</div>` : '';
    return `<div class="card">
      <div class="sub">本輪答案</div>
      <h1>${esc(r.word)}</h1>
      <div class="gains">${gains}</div>
      ${finalHtml}
      ${nextHtml}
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
    } else if (e.type === 'start') {
      pop('開始作畫！', 'info');
    } else if (e.type === 'end') {
      const txt = { all: '全員猜對！', time: '時間到！', host: '本輪結束' }[e.reason] || '本輪結束';
      pop(txt, 'info');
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
  const guessing = S.chatMode === 'guess';
  const guessable = canGuess();
  for (const btn of document.querySelectorAll('#mode button')) {
    const on = btn.dataset.mode === S.chatMode;
    btn.classList.toggle('on', on);
  }
  const input = $('#chat-input');
  const submit = $('#input-row button');
  submit.disabled = guessing ? !guessable : !S.round;

  if (!S.round) {
    input.placeholder = '遊戲開始後即可在這裡猜題與聊天';
  } else if (!guessing) {
    input.placeholder = '跟大家聊兩句…（不會消耗猜題次數）';
  } else if (guessable) {
    const g = S.round.guesses?.[S.you];
    const limit = S.round.maxGuesses;
    input.placeholder = limit === 0
      ? '輸入繁體中文答案…'
      : `輸入繁體中文答案（剩 ${Math.max(0, limit - (g?.count || 0))} 次）`;
  } else if (S.round.drawer === S.you) {
    input.placeholder = '你是畫手，請切換到「聊天」發言';
  } else {
    input.placeholder = '目前無法猜題（可切換「聊天」發言）';
  }
}

function updateDrawerPanel() {
  if (REPLAY_URL) return;
  $('#host-controls').classList.toggle('hidden', !S.isHost);
  if (S.isHost) {
    const ph = S.round?.phase;
    $('#drawer-panel [data-host="force_start"]').disabled = ph !== 'ready';
    $('#drawer-panel [data-host="end_round"]').disabled = ph !== 'drawing';
    $('#btn-auto').textContent = S.autoPaused ? '恢復自動' : '暫停自動';

    const otherHumans = S.players.filter(p => p.human && p.connected !== false && p.id !== S.you);
    const selHtml = otherHumans.length
      ? otherHumans.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')
      : '<option value="">無其他在線真人</option>';
    setEl('#transfer-select', selHtml, true);
    $('#btn-transfer').disabled = otherHumans.length === 0;
  }

  const me = S.byId[S.you];
  if (me) {
    setEl('#me-label', `${me.name}${S.isHost ? '（房主）' : ''}`);
  }

  // 回放清單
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
          const dName = S.byId[x.drawer]?.name || x.drawer;
          return `<a href="/?replay=${encodeURIComponent(x.url)}" target="_blank">
            <span>第 ${x.no} 輪 · ${esc(dName)} 畫「${esc(x.word)}」</span>${icon('play')}
          </a>`;
        }).join('')
      ).join('')
    : '<div class="muted">目前還沒有已完成的回合紀錄</div>';
  setEl('#replay-list', repHtml, true);
}

let feedSig = '';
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

  setEl('#word', wordHtml(r, ph), true);
  setEl('#players', playersHtml(r, ph, evs, total, delta), true);
  updateSpeech(evs, t);

  // Overlay：大廳介面包含輸入框，只有設定或房主狀態改變時才重繪以免打斷輸入
  const overlayEl = $('#overlay');
  overlayEl.className = ph === 'drawing' ? '' : `show ${ph}`;
  if (ph === 'lobby') {
    const sig = JSON.stringify({
      isHost: S.isHost,
      settings: S.settings,
      bots: S.bots.map(b => [b.id, b.enabled, b.configured]),
      humans: S.players.filter(p => p.human).map(p => [p.id, p.connected]),
      agents: S.players.filter(p => p.externalAgent).map(p => p.id),
    });
    if (sig !== S.lobbyRenderSig) {
      S.lobbyRenderSig = sig;
      overlayEl.innerHTML = buildLobbyOverlayHtml();
    }
  } else {
    S.lobbyRenderSig = '';
    setEl('#overlay', overlayHtml(r, ph, total, delta), true);
  }

  const fSig = `${roundKey()}|${evs.length}|${ph}`;
  if (fSig !== feedSig) {
    feedSig = fSig;
    $('#feed').innerHTML = r ? evs.map(e => feedHtml(r, e)).join('') : '<div class="sys">歡迎來到群組你畫我猜！</div>';
    $('#feed').scrollTop = 1e9;
  }

  effects(evs, t);

  const drawable = canDraw();
  $('#toolbar').classList.toggle('off', !drawable);
  board.classList.toggle('drawable', drawable);

  updateChatInput();
  updateDrawerPanel();
}

// ===== 觸控與滑鼠畫畫 =====
function pointerPos(e) {
  const rect = board.getBoundingClientRect();
  return [
    Math.round(((e.clientX - rect.left) * W) / rect.width),
    Math.round(((e.clientY - rect.top) * H) / rect.height),
  ];
}

board.addEventListener('pointerdown', e => {
  if (!canDraw()) return;
  e.preventDefault();
  const p = pointerPos(e);
  if (S.tool === 'fill') {
    sendWs({ type: 'draw', actions: [{ tool: 'fill', color: S.color, at: p }] });
    return;
  }
  board.setPointerCapture(e.pointerId);
  const eraser = S.tool === 'eraser';
  S.drawing = {
    tool: S.tool,
    color: eraser ? '#ffffff' : S.color,
    size: eraser ? Math.min(44, S.size * 2) : S.size,
    points: [p],
    t0: performance.now(),
  };
  S.locals.push(S.drawing);
});

board.addEventListener('pointermove', e => {
  const a = S.drawing;
  if (!a) return;
  e.preventDefault();
  const p = pointerPos(e);
  const last = a.points.at(-1);
  if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 3) {
    a.points.push(p);
    const nowMs = performance.now();
    if (nowMs - S.lastLiveSent > 70) {
      S.lastLiveSent = nowMs;
      sendWs({ type: 'live_stroke', stroke: { tool: a.tool, color: a.color, size: a.size, points: a.points } });
    }
  }
});

function finishStroke() {
  const a = S.drawing;
  if (!a) return;
  S.drawing = null;
  sendWs({
    type: 'draw',
    actions: [{
      tool: a.tool,
      color: a.color,
      size: a.size,
      points: a.points,
      duration: Math.round(performance.now() - a.t0),
    }],
  });
  S.locals = S.locals.filter(x => x !== a);
}
board.addEventListener('pointerup', finishStroke);
board.addEventListener('pointercancel', finishStroke);

// 工具列初始化
$('#palette').innerHTML = PALETTE_COLORS.map(c => `<button type="button" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('');
function syncToolbar() {
  document.querySelectorAll('[data-color]').forEach(b => b.classList.toggle('on', b.dataset.color === S.color));
  document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === S.tool));
  document.querySelectorAll('[data-size]').forEach(b => b.classList.toggle('on', +b.dataset.size === S.size));
}
$('#toolbar').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.color) { S.color = b.dataset.color; if (S.tool === 'eraser') S.tool = 'pen'; }
  if (b.dataset.tool) S.tool = b.dataset.tool;
  if (b.dataset.size) S.size = +b.dataset.size;
  if (b.dataset.act) sendWs({ type: 'draw', actions: [{ tool: b.dataset.act }] });
  syncToolbar();
});
syncToolbar();

// ===== Overlay 互動（大廳設定 / 選詞 / 回大廳） =====
$('#overlay').addEventListener('click', e => {
  const wordBtn = e.target.closest('[data-word]');
  if (wordBtn) {
    sendWs({ type: 'choose_word', word: wordBtn.dataset.word });
    return;
  }
  if (e.target.closest('#btn-start-match')) {
    sendWs({ type: 'start_match' });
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
  } else if (t.dataset.botId) {
    const checked = [...document.querySelectorAll('#overlay [data-bot-id]:checked')].map(el => el.dataset.botId);
    sendWs({ type: 'update_settings', settings: { enabledBotIds: checked } });
  }
});

// ===== 聊天與猜詞表單 =====
$('#mode').addEventListener('click', e => {
  const b = e.target.closest('[data-mode]');
  if (!b) return;
  S.chatMode = b.dataset.mode;
  updateChatInput();
  $('#chat-input').focus();
});

$('#chat-form').addEventListener('submit', e => {
  e.preventDefault();
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text || !S.round) return;
  const guessing = S.chatMode === 'guess';
  if (guessing && !canGuess()) return;
  input.value = '';
  sendWs({ type: guessing ? 'guess' : 'say', text });
});

// ===== 抽屜與手機分頁 =====
function setDrawerOpen(open) {
  $('#drawer-panel').classList.toggle('hidden', !open);
  $('#drawer-backdrop').classList.toggle('hidden', !open);
}
$('#panel-toggle').addEventListener('click', () => setDrawerOpen($('#drawer-panel').classList.contains('hidden')));
$('#panel-close').addEventListener('click', () => setDrawerOpen(false));
$('#drawer-backdrop').addEventListener('click', () => setDrawerOpen(false));

$('#drawer-panel').addEventListener('click', e => {
  const hb = e.target.closest('[data-host]');
  if (hb) {
    const cmd = hb.dataset.host;
    if (cmd === 'return_lobby' && !confirm('確定結束目前比賽並回到大廳嗎？')) return;
    if (cmd === 'toggle_auto') sendWs({ type: 'toggle_auto', paused: !S.autoPaused });
    else sendWs({ type: cmd });
    return;
  }
  if (e.target.closest('#btn-transfer')) {
    const targetId = $('#transfer-select').value;
    if (targetId) sendWs({ type: 'transfer_host', targetId });
    return;
  }
  if (e.target.closest('#btn-leave')) {
    if (!confirm('確定要離開房間嗎？')) return;
    sendWs({ type: 'leave' });
    sessionStorage.removeItem('draw_token');
    location.reload();
  }
});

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
  if (!REPLAY_URL && (e.key === 'h' || e.key === 'H')) {
    setDrawerOpen($('#drawer-panel').classList.contains('hidden'));
  }
  if (REPLAY_URL && (e.key === 'r' || e.key === 'R')) {
    S.t0 = Date.now();
    seenFx.clear();
  }
});

// ===== WebSocket 連線與自動重連 =====
let reconnectTimer = null;
function connectWs() {
  if (!S.token) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(S.token)}`);
  S.ws = ws;

  ws.addEventListener('open', () => {
    S.connected = true;
    clearTimeout(reconnectTimer);
  });

  ws.addEventListener('message', ev => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    if (msg.type === 'state') {
      const d = msg.data;
      const oldRk = S.lastRoundKey;
      S.offset = d.serverNow - Date.now();
      S.you = d.you;
      S.isHost = d.isHost;
      S.config = d.config;
      S.settings = d.settings;
      S.themes = d.themes || [];
      S.bots = d.bots || [];
      S.players = d.players || [];
      S.byId = Object.fromEntries(S.players.map(p => [p.id, p]));
      S.game = d.game;
      S.round = d.round;
      S.remoteLiveStroke = d.liveStroke || null;
      S.auto = d.auto;
      S.autoPaused = d.autoPaused;
      S.replays = d.replays || [];

      const newRk = roundKey();
      if (newRk !== oldRk) {
        S.lastRoundKey = newRk;
        S.locals = [];
        S.drawing = null;
        S.remoteLiveStroke = null;
        // 新回合自動切換到最順手的輸入模式
        if (S.round) {
          S.chatMode = S.round.drawer === S.you ? 'say' : 'guess';
        }
      }
      updateUI();
    } else if (msg.type === 'actions') {
      if (S.round && Array.isArray(msg.actions)) {
        const existingIds = new Set(S.round.actions.map(a => a.id));
        for (const a of msg.actions) {
          if (!existingIds.has(a.id)) S.round.actions.push(a);
        }
        S.remoteLiveStroke = null;
      }
    } else if (msg.type === 'live_stroke') {
      S.remoteLiveStroke = msg.stroke;
    } else if (msg.type === 'toast') {
      toast(msg.message, msg.level || '');
    } else if (msg.type === 'error' && msg.code === 'UNAUTHORIZED') {
      sessionStorage.removeItem('draw_token');
      S.token = '';
      showJoinModal();
    }
  });

  ws.addEventListener('close', ev => {
    S.connected = false;
    if (ev.code === 4001 || ev.code === 1000) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectWs, 1800);
  });
}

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
      body: JSON.stringify({ name, color: selectedColor, passcode, token: S.token || undefined }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '加入失敗');

    S.token = data.token;
    sessionStorage.setItem('draw_token', data.token);
    localStorage.setItem('draw_name', name);
    localStorage.setItem('draw_color', selectedColor);
    $('#join-modal').classList.add('hidden');
    connectWs();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    $('#join-submit').disabled = false;
  }
});

// ===== 啟動：直播模式 vs 回放模式 =====
async function initLive() {
  const boot = await fetch('/api/bootstrap').then(r => r.json());
  if (boot.passcodeRequired) {
    $('#passcode-field').classList.remove('hidden');
  }

  // 若本分頁已有 token，直接嘗試靜默重連
  if (S.token) {
    const res = await fetch('/api/join', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: S.token,
        name: localStorage.getItem('draw_name') || '',
        color: selectedColor,
      }),
    });
    if (res.ok) {
      connectWs();
      return;
    }
    sessionStorage.removeItem('draw_token');
    S.token = '';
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
