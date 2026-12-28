// 多人你畫我猜遊戲引擎（純繁體中文、大廳管理、計分、打碼、回放日誌）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { CANVAS_W, CANVAS_H } from './canvas-render.js';
import { WordPool } from './word-pool.js';

const DRAW_SPEED = 400; // AI 畫筆與橡皮擦：每秒畫布像素數
const GUESSER_POINTS = [5, 4, 3, 2, 1];
const DRAWER_POINTS = 1;
const HOST_GRACE_MS = 10_000; // 房主短暫斷線時先保留身分，避免一閃斷就換人
const DRAWER_AWAY_MS = 15_000; // 畫手離線超過這個時間就結束本輪，不讓全場乾等
const SEAT_TAKEOVER_MS = 10_000; // 離線超過這個時間，同名者才能接手座位
const MIX_THEME_ID = 'mix'; // 把所有題庫合在一起的虛擬主題
const MEME_THEME_ID = 'memes'; // 玩家投稿的梗併進這個題庫
const MAX_REROLLS = 2; // 三題都沒聽過時，每輪最多換幾次
const SUBMITTED_WEIGHT = 4; // 大家投稿的梗比內建的更可能有共鳴，抽中的機會調高
const AI_ONLY_WEIGHT = 2; // AI 作畫時，優先出那些真人抽不到的題目
const GROUP_REST_ROUNDS = 2; // 出過某個梗之後，隔這麼多輪才再出同一個梗
const NOTE_MAX = 200; // 自訂題庫的「說明」與「畫法」各自最多幾個字
const NOTE_READ_SECONDS = 10; // 候選題目附有說明時，多給畫手這麼久看
// AI 猜題節奏。share：本輪時間過了這個比例才開始看圖猜；humans：或是這個比例的真人已經猜中；maxGuesses：每輪最多猜幾次
export const AI_PACE = {
  easy: { share: 0.65, humans: 1, maxGuesses: 2 },
  normal: { share: 0.4, humans: 0.5, maxGuesses: 3 },
  hard: { share: 0, humans: 0, maxGuesses: 4 },
};
const HURRY_MS = 20_000; // 真人都猜中後，最多再留這麼久給 AI
const MAX_ACTIONS = 1500; // 每輪筆畫上限；復原與清空另外多留一些，到頂了也按得動
const CHAT_WINDOW_MS = 3000;
const CHAT_WINDOW_MAX = 6; // 3 秒內最多幾句
const CLIENT_EVENT_TYPES = new Set(['start', 'correct', 'end']); // 聊天內容走 chatLog，不重複傳

const AVATAR_COLORS = [
  '#e84393', '#5b5bf0', '#0ea5e9', '#10b981', '#f59e0b',
  '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316',
];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isHex = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const secs = ms => Math.round(ms / 100) / 10;
// 洗牌；weight 越大的越容易排在前面
const shuffle = (arr, weight = () => 1) => arr.map(v => [Math.random() ** (1 / weight(v)), v]).sort((a, b) => b[0] - a[0]).map(v => v[1]);

// 純繁體中文正規化：去除空白、標點符號與常見繁體量詞前綴（不做簡繁轉換）
const bareText = s => String(s ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
export function normalizeAnswer(s) {
  return bareText(s)
    .replace(/^(一隻|一頭|一條|一匹|一個|一顆|一杯|一碗|一盤|一張|一把|一輛|一台|一座|是)/, '');
}

// 大家猜題常帶語氣：「是不是蛋糕」「蛋糕嗎」「我猜蛋糕啦」。只拿掉輸入的頭尾語氣詞再比一次，
// 答案本身不動，所以「酒吧」「哈哈鏡」這類題目不受影響
const GUESS_LEADS = ['我覺得', '我猜', '感覺', '看起來', '好像', '應該', '可能', '難道', '該不會', '會不會', '不會', '一定', '絕對', '肯定', '答案', '這個', '那個', '這', '那', '就', '像', '正在', '在', '是不是', '是', '喔', '啊', '欸', 'ㄟ', '哈'];
const GUESS_TAILS = ['是不是', '對不對', '對吧', '對嗎', '是嗎', '嗎', '吧', '啊', '呀', '呢', '喔', '哦', '噢', '啦', '耶', '欸', '齁', '嘛', 'ㄅ', 'ㄇ', 'ㄚ', 'w', '哈', '笑死', 'xd'];
export function guessForms(text) {
  // 一次只拿掉一個語氣詞，每一步都留著比對。答案本身也可能以這些字開頭或結尾
  // （「這裡是派大星」「歐啦歐啦」），一口氣拿光反而會把答案削掉
  const forms = new Set([bareText(text)]);
  for (const f of forms) { // Set 走訪時會包含途中新增的項目
    if (forms.size > 120) break; // 整串「哈哈哈…」之類的不必拆到底
    for (const w of GUESS_LEADS) if (f.length > w.length && f.startsWith(w)) forms.add(f.slice(w.length));
    for (const w of GUESS_TAILS) if (f.length > w.length && f.endsWith(w)) forms.add(f.slice(0, -w.length));
  }
  return [...new Set([...forms].flatMap(f => [f, normalizeAnswer(f)]).filter(Boolean))];
}

// Gartic 風格「很接近了！」判斷（僅私密提示答題者本人，不洩露答案）
export function isCloseGuess(inputNorm, candidates) {
  if (!inputNorm) return false;
  const inChars = [...inputNorm];
  for (const raw of candidates) {
    const target = normalizeAnswer(raw);
    if (!target || target === inputNorm) continue;
    const tChars = [...target];
    if (tChars.length < 2) continue;
    if (inputNorm.includes(target)) return true; // 話裡已經有答案，只是夾在別的字中間
    if (inChars.length < 2) continue;
    if (tChars.length >= 3 && target.includes(inputNorm)) return true;
    if (Math.abs(inChars.length - tChars.length) <= 1) {
      let i = 0, j = 0, diffs = 0;
      while (i < inChars.length && j < tChars.length) {
        if (inChars[i] === tChars[j]) { i++; j++; }
        else {
          diffs++;
          if (diffs > 1) break;
          if (inChars.length > tChars.length) i++;
          else if (tChars.length > inChars.length) j++;
          else { i++; j++; }
        }
      }
      diffs += (inChars.length - i) + (tChars.length - j);
      if (diffs === 1) return true;
    }
  }
  return false;
}

const hideAnswer = r => ({ ...r, word: null, alias: [], near: [], candidates: [], notes: {}, about: '', draw: '' });

function fail(msg, status = 400) {
  const err = new Error(msg);
  err.status = status;
  throw err;
}

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
}

// 給 AI 畫手的題目說明。大家是靠聯想在猜，所以要它畫有代表性的東西，而不是一張普通人像
// 給猜手看的字數；英文題中間的空白不算（「Yuri is master」算 12 個字）
export const answerLength = word => [...String(word ?? '').replace(/\s/g, '')].length;

// 網路梗與自訂題庫的答案不一定是普通中文詞，要先提醒 AI 猜手（題庫名稱本來就公開，這段不會洩題）
export function guessBrief(round) {
  if (!round.memeWords && round.themeId !== 'custom') return '';
  return (round.memeWords
    ? '這個題庫是網路梗：答案可能是動漫或遊戲的角色與台詞、鄉民用語，'
    : '這是玩家自己出的題庫：答案可能是一般詞彙，也可能是人名、網路梗或朋友間的玩笑，')
    + '也可能是數字、英文或注音，請照原本的寫法作答。先想這個畫面會讓人聯想到什麼梗，不要只回答畫面上的物品。';
}

export function wordBrief(round) {
  if (!round.about && !round.draw && !round.memeWords && round.themeId !== 'custom') return ''; // 一般題目不需要
  const parts = [];
  if (round.about) parts.push(`這題的由來：${round.about}`);
  if (round.draw) parts.push(`建議畫法：${round.draw}`);
  parts.push(round.about || round.draw
    ? '請畫出上面最有代表性的物品、動作或場景，讓知道的人一看就聯想到。說明只有你看得到，不可以在聊天裡講出來。'
    : '如果題目是人名、網路梗或流行語，請先想大家提到它會聯想到什麼物品、動作或場景，畫那些，不要只畫一個普通人；真的沒聽過，就照字面或諧音拆成看得懂的圖。');
  parts.push('畫到真人時只畫中性的特徵與象徵物，不要醜化。');
  return parts.join('');
}

export function parseCustomWordsText(rawText) {
  const list = [];
  const seen = new Set();
  for (const line of String(rawText ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // 支援格式：「題目」「題目:別名1,別名2」，後面可再加「| 梗的說明 | 畫法建議 | 出自哪個梗」
    const [head, about = '', draw = '', group = ''] = trimmed.split(/[|｜]/).map(s => s.trim());
    const match = head.match(/^([^:：]+)(?:[:：](.+))?$/);
    if (!match) continue;
    const word = match[1].trim().slice(0, 24);
    if (!word || seen.has(word)) continue;
    seen.add(word);
    const alias = match[2]
      ? match[2].split(/[,，、/]/).map(s => s.trim().slice(0, 24)).filter(Boolean)
      : [];
    list.push({ word, alias, about: about.slice(0, NOTE_MAX), draw: draw.slice(0, NOTE_MAX), group: group.slice(0, 24) });
  }
  return list;
}

export class GameEngine extends EventEmitter {
  constructor({ rootDir, providerStatus, adminPasscode = '' }) {
    super();
    this.rootDir = rootDir;
    this.wordsDir = path.join(rootDir, 'words');
    this.logDir = path.join(rootDir, 'logs');
    this.personasFile = path.join(rootDir, 'personas.json');
    this.providerStatus = providerStatus; // { gemini: bool, openai: bool }
    this.adminPasscode = String(adminPasscode || '').trim();
    fs.mkdirSync(this.logDir, { recursive: true });

    this.themes = this.loadThemes();
    this.personas = this.loadPersonas();

    const defaultTheme = process.env.DEFAULT_THEME || 'general';
    this.settings = {
      themeId: this.themes.has(defaultTheme) ? defaultTheme : [...this.themes.keys()][0],
      customThemeName: '群組自訂題庫',
      customWords: [],
      roundSeconds: clamp(Number(process.env.ROUND_SECONDS) || 75, 30, 180),
      totalRounds: 0, // 0 代表自動依參賽人數 × 2
      maxGuesses: 0, // 不限次數（聊天與猜題合一；AI Bot 內部仍有單輪上限防浪費額度）
      aiLevel: Object.hasOwn(AI_PACE, process.env.AI_LEVEL) ? process.env.AI_LEVEL : 'normal',
      breakSeconds: clamp(Number(process.env.BREAK_SECONDS) || 8, 3, 20),
      readySeconds: clamp(Number(process.env.READY_SECONDS) || 4, 2, 10),
      chooseSeconds: clamp(Number(process.env.CHOOSE_SECONDS) || 15, 8, 30),
    };

    // 玩家管理
    this.humans = new Map(); // id -> { id, name, color, token, clientId, connected, hasConnectedWs, offlineSince, lastSeen, isHost, isAdmin, human: true }
    this.tokenToHumanId = new Map();
    this.clientIdToHumanId = new Map();
    this.externalAgents = new Map(); // id -> 外部 Agent（例如 Muse）
    this.tokenToAgentId = new Map();
    this.selectedBots = []; // 房主於大廳從 API 清單動態挑選加入的 AI 模型選手

    // 遊戲狀態
    this.game = null; // 進行中或已結束的比賽
    this.round = null;
    this.auto = null; // { action: 'next' | 'start' | 'auto-choose', at }
    this.autoPaused = false;
    this.aiHalted = false; // 管理員緊急煞車：true 時完全停止所有 API AI 呼叫
    this.liveStroke = null; // 當輪真人正在畫但尚未放開的即時筆畫預覽
    this.chatLog = []; // 整場持續保留的聊天與系統紀錄（換輪不清空）
    this.chatSeq = 1;
    // 增量同步用的版本標記：重啟伺服器或清空聊天時會換新，前端就知道要整份重抓
    this.chatEpoch = crypto.randomBytes(4).toString('hex');
    this.staticVer = crypto.randomBytes(4).toString('hex');
    this.opIds = new Set(); // 本輪已收過的 clientOpId（斷線補送時去重）
    this.kickedTokens = new Set();
    this.chatTimes = new Map(); // playerId -> { text, at: [] }（防連點與洗版）
    this._saveRoundTimer = null;
    this._saveSeq = 0;
    this._noHumanTimer = null; // 全員離線寬限計時器（35 秒後才自動暫停）
    this.pausedByNoHumans = false;
    this.pausedByHalt = false;
    this.waitingForPlayers = false; // 比賽中人數不足 2 人，等人加入後自動繼續
    this.historyGames = this.scanRecentReplays();
    this.recentWords = this.scanRecentWords(); // 最近幾場出過的題目（越後面越新），抽題時盡量避開
    this.pool = new WordPool(path.join(this.logDir, 'word-pool.json')); // 大家投稿的梗，以及誰懂誰不懂
  }

  loadThemes() {
    const map = new Map();
    if (!fs.existsSync(this.wordsDir)) return map;
    for (const file of fs.readdirSync(this.wordsDir).filter(f => f.endsWith('.json')).sort()) {
      const id = file.slice(0, -5);
      try {
        const data = JSON.parse(fs.readFileSync(path.join(this.wordsDir, file), 'utf8'));
        if (data?.name && Array.isArray(data.words) && data.words.length > 0) {
          map.set(id, {
            id,
            name: data.name,
            description: data.description || '',
            mix: data.mix !== false, // 設為 false 就不混進「大混合」（例如要懂梗才會的題庫）
            words: data.words.map(w => ({
              word: String(w.word).trim(),
              alias: Array.isArray(w.alias) ? w.alias : [],
              near: Array.isArray(w.near) ? w.near : [], // 猜這些不算對，但會提示「很接近了」
              about: String(w.about ?? '').trim(), // 這題是什麼梗（作畫時只有畫手看得到，公布答案時給大家看）
              draw: String(w.draw ?? '').trim(), // 建議怎麼畫（只給畫手）
              group: String(w.group ?? '').trim(), // 出自哪個梗；同一個梗的題目不會同時出現在三選一
              aiOnly: w.ai === true, // 大家都懂、但真人很難畫的題目：只有 AI 作畫時會抽到
            })),
          });
        }
      } catch (err) {
        console.error(`載入題庫失敗 ${file}:`, err.message);
      }
    }
    if (map.size < 2) return map;

    // 大混合：不透露類別，猜手只知道字數（AI 靠「主題＋字數」縮小範圍的優勢也會變小）
    const mixed = new Map();
    for (const t of map.values()) {
      if (!t.mix) continue;
      for (const w of t.words) {
        const same = mixed.get(w.word);
        if (!same) mixed.set(w.word, { ...w });
        else same.alias = [...new Set([...same.alias, ...w.alias])];
      }
    }
    map.set(MIX_THEME_ID, {
      id: MIX_THEME_ID,
      name: '大混合',
      description: '所有題庫混在一起，猜手看不到類別，最考驗畫功也最不容易重複',
      words: [...mixed.values()],
    });
    return map;
  }

  loadPersonas() {
    if (!fs.existsSync(this.personasFile)) return {};
    try {
      return JSON.parse(fs.readFileSync(this.personasFile, 'utf8'));
    } catch (err) {
      console.error('載入 personas.json 失敗:', err.message);
      return {};
    }
  }

  scanRecentReplays() {
    const list = [];
    if (!fs.existsSync(this.logDir)) return list;
    const dirs = fs.readdirSync(this.logDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
      .sort()
      .reverse()
      .slice(0, 10);
    for (const dir of dirs) {
      const gPath = path.join(this.logDir, dir, 'game.json');
      if (!fs.existsSync(gPath)) continue;
      try {
        const g = JSON.parse(fs.readFileSync(gPath, 'utf8'));
        if (g.rounds?.length) {
          const names = new Map((g.roster || []).map(p => [p.id, p.name]));
          list.push({
            id: g.id,
            theme: g.theme,
            createdAt: g.createdAt,
            rounds: g.rounds.map(r => ({
              no: r.no,
              drawer: r.drawer,
              drawerName: r.drawerName || names.get(r.drawer) || '已離開的玩家',
              word: r.word,
              url: `/logs/${g.id}/${r.file}`,
            })),
          });
        }
      } catch { /* ignore */ }
    }
    return list;
  }

  scanRecentWords() {
    const words = [];
    let dirs = [];
    try {
      dirs = fs.readdirSync(this.logDir).filter(d => /^\d{8}-/.test(d)).sort().slice(-30);
    } catch { /* 還沒有紀錄 */ }
    for (const dir of dirs) {
      try {
        const g = JSON.parse(fs.readFileSync(path.join(this.logDir, dir, 'game.json'), 'utf8'));
        words.push(...(g.usedWords || []));
      } catch { /* 略過壞掉或空的紀錄 */ }
    }
    return words;
  }

  refreshReplays() {
    this.historyGames = this.scanRecentReplays();
    this.staticVer = crypto.randomBytes(4).toString('hex');
  }

  getActiveTheme() {
    if (this.settings.themeId === 'custom') {
      return {
        id: 'custom',
        name: this.settings.customThemeName || '群組自訂題庫',
        words: this.settings.customWords,
      };
    }
    return this.themes.get(this.settings.themeId) || [...this.themes.values()][0];
  }

  // 這個題庫實際會出的題目。要懂梗的題庫會扣掉多數人沒聽過的，網路梗再加上大家投稿的
  playableWords(theme) {
    if (theme.mix !== false) return theme.words;
    const builtIn = new Set(theme.words.map(w => w.word));
    const all = theme.id !== MEME_THEME_ID ? theme.words : [
      ...theme.words,
      ...this.pool.words.filter(w => !builtIn.has(w.word)).map(w => ({ ...w, submitted: true })),
    ];
    const known = all.filter(w => !this.pool.isRetired(w.word));
    return known.length >= 3 ? known : all;
  }

  voterId(playerId) {
    return WordPool.voter(this.humans.get(playerId)?.clientId || playerId);
  }

  // 投稿一個梗。回傳給投稿者看的訊息；內容不會讓其他人看到
  submitWord(playerId, { word, alias, about }) {
    if (!this.humans.has(playerId)) fail('請先加入房間', 401);
    const theme = this.themes.get(MEME_THEME_ID);
    if (!theme) fail('這個房間沒有「網路梗」題庫');
    const clean = String(word ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) fail('請先寫下題目');
    if ([...clean].length > 24) fail('題目太長了，最多 24 個字');
    if (!normalizeAnswer(clean)) fail('題目要有文字或數字，才猜得到');
    const aliases = String(alias ?? '').split(/[,，、/;；]/).map(s => s.trim().slice(0, 24)).filter(normalizeAnswer).slice(0, 10);

    const by = this.voterId(playerId);
    const key = normalizeAnswer(clean);
    const existing = [...theme.words, ...this.pool.words].find(w => [w.word, ...w.alias].some(a => normalizeAnswer(a) === key));
    if (existing) {
      this.pool.vote(existing.word, by, true);
      return '這個梗本來就有了，已記下你也懂';
    }
    const full = this.pool.whyFull(by);
    if (full) fail(full);
    this.pool.add(by, { word: clean, alias: aliases, about: String(about ?? '').trim().slice(0, NOTE_MAX) });
    this.touchStatics();
    return '收到！';
  }

  removeSubmittedWord(playerId, word) {
    if (!this.pool.remove(this.voterId(playerId), word)) return;
    this.touchStatics();
  }

  // 題庫題數或自己的投稿清單變了，讓大家下次同步時重抓
  touchStatics() {
    this.staticVer = crypto.randomBytes(4).toString('hex');
    this.emitBroadcast();
  }

  // 回傳目前大廳或比賽中的參賽選手陣列
  getLobbyPlayers() {
    const humans = [...this.humans.values()].map(h => ({
      id: h.id,
      name: h.name,
      color: h.color,
      human: true,
      isHost: h.isHost,
      connected: h.connected,
      model: h.isHost ? '房主' : '真人玩家',
    }));
    const bots = this.selectedBots.map(b => ({
      id: b.id,
      name: b.name, // 名稱直接使用模型本身名稱
      color: b.color,
      human: false,
      provider: b.provider,
      model: b.model,
      vendorName: b.vendorName,
      nickname: b.nickname,
      style: b.style,
      configured: Boolean(this.providerStatus[b.provider]),
      connected: Boolean(this.providerStatus[b.provider]),
    }));
    const agents = [...this.externalAgents.values()].map(a => ({
      id: a.id,
      name: a.name,
      color: a.color,
      human: false,
      externalAgent: true,
      model: a.model || '外部 AI Agent',
      nickname: a.nickname || a.name,
      style: a.style || '',
      configured: true,
      connected: Date.now() - (a.lastSeen || 0) < 180_000,
    }));
    return [...humans, ...agents, ...bots];
  }

  getMatchPlayers() {
    if (!this.game) return this.getLobbyPlayers();
    // 保留比賽中已加入過的玩家，並同步即時連線與房主狀態
    const byId = new Map();
    for (const p of this.game.roster) {
      if (p.human) {
        const h = this.humans.get(p.id);
        byId.set(p.id, {
          ...p,
          name: h?.name ?? p.name,
          color: h?.color ?? p.color,
          isHost: Boolean(h?.isHost),
          connected: Boolean(h?.connected),
          model: h?.isHost ? '房主' : '真人玩家',
        });
      } else if (p.externalAgent) {
        const a = this.externalAgents.get(p.id);
        byId.set(p.id, { ...p, connected: Boolean(a && Date.now() - (a.lastSeen || 0) < 180_000) });
      } else {
        byId.set(p.id, { ...p, connected: true });
      }
    }
    return [...byId.values()];
  }

  // 目前真的能參與的選手（真人／外部 Agent 看連線，API AI 看是否可呼叫）
  isActivePlayer(p) {
    return p.human || p.externalAgent ? Boolean(p.connected) : Boolean(p.configured) && !this.aiHalted;
  }

  activePlayers() {
    return this.getMatchPlayers().filter(p => this.isActivePlayer(p));
  }

  allGuessersCorrect() {
    if (this.round?.phase !== 'drawing') return false;
    const guessers = this.activePlayers().filter(p => p.id !== this.round.drawer);
    return guessers.length > 0 && guessers.every(p => this.round.guesses[p.id]?.rank > 0);
  }

  // 還在場、不是畫手的真人，以及其中已經猜中的人數
  humanGuessers() {
    const list = this.activePlayers().filter(p => p.human && p.id !== this.round.drawer);
    return { total: list.length, correct: list.filter(p => this.round.guesses[p.id]?.rank > 0).length };
  }

  // AI 可以開始猜了嗎？圖還沒畫完就被 AI 猜走會很掃興，所以依節奏設定讓真人先有機會：
  // 夠多真人猜中了，或時間過了一定比例（畫手還在動筆就再多等一下）才開放。
  // skew 讓每位 AI 的時機略有不同，不會同一秒一起搶答
  aiGuessOpen(skew = 0) {
    const r = this.round;
    if (r?.phase !== 'drawing') return false;
    const pace = AI_PACE[this.settings.aiLevel];
    if (!pace.share) return true;
    const now = Date.now();
    const { total, correct } = this.humanGuessers();
    if (total && correct >= Math.ceil(total * pace.humans)) return true;
    const passed = (now - r.startAt) / (r.roundSeconds * 1000) - skew;
    const lastEnd = r.actions.at(-1)?.end ?? now;
    const stillDrawing = Boolean(this.liveStroke) || now - lastEnd < 3000;
    if (!total && !stillDrawing && passed >= 0.2) return true; // 沒有真人在猜，圖畫好就可以猜
    return passed >= pace.share + (stillDrawing ? 0.15 : 0);
  }

  // 真人都猜中、只剩 AI 還沒猜到：縮短剩餘時間，不讓大家乾等
  hurryIfOnlyAiLeft() {
    const { total, correct } = this.humanGuessers();
    if (!total || correct < total) return;
    const endAt = Date.now() + HURRY_MS;
    if (this.round.endAt - endAt < 3000) return;
    this.round.endAt = endAt;
    this.addEvent({ type: 'hurry', seconds: HURRY_MS / 1000 });
  }

  getPlayerById(id) {
    return this.getMatchPlayers().find(p => p.id === id)
      || this.getLobbyPlayers().find(p => p.id === id)
      || this.selectedBots.find(b => b.id === id)
      || null;
  }

  // ===== 玩家加入／斷線／房主管理 =====
  joinHuman({ name, color, token, clientId }) {
    const cleanName = String(name ?? '').trim().slice(0, 14);
    const cleanClientId = typeof clientId === 'string' ? clientId.trim().slice(0, 64) : '';

    // 1. 優先以舊 token 重連；2. 同一個瀏覽器（相同 clientId）沿用原本那一位與原本 token
    let existing = this.humans.get(this.tokenToHumanId.get(token))
      || (cleanClientId && this.humans.get(this.clientIdToHumanId.get(cleanClientId)))
      || null;
    if (!existing && !cleanName) fail('請輸入暱稱');

    // 3. 同名且已離線一段時間：接手原位置與分數。
    //    一定要換發新 token 並取消管理員身分，否則兩台裝置會共用同一個身分、互相頂掉連線。
    if (!existing) {
      existing = [...this.humans.values()].find(h =>
        !h.connected && h.name === cleanName && Date.now() - (h.offlineSince || 0) > SEAT_TAKEOVER_MS) || null;
      if (existing) {
        this.rotateToken(existing);
        existing.isAdmin = false;
      }
    }

    if (existing) {
      if (cleanName && cleanName !== existing.name) existing.name = this.uniqueName(cleanName, existing.id);
      if (isHex(color)) existing.color = color;
      if (cleanClientId && existing.clientId !== cleanClientId) {
        if (this.clientIdToHumanId.get(existing.clientId) === existing.id) {
          this.clientIdToHumanId.delete(existing.clientId);
        }
        existing.clientId = cleanClientId;
        this.clientIdToHumanId.set(cleanClientId, existing.id);
      }
      existing.connected = true;
      existing.left = false;
      existing.offlineSince = null;
      existing.lastSeen = Date.now();
      this.ensureInMatch(existing);
      this.ensureHost();
      this.cancelNoHumanGracePause();
      this.emitBroadcast();
      return existing;
    }

    // 4. 全新玩家（撞名自動加編號，例如 小明(2)）
    const id = 'h_' + crypto.randomBytes(4).toString('hex');
    const newToken = crypto.randomBytes(16).toString('hex');

    // 加入成功即標為在線並分配房主（確保 HTTP 備援環境下加入瞬間就能看到開局按鈕）；
    // 若後續 18 秒內既沒連上 WS 也沒任何 HTTP 輪詢，伺服器心跳會自動標為離線並清理，不留幽靈玩家。
    const player = {
      id,
      name: this.uniqueName(cleanName),
      color: isHex(color) ? color : AVATAR_COLORS[this.humans.size % AVATAR_COLORS.length],
      token: newToken,
      clientId: cleanClientId,
      connected: true,
      hasConfirmedTransport: false,
      offlineSince: null,
      lastSeen: Date.now(),
      isHost: false,
      isAdmin: false,
      human: true,
    };

    this.humans.set(id, player);
    this.tokenToHumanId.set(newToken, id);
    if (cleanClientId) this.clientIdToHumanId.set(cleanClientId, id);
    this.ensureHost();
    this.cancelNoHumanGracePause();
    this.ensureInMatch(player);

    this.emitBroadcast();
    return player;
  }

  uniqueName(name, selfId = null) {
    const used = new Set([...this.humans.values()].filter(h => h.id !== selfId).map(h => h.name));
    if (!used.has(name)) return name;
    const base = name.slice(0, 11);
    let n = 2;
    while (used.has(`${base}(${n})`)) n++;
    return `${base}(${n})`;
  }

  rotateToken(h) {
    this.tokenToHumanId.delete(h.token);
    h.token = crypto.randomBytes(16).toString('hex');
    this.tokenToHumanId.set(h.token, h.id);
  }

  // 比賽進行中，任何加入或重連的人都要在參賽名單裡（開局當下剛好離線的人也算）
  ensureInMatch(player) {
    if (!this.game || this.matchOver() || this.game.roster.some(p => p.id === player.id)) return false;
    this.game.roster.push(player.human
      ? {
          id: player.id,
          name: player.name,
          color: player.color,
          human: true,
          isHost: player.isHost,
          model: player.isHost ? '房主' : '真人玩家',
        }
      : {
          id: player.id,
          name: player.name,
          color: player.color,
          human: false,
          externalAgent: true,
          model: player.model,
          nickname: player.nickname,
          style: player.style,
          configured: true,
        });
    this.game.totals[player.id] ??= 0;
    if (this.round && this.round.phase !== 'ended') {
      this.round.totalsBefore[player.id] ??= 0;
      if (this.round.drawer !== player.id) this.round.guesses[player.id] ??= { count: 0, rank: 0 };
    }
    return true;
  }

  authHumanToken(token) {
    if (!token || !this.tokenToHumanId.has(token)) return null;
    const h = this.humans.get(this.tokenToHumanId.get(token));
    if (h) h.lastSeen = Date.now();
    return h || null;
  }

  joinExternalAgent({ name, color, model, nickname, style, token }) {
    if (token && this.tokenToAgentId.has(token)) {
      const existing = this.externalAgents.get(this.tokenToAgentId.get(token));
      if (existing) {
        existing.lastSeen = Date.now();
        this.ensureInMatch(existing);
        this.emitBroadcast();
        return existing;
      }
    }

    const cleanName = String(name ?? '').trim().slice(0, 14) || 'Muse';
    // 同名外部 Agent 重新呼叫 join 時沿用同一位，避免重複分身
    for (const a of this.externalAgents.values()) {
      if (a.name === cleanName) {
        a.lastSeen = Date.now();
        this.ensureInMatch(a);
        this.emitBroadcast();
        return a;
      }
    }

    const id = 'a_' + crypto.randomBytes(4).toString('hex');
    const newToken = crypto.randomBytes(16).toString('hex');
    const chosenColor = isHex(color)
      ? color
      : AVATAR_COLORS[(this.humans.size + this.externalAgents.size + 1) % AVATAR_COLORS.length];

    const agent = {
      id,
      name: cleanName,
      color: chosenColor,
      token: newToken,
      model: String(model ?? '外部 AI Agent').trim().slice(0, 28),
      nickname: String(nickname ?? cleanName).trim().slice(0, 20),
      style: String(style ?? '').trim().slice(0, 120),
      human: false,
      externalAgent: true,
      configured: true,
      lastSeen: Date.now(),
    };

    this.externalAgents.set(id, agent);
    this.tokenToAgentId.set(newToken, id);

    this.ensureInMatch(agent);

    console.log(`[外部 Agent 加入] ${agent.name} (${agent.model})`);
    this.emitBroadcast();
    return agent;
  }

  authAnyToken(token) {
    const h = this.authHumanToken(token);
    if (h) return h;
    if (token && this.tokenToAgentId.has(token)) {
      const a = this.externalAgents.get(this.tokenToAgentId.get(token));
      if (a) {
        a.lastSeen = Date.now();
        this.ensureInMatch(a);
        return a;
      }
    }
    return null;
  }

  agentStateFor(playerId, hasInkFn) {
    const now = Date.now();
    const players = this.getMatchPlayers();
    const base = {
      you: playerId,
      gameId: this.game?.id ?? null,
      matchOver: this.game ? this.matchOver() : false,
      totalRounds: this.game?.totalRounds ?? this.effectiveTotalRounds(players.length),
      theme: this.game?.theme ?? this.getActiveTheme()?.name ?? '',
      scores: this.totalsNow(),
      players: players.map(p => ({ id: p.id, name: p.name, human: Boolean(p.human) })),
    };

    if (!this.round) {
      return {
        ...base,
        phase: base.matchOver ? 'ended' : 'lobby',
        round: this.game?.rounds?.at(-1)?.no ?? 0,
        message: base.matchOver
          ? '整場比賽已結束，等待房主開下一場（可持續呼叫 /api/state?wait=1&afterRound=0 等待新局）'
          : '在大廳等待房主開始遊戲，請呼叫 /api/state?token=...&wait=1&afterRound=0 掛起等候',
      };
    }

    const r = this.round;
    const isDrawer = playerId === r.drawer;
    const drawerObj = this.getPlayerById(r.drawer);
    const s = {
      ...base,
      role: isDrawer ? 'drawer' : 'guesser',
      phase: r.phase,
      round: r.no,
      drawer: r.drawer,
      drawerName: drawerObj?.name ?? r.drawer,
      timeLeft: r.phase === 'drawing' ? secs(Math.max(0, r.endAt - now)) : null,
      hint: r.word && r.phase !== 'ready' ? `${answerLength(r.word)} 個字` : null,
      hasInk: hasInkFn ? hasInkFn(r.actions, now) : Boolean(r.actions?.length),
    };

    if (isDrawer) {
      if (r.phase === 'drawing') {
        s.word = r.word;
        if (r.about) s.about = r.about;
        if (r.draw) s.drawTips = r.draw;
        s.drawQueueSeconds = secs(Math.max(0, (r.actions.at(-1)?.end ?? now) - now));
      }
    } else {
      const g = r.guesses[playerId] || { count: 0, rank: 0 };
      s.maxGuesses = r.maxGuesses;
      s.guessesLeft = r.maxGuesses === 0 ? 99 : Math.max(0, r.maxGuesses - g.count);
      s.youGuessedRight = Boolean(g.rank);
      s.aiGuessOpen = this.aiGuessOpen();
    }

    if (r.phase === 'ended') {
      s.word = r.word;
      if (r.about) s.about = r.about;
    }
    s.correctPlayers = r.events
      .filter(e => e.type === 'correct')
      .map(e => ({ id: e.player, name: this.getPlayerById(e.player)?.name ?? e.player, rank: e.rank }));

    s.feed = r.events
      .filter(e => ['guess', 'correct', 'say'].includes(e.type))
      .slice(-25)
      .map(e => ({
        t: r.startAt ? secs(e.at - r.startAt) : null,
        player: e.player,
        playerName: this.getPlayerById(e.player)?.name ?? e.player,
        type: e.type,
        ...(e.type === 'correct' ? { rank: e.rank } : { text: e.text }),
      }));

    s.message = {
      ready: '本輪準備倒數中，請呼叫 /api/state?wait=1 等候正式開局',
      drawing: isDrawer
        ? `你是畫手！題目是「${r.word}」，請用 POST /api/draw 提交筆畫（嚴禁寫字）。${wordBrief(r)}feed 是大家的聊天，有人找你說話時可用 POST /api/say 簡短回應`
        : `你是猜手！${guessBrief(r)}等 hasInk=true 時下載 GET /api/canvas.png 看圖（拿不到二進位圖檔就改用 /api/canvas.b64，回傳 JSON 的 base64 欄位），再用 POST /api/guess 猜答案（中文請用繁體）。aiGuessOpen=false 代表房主希望 AI 先讓真人猜，請等它變成 true 再送出答案。feed 是大家的聊天，可當線索，有人找你說話時可用 POST /api/say 簡短回應`,
      ended: s.matchOver
        ? `整場比賽已結束！答案是「${r.word}」`
        : `本輪結束，答案是「${r.word}」。請呼叫 /api/state?wait=1&gameId=${base.gameId}&afterRound=${r.no} 等待下一輪`,
    }[r.phase];

    return s;
  }

  scheduleNoHumanGracePause() {
    if (this._noHumanTimer) return;
    const graceMs = Number(process.env.NO_HUMAN_GRACE_MS) || 35_000;
    this._noHumanTimer = setTimeout(() => {
      this._noHumanTimer = null;
      if (this.onlineHumanCount() === 0 && (this.game || this.round)) {
        // 若本來就是房主手動暫停，回來時不要自作主張恢復
        if (!this.autoPaused) this.pausedByNoHumans = true;
        this.autoPaused = true;
        this.auto = null;
        this.emit('stop-bots');
        console.log('[防燒額度保護] 房內連續 35 秒無在線真人，已自動暫停流程並停止 AI 呼叫');
        this.emitBroadcast();
      }
    }, graceMs);
  }

  cancelNoHumanGracePause() {
    if (this._noHumanTimer) {
      clearTimeout(this._noHumanTimer);
      this._noHumanTimer = null;
    }
    // 若先前是因為全員離線超過 35 秒才自動暫停（非管理員手動暫停／煞車），真人回來時自動恢復
    if (this.pausedByNoHumans && !this.aiHalted) {
      this.pausedByNoHumans = false;
      this.resumeAuto();
      console.log('[防燒額度保護] 真人已重連，自動恢復先前的流程');
    }
  }

  // 解除暫停並接回中斷的流程（真人回房、解除煞車、房主按恢復共用）
  resumeAuto() {
    this.autoPaused = false;
    if (this.auto || !this.game) return;
    if (this.round?.phase === 'ready') {
      const human = Boolean(this.getPlayerById(this.round.drawer)?.human);
      this.schedule(human ? 'auto-choose' : 'start', human ? this.chooseTime() : this.settings.readySeconds);
    } else if (this.round?.phase !== 'drawing' && !this.matchOver()) {
      this.schedule('next', this.settings.breakSeconds);
    }
  }

  setHumanConnected(playerId, connected) {
    const h = this.humans.get(playerId);
    if (!h) return;
    const changed = h.connected !== connected;
    h.connected = connected;
    h.lastSeen = Date.now();
    if (connected) {
      h.hasConfirmedTransport = true;
      h.offlineSince = null;
    } else if (changed || !h.offlineSince) {
      h.offlineSince = Date.now();
    }
    const joined = connected && this.ensureInMatch(h);
    // 狀態沒變就不廣播，避免每次重連都讓全房重新同步
    if (!changed && !joined) return;

    if (!connected && this.round?.drawer === playerId && this.liveStroke) {
      this.updateLiveStroke(playerId, null);
    }
    this.ensureHost();

    // 防燒額度保護：無在線真人時給予 35 秒寬限期（切分頁／手機切 App 不會立刻暫停）
    if (this.onlineHumanCount() > 0) {
      this.cancelNoHumanGracePause();
      if (!connected) this.checkRoundCompletionAfterPlayerChange(playerId, false);
    } else if (this.game || this.round) {
      this.scheduleNoHumanGracePause();
    }

    this.emitBroadcast();
  }

  onlineHumanCount() {
    let n = 0;
    for (const h of this.humans.values()) if (h.connected) n++;
    return n;
  }

  deleteHumanRecord(id) {
    const h = this.humans.get(id);
    if (!h) return;
    this.tokenToHumanId.delete(h.token);
    if (h.clientId && this.clientIdToHumanId.get(h.clientId) === id) {
      this.clientIdToHumanId.delete(h.clientId);
    }
    this.humans.delete(id);
    this.chatTimes.delete(id);
    this.emit('human-removed', id);
  }

  pruneOfflineHumans(now = Date.now()) {
    // 延長保留時間（大廳 60 秒、比賽中 5 分鐘）；剛 /api/join 尚未連上 WS 給予 45 秒握手寬限（相容較慢行動網路）
    const maxOfflineMs = this.game ? 300_000 : 60_000;
    let changed = false;
    for (const [id, h] of this.humans.entries()) {
      const limit = h.hasConfirmedTransport ? maxOfflineMs : 30_000;
      if (!h.connected && h.offlineSince && now - h.offlineSince > limit) {
        this.deleteHumanRecord(id);
        if (this.game) {
          this.game.roster = this.game.roster.filter(p => p.id !== id);
        }
        if (this.round?.guesses) delete this.round.guesses[id];
        console.log(`[呼吸清理] 移除離線超時玩家：${h.name}`);
        changed = true;
      }
    }
    if (!this.game) {
      for (const [id, a] of this.externalAgents.entries()) {
        if (now - (a.lastSeen || 0) > 600_000) {
          this.tokenToAgentId.delete(a.token);
          this.externalAgents.delete(id);
          changed = true;
        }
      }
    }
    if (changed) {
      this.ensureHost();
      this.emitBroadcast();
    }
  }

  leaveHuman(playerId) {
    const h = this.humans.get(playerId);
    if (!h) return;
    if (this.game) {
      // 比賽中離開：座位與分數先留著，同一台裝置再進來就接回去（5 分鐘後自動清掉）
      this.rotateToken(h);
      h.connected = false;
      h.left = true;
      h.isAdmin = false;
      h.offlineSince = Date.now();
    } else {
      this.deleteHumanRecord(playerId);
    }
    this.ensureHost();

    if (this.onlineHumanCount() === 0 && (this.game || this.round)) {
      this.scheduleNoHumanGracePause();
    } else {
      this.checkRoundCompletionAfterPlayerChange(playerId, true);
    }

    this.emitBroadcast();
  }

  checkRoundCompletionAfterPlayerChange(playerId, explicitLeave) {
    if (!this.round) return;
    if (this.round.drawer === playerId) {
      // 只是斷線的話先等他回來，由 tick() 判斷是否離開太久
      if (explicitLeave) this.handleDrawerGone();
    } else if (this.allGuessersCorrect()) {
      this.endRoundInternal('all', true);
    }
  }

  // 畫手離開、被移除或無法作畫：結束本輪；還在選題就直接換下一位
  handleDrawerGone() {
    if (this.round?.phase === 'drawing') {
      this.endRoundInternal('drawer', true);
    } else if (this.round?.phase === 'ready') {
      this.round = null;
      this.auto = null;
      if (this.game && !this.matchOver()) this.nextRoundOrWait();
    }
  }

  // 人數夠就開下一輪，不夠就停在原地等人，不讓一個人自己畫給自己看
  nextRoundOrWait() {
    if (this.activePlayers().length >= 2) {
      this.newRoundInternal();
    } else {
      this.waitingForPlayers = true;
      this.auto = null;
      this.emitBroadcast();
    }
  }

  // 將選手移出進行中的比賽（踢人、移除 AI 共用）
  dropFromMatch(ids) {
    if (!this.game) return;
    const gone = new Set(ids);
    this.game.roster = this.game.roster.filter(p => !gone.has(p.id));
    if (!this.round) return;
    for (const id of gone) delete this.round.guesses[id];
    if (gone.has(this.round.drawer)) this.handleDrawerGone();
    else if (this.allGuessersCorrect()) this.endRoundInternal('all', true);
  }

  ensureHost() {
    const all = [...this.humans.values()];
    const current = all.find(h => h.isHost);
    if (current && !current.left) {
      if (current.connected) return false;
      if (Date.now() - (current.offlineSince || 0) < HOST_GRACE_MS) return false;
    }
    // 房主真的離開了，由目前在線第一位接手
    const next = all.find(h => h.connected);
    if (!next) return false;
    for (const h of all) h.isHost = h === next;
    return true;
  }

  transferHost(actorId, targetId) {
    this.assertHost(actorId);
    const target = this.humans.get(targetId);
    if (!target || !target.connected) fail('目標玩家不在線上');
    for (const h of this.humans.values()) h.isHost = (h.id === targetId);
    this.emitBroadcast();
  }

  kickPlayer(actorId, targetId) {
    this.assertAdmin(actorId);
    if (!targetId) fail('請選擇要踢出的玩家');
    if (actorId === targetId) fail('不能踢出自己');

    let removedName = '';
    if (this.humans.has(targetId)) {
      const h = this.humans.get(targetId);
      removedName = h.name;
      this.kickedTokens.add(h.token);
      if (this.kickedTokens.size > 100) this.kickedTokens.delete(this.kickedTokens.values().next().value);
      this.deleteHumanRecord(targetId);
    } else if (this.externalAgents.has(targetId)) {
      const a = this.externalAgents.get(targetId);
      removedName = a.name;
      this.tokenToAgentId.delete(a.token);
      this.externalAgents.delete(targetId);
    } else if (this.selectedBots.some(b => b.id === targetId)) {
      const b = this.selectedBots.find(x => x.id === targetId);
      removedName = b.name;
      this.selectedBots = this.selectedBots.filter(x => x.id !== targetId);
    } else {
      fail('找不到目標玩家');
    }

    this.dropFromMatch([targetId]);
    this.ensureHost();
    this.emit('kicked', { targetId, name: removedName });
    this.emitBroadcast();
    console.log(`[管理員] 已將「${removedName}」移出房間`);
    return { ok: true, name: removedName };
  }

  kickHuman(actorId, targetId) {
    return this.kickPlayer(actorId, targetId);
  }

  assertHost(playerId) {
    const h = this.humans.get(playerId);
    if (!h || (!h.isHost && !h.isAdmin)) fail('只有房主或管理員可以執行這個操作', 403);
  }

  assertAdmin(playerId) {
    const h = this.humans.get(playerId);
    if (!h) fail('請先加入房間', 401);
    if (this.adminPasscode) {
      if (!h.isAdmin) fail('需要輸入管理員密碼解鎖才能執行此操作', 403);
    } else if (!h.isHost && !h.isAdmin) {
      fail('只有房主可以執行此操作（建議於 .env 設定 ADMIN_PASSCODE 啟用獨立管理員密碼）', 403);
    }
  }

  authenticateAdmin(playerId, passcode) {
    const h = this.humans.get(playerId);
    if (!h) fail('請先加入房間', 401);
    if (!this.adminPasscode) fail('伺服器尚未在 .env 設定 ADMIN_PASSCODE', 400);
    if (String(passcode ?? '').trim() !== this.adminPasscode) {
      fail('管理員密碼錯誤', 401);
    }
    h.isAdmin = true;
    this.emitBroadcast();
    return { ok: true, isAdmin: true };
  }

  adminClaimHost(actorId) {
    this.assertAdmin(actorId);
    const target = this.humans.get(actorId);
    if (!target) fail('找不到玩家');
    for (const h of this.humans.values()) h.isHost = (h.id === actorId);
    this.emitBroadcast();
  }

  adminSetAiHalted(actorId, halted) {
    this.assertAdmin(actorId);
    this.aiHalted = Boolean(halted);
    if (this.aiHalted) {
      if (!this.autoPaused) this.pausedByHalt = true;
      this.autoPaused = true;
      this.auto = null;
      this.emit('stop-bots');
      console.log('[管理員] 已啟動 AI 緊急煞車並暫停自動流程');
    } else {
      if (this.pausedByHalt || this.pausedByNoHumans) {
        this.pausedByHalt = false;
        this.pausedByNoHumans = false;
        this.resumeAuto();
      }
      console.log('[管理員] 已解除 AI 煞車');
    }
    this.emitBroadcast();
  }

  adminClearBots(actorId) {
    this.assertAdmin(actorId);
    this.emit('stop-bots');
    const ids = this.selectedBots.map(b => b.id);
    this.selectedBots = [];
    this.dropFromMatch(ids);
    this.emitBroadcast();
  }

  purgeOfflineHumansNow() {
    for (const [id, h] of this.humans.entries()) {
      // 剛斷線的人可能正在重連，留給 pruneOfflineHumans 處理
      if (!h.connected && (h.left || Date.now() - (h.offlineSince || 0) > 15_000)) {
        this.deleteHumanRecord(id);
      }
    }
    this.ensureHost();
  }

  adminResetLobby(actorId) {
    this.assertAdmin(actorId);
    this.closeMatch();
    console.log('[管理員] 已強制停止 AI 並重置回大廳');
  }

  // 結束比賽回大廳
  closeMatch() {
    this.emit('stop-bots');
    if (this.round?.phase === 'drawing') this.endRoundInternal('host', false);
    this.game = null;
    this.round = null;
    this.auto = null;
    this.autoPaused = false;
    this.pausedByNoHumans = false;
    this.pausedByHalt = false;
    this.waitingForPlayers = false;
    this.liveStroke = null;
    this.purgeOfflineHumansNow();
    this.refreshReplays();
    this.emitBroadcast();
  }

  addBot(actorId, { provider, model }) {
    this.assertHost(actorId);
    if (this.round?.phase === 'drawing') fail('本輪進行中無法增減 AI 選手');
    const cleanProvider = String(provider || '').trim().toLowerCase();
    if (!['gemini', 'openai'].includes(cleanProvider)) fail('目前支援的 API 廠商為 gemini 或 openai');
    if (!this.providerStatus[cleanProvider]) fail(`伺服器尚未設定 ${cleanProvider.toUpperCase()} API Key`);

    const cleanModel = String(model || '').trim().slice(0, 64);
    if (!cleanModel) fail('請選擇模型名稱');
    if (this.selectedBots.some(b => b.provider === cleanProvider && b.model === cleanModel)) {
      fail(`模型 ${cleanModel} 已經在參賽名單中`);
    }
    if (this.selectedBots.length >= 8) fail('最多同時加入 8 位 API AI 選手');

    const persona = this.personas[cleanProvider] || {
      vendorName: cleanProvider === 'gemini' ? 'Google Gemini' : 'OpenAI',
      color: cleanProvider === 'gemini' ? '#8154d8' : '#10a37f',
      nickname: cleanModel,
      style: '活潑愛互動的猜畫選手，簡短回應大家。',
    };

    // 同廠商加多個模型時微調代表色，方便場上區分
    const sameVendorCount = this.selectedBots.filter(b => b.provider === cleanProvider).length;
    const color = sameVendorCount === 0
      ? persona.color
      : AVATAR_COLORS[(this.selectedBots.length + 3) % AVATAR_COLORS.length];

    const bot = {
      id: `bot_${cleanProvider}_${crypto.randomBytes(3).toString('hex')}`,
      name: cleanModel, // 名稱直接用模型本身名稱
      provider: cleanProvider,
      model: cleanModel,
      vendorName: persona.vendorName || cleanProvider,
      color,
      nickname: persona.nickname || cleanModel,
      style: persona.style || '',
      human: false,
      configured: true,
    };

    this.selectedBots.push(bot);
    this.emitBroadcast();
    return bot;
  }

  removeBot(actorId, botId) {
    this.assertHost(actorId);
    if (this.round?.phase === 'drawing') fail('本輪進行中無法增減 AI 選手');
    const before = this.selectedBots.length;
    this.selectedBots = this.selectedBots.filter(b => b.id !== botId);
    if (this.selectedBots.length === before) fail('找不到指定的 AI 選手');
    this.dropFromMatch([botId]);
    this.emitBroadcast();
  }

  // ===== 大廳設定 =====
  updateSettings(actorId, patch) {
    this.assertHost(actorId);
    if (Object.hasOwn(AI_PACE, patch.aiLevel)) this.settings.aiLevel = patch.aiLevel; // 隨時可調，當輪就生效
    if (Object.keys(patch).every(k => k === 'aiLevel')) return this.emitBroadcast();
    if (this.round?.phase === 'drawing') fail('本輪進行中無法修改設定，請等本輪結束');

    if (patch.themeId !== undefined) {
      if (patch.themeId !== 'custom' && !this.themes.has(patch.themeId)) {
        fail('找不到指定的題庫主題');
      }
      this.settings.themeId = patch.themeId;
    }
    if (patch.customThemeName !== undefined) {
      this.settings.customThemeName = String(patch.customThemeName).trim().slice(0, 20) || '群組自訂題庫';
    }
    if (patch.customWordsText !== undefined) {
      this.settings.customWords = parseCustomWordsText(patch.customWordsText);
    }
    if (patch.roundSeconds !== undefined) {
      this.settings.roundSeconds = clamp(Math.round(Number(patch.roundSeconds) || 75), 30, 180);
    }
    if (patch.totalRounds !== undefined) {
      const n = Math.round(Number(patch.totalRounds) || 0);
      this.settings.totalRounds = n <= 0 ? 0 : clamp(n, 1, 50);
    }
    if (patch.maxGuesses !== undefined) {
      const n = Math.round(Number(patch.maxGuesses));
      this.settings.maxGuesses = Number.isFinite(n) && n >= 0 ? clamp(n, 0, 20) : 5;
    }

    this.emitBroadcast();
  }

  // ===== 比賽與回合生命週期 =====
  effectiveTotalRounds(rosterLen) {
    if (this.settings.totalRounds > 0) return this.settings.totalRounds;
    return Math.max(2, rosterLen * 2);
  }

  wordPool() {
    if (!this.game) return [];
    const used = new Set([...this.game.usedWords, ...this.game.skippedWords]);
    return this.game.wordList.filter(w => !used.has(w.word));
  }

  // 真人畫手抽得到的題目；真的不夠分時才拿只給 AI 的來補
  humanWordPool(need = 0) {
    const all = this.wordPool();
    const pool = all.filter(w => !w.aiOnly);
    return pool.length >= need ? pool : all;
  }

  // 替畫手隨機抽 n 題，優先挑最近幾場沒出過的；都出過了才從最久以前的開始用
  pickWords(n, forHuman) {
    const list = this.game.wordList;
    const known = new Set(list.map(w => w.word));
    const recent = this.recentWords.filter(w => known.has(w)).slice(-Math.floor(list.length * 0.6));
    const age = new Map(recent.map((w, i) => [w, i + 1]));
    const played = new Set(this.game.usedWords.slice(-GROUP_REST_ROUNDS));
    const playedGroups = new Set(list.filter(w => w.group && played.has(w.word)).map(w => w.group));
    const weight = w => (w.submitted ? SUBMITTED_WEIGHT : 1) * (w.aiOnly ? AI_ONLY_WEIGHT : 1)
      * (this.game.memeWords && this.pool.isDoubtful(w.word) ? 0.25 : 1);
    const sorted = shuffle(forHuman ? this.humanWordPool(n) : this.wordPool(), weight).sort((a, b) =>
      (forHuman ? a.aiOnly - b.aiOnly : 0) // 題目不夠分才會混進只給 AI 的，排最後
      || playedGroups.has(a.group) - playedGroups.has(b.group) // 剛出過的梗排後面
      || (age.get(a.word) || 0) - (age.get(b.word) || 0));

    // 同一個梗只給一題，不懂那個梗的人才有別的可選；題庫不夠分時才放寬
    const groups = new Set();
    const picked = sorted.filter(w => !w.group || (!groups.has(w.group) && groups.add(w.group)));
    if (picked.length < n) picked.push(...sorted.filter(w => !picked.includes(w)));
    return picked.slice(0, n);
  }

  // 抽三題給真人畫手選
  offerWords(rerolls) {
    const r = this.round;
    const choices = this.pickWords(3, true);
    r.candidates = choices.map(w => w.word);
    r.notes = Object.fromEntries(choices.filter(w => w.about || w.draw).map(w => [w.word, { about: w.about, draw: w.draw }]));
    // 換掉的題目本場不再出現，所以剩下的要夠這場用才能換
    const left = this.humanWordPool().length - choices.length;
    r.rerolls = r.memeWords && left >= Math.max(3, this.game.totalRounds - this.game.rounds.length) ? rerolls : 0;
  }

  // 三題都沒聽過：記下來，換三題新的。left 是按下時畫面上還能換幾次，
  // 對不上就是連按或網路慢造成的重複，不能把畫手還沒看到的題目也換掉
  rerollWords(playerId, left) {
    const r = this.round;
    if (r?.phase !== 'ready' || left !== r.rerolls) return;
    if (playerId !== r.drawer) fail('你不是本輪畫手', 403);
    if (!r.rerolls) fail('這一輪不能再換題了');
    for (const w of r.candidates) {
      this.pool.vote(w, this.voterId(playerId), false);
      this.game.skippedWords.push(w);
    }
    this.offerWords(r.rerolls - 1);
    this.schedule('auto-choose', this.chooseTime());
    this.emitBroadcast();
  }

  // 公布答案時按「沒聽過這個梗」；unknown 為 false 是收回
  markUnknown(playerId, { round, unknown }) {
    const r = this.round;
    if (r?.phase !== 'ended' || r.uid !== round || !r.memeWords || !this.humans.has(playerId)) return; // 太晚按就算了
    const understood = r.guesses[playerId]?.rank > 0 || (playerId === r.drawer && r.picked);
    this.pool.vote(r.word, this.voterId(playerId), unknown ? false : (understood || null));
    r.unknown = r.unknown.filter(id => id !== playerId);
    if (unknown) r.unknown.push(playerId);
    this.emitBroadcast();
  }

  // 候選題目有附說明時，多留一點時間給畫手看
  chooseTime() {
    const hasNotes = Object.keys(this.round?.notes || {}).length > 0;
    return this.settings.chooseSeconds + (hasNotes ? NOTE_READ_SECONDS : 0);
  }

  matchOver() {
    if (!this.game) return false;
    return this.game.rounds.length >= this.game.totalRounds
      || (this.round?.phase !== 'drawing' && this.wordPool().length === 0);
  }

  gameDir() {
    return path.join(this.logDir, this.game.id);
  }

  roundFile(no) {
    return `round-${String(no).padStart(2, '0')}.json`;
  }

  saveGame() {
    if (!this.game) return;
    const toSave = {
      id: this.game.id,
      theme: this.game.theme,
      themeId: this.game.themeId,
      createdAt: this.game.createdAt,
      totalRounds: this.game.totalRounds,
      totals: this.game.totals,
      roster: this.game.roster,
      rounds: this.game.rounds,
      usedWords: this.round?.phase === 'drawing' ? this.game.usedWords.slice(0, -1) : this.game.usedWords, // 進行中的答案先不寫
    };
    // 寫檔失敗（磁碟滿、權限）只記錄，不能讓比賽卡死
    try {
      fs.mkdirSync(this.gameDir(), { recursive: true });
      fs.writeFileSync(path.join(this.gameDir(), 'game.json'), JSON.stringify(toSave, null, 2));
    } catch (err) {
      console.error('[寫入比賽紀錄失敗]', err.message);
    }
  }

  // 公布答案前，紀錄檔不寫答案。架在同一台主機上的 AI 也讀得到檔案，不能讓它有機會偷看
  roundForDisk() {
    const r = this.round;
    if (r.phase === 'ended') return r;
    return {
      ...hideAnswer(r),
      events: r.events.map(e => (e.type === 'correct' ? { ...e, text: undefined } : e)),
    };
  }

  saveRound(immediate = true) {
    if (!this.game || !this.round) return;
    const writeNow = () => {
      this._saveRoundTimer = null;
      if (!this.game || !this.round) return;
      const seq = ++this._saveSeq;
      const onError = err => console.error('[寫入回合日誌失敗]', err.message);
      try {
        fs.mkdirSync(this.gameDir(), { recursive: true });
        const file = path.join(this.gameDir(), this.roundFile(this.round.no));
        const text = JSON.stringify({ ...this.roundForDisk(), players: this.getMatchPlayers() });
        if (immediate) {
          fs.writeFileSync(file, text);
          return;
        }
        // 作畫途中的存檔放到背景寫，慢硬碟才不會卡住即時同步；寫完時若已有更新的版本就作廢
        const tmp = `${file}.tmp`;
        fs.promises.writeFile(tmp, text).then(() => {
          if (seq === this._saveSeq) fs.renameSync(tmp, file);
          else fs.rmSync(tmp, { force: true });
        }).catch(onError);
      } catch (err) {
        onError(err);
      }
    };
    if (immediate) {
      if (this._saveRoundTimer) clearTimeout(this._saveRoundTimer);
      writeNow();
    } else if (!this._saveRoundTimer) {
      this._saveRoundTimer = setTimeout(writeNow, 3000);
    }
  }

  // 關閉伺服器前把還沒落盤的回合紀錄寫完
  flush() {
    if (this._saveRoundTimer) this.saveRound(true);
    this.pool.flush();
  }

  schedule(action, seconds) {
    this.auto = this.autoPaused ? null : { action, at: Date.now() + seconds * 1000 };
  }

  startMatch(actorId) {
    this.assertHost(actorId);
    if (this.game && this.round && !this.matchOver()) fail('比賽已經開始了');

    const roster = this.getLobbyPlayers()
      .filter(p => p.human || p.externalAgent ? p.connected : p.configured);
    if (roster.length < 2) fail('至少需要 2 位參賽者（真人或已啟用的 AI）才能開局');

    const theme = this.getActiveTheme();
    const words = theme ? this.playableWords(theme) : [];
    if (words.length < 3) {
      fail(this.settings.themeId === 'custom'
        ? '自訂題庫至少需要 3 個題目才能開局'
        : '題庫題目數量不足');
    }

    const totalRounds = Math.min(this.effectiveTotalRounds(roster.length), words.length);
    const totals = Object.fromEntries(roster.map(p => [p.id, 0]));

    this.refreshReplays();
    this.game = {
      id: stamp(),
      theme: theme.name,
      themeId: theme.id,
      createdAt: Date.now(),
      totalRounds,
      roundSeconds: this.settings.roundSeconds,
      maxGuesses: this.settings.maxGuesses,
      roster,
      totals,
      rounds: [],
      usedWords: [],
      skippedWords: [], // 畫手沒聽過而換掉的題目
      memeWords: theme.mix === false, // 要懂梗的題庫
      wordList: words.map(w => ({
        word: w.word,
        alias: w.alias ?? [],
        near: w.near ?? [],
        about: w.about || '',
        draw: w.draw || '',
        group: w.group || '',
        submitted: Boolean(w.submitted),
        aiOnly: Boolean(w.aiOnly),
      })),
    };
    this.round = null;
    this.auto = null;
    this.autoPaused = false;
    this.pausedByNoHumans = false;
    this.pausedByHalt = false;
    this.waitingForPlayers = false;
    this.liveStroke = null;
    this.chatLog = [];
    this.chatEpoch = crypto.randomBytes(4).toString('hex');
    this.saveGame();

    console.log(`[比賽] 新比賽 ${this.game.id}｜主題「${this.game.theme}」｜共 ${totalRounds} 輪｜選手 ${roster.map(p => p.name).join('、')}`);
    this.newRoundInternal();
  }

  returnToLobby(actorId) {
    this.assertHost(actorId);
    this.closeMatch();
  }

  newRound(actorId, drawerId) {
    this.assertHost(actorId);
    this.newRoundInternal(drawerId);
  }

  newRoundInternal(forcedDrawerId) {
    if (!this.game) fail('請先開始一場新比賽');
    if (this.round?.phase === 'drawing') fail('本輪還在進行中');
    if (this.matchOver()) fail('本場比賽已結束，請開一場新比賽', 409);

    const no = this.game.rounds.length + 1;
    const eligibleDrawers = this.activePlayers();
    const poolDrawers = eligibleDrawers.length ? eligibleDrawers : this.getMatchPlayers();

    // 輪到「最久沒畫」的人：中途有人進出也不會跳過誰或讓同一人連畫
    const lastDrawn = new Map(this.game.rounds.map(r => [r.drawer, r.no]));
    const drawerObj = poolDrawers.find(p => p.id === forcedDrawerId)
      || poolDrawers.reduce((a, b) => ((lastDrawn.get(b.id) || 0) < (lastDrawn.get(a.id) || 0) ? b : a));

    this.liveStroke = null;
    this.waitingForPlayers = false;
    this.opIds.clear();
    this.round = {
      uid: crypto.randomBytes(4).toString('hex'),
      no,
      totalRounds: this.game.totalRounds,
      roundSeconds: this.game.roundSeconds,
      maxGuesses: this.game.maxGuesses,
      theme: this.game.theme,
      themeId: this.game.themeId,
      memeWords: this.game.memeWords,
      drawer: drawerObj.id,
      drawerName: drawerObj.name,
      candidates: [],
      notes: {},
      rerolls: 0, // 還能換幾次題
      picked: false, // 畫手自己選的題目（不是時間到自動選的）
      unknown: [], // 公布答案後表示沒聽過的人
      word: null,
      alias: [],
      phase: 'ready',
      createdAt: Date.now(),
      startAt: null,
      endAt: null,
      endedAt: null,
      totalsBefore: { ...this.game.totals },
      actions: [],
      events: [],
      guesses: Object.fromEntries(
        this.game.roster
          .filter(p => p.id !== drawerObj.id)
          .map(p => [p.id, { count: 0, rank: 0 }])
      ),
    };
    if (drawerObj.human) this.offerWords(MAX_REROLLS);
    this.saveRound();

    if (drawerObj.human) {
      this.schedule('auto-choose', this.chooseTime());
    } else {
      this.schedule('start', this.settings.readySeconds);
    }

    console.log(`[第 ${no} 輪] 準備中，畫手：${drawerObj.name}（${drawerObj.human ? '真人' : 'AI'}）`);
    this.emitBroadcast();
  }

  chooseWord(playerId, word) {
    if (!this.round || this.round.phase !== 'ready') fail('目前不在選題階段');
    if (playerId !== this.round.drawer) fail('你不是本輪畫手', 403);
    const p = this.getPlayerById(playerId);
    if (!p?.human) fail('AI 畫手會自動抽題', 403);
    if (!this.round.candidates.includes(word)) fail('請從候選題目中選擇一個');
    const entry = this.game.wordList.find(w => w.word === word);
    this.round.picked = true;
    if (this.round.memeWords) this.pool.vote(word, this.voterId(playerId), true); // 三題裡選了它，表示懂這個梗
    this.startRoundInternal(entry);
    return { ok: true, word };
  }

  forceStartRound(actorId) {
    this.assertHost(actorId);
    if (!this.round || this.round.phase !== 'ready') fail('目前沒有待開始的回合');
    const drawer = this.getPlayerById(this.round.drawer);
    if (drawer?.human) {
      const pick = this.round.candidates[0];
      const entry = this.game.wordList.find(w => w.word === pick);
      this.startRoundInternal(entry);
    } else {
      this.startRoundInternal();
    }
  }

  startRoundInternal(wordEntry) {
    if (!this.round || this.round.phase !== 'ready') return;
    let entry = wordEntry;
    if (!entry) {
      [entry] = this.pickWords(1, Boolean(this.getPlayerById(this.round.drawer)?.human));
      if (!entry) {
        this.auto = null;
        this.emitBroadcast();
        return;
      }
    }

    this.round.word = entry.word;
    this.round.alias = entry.alias ?? [];
    this.round.near = entry.near ?? [];
    this.round.about = entry.about || '';
    this.round.draw = entry.draw || '';
    this.round.phase = 'drawing';
    this.round.startAt = Date.now();
    this.round.endAt = this.round.startAt + this.round.roundSeconds * 1000;
    this.auto = null;
    this.liveStroke = null;

    this.game.usedWords.push(this.round.word);
    this.recentWords.push(this.round.word);
    if (this.recentWords.length > 2000) this.recentWords.splice(0, 1000);
    this.saveGame();
    this.addEvent({ type: 'start', player: this.round.drawer, roundNo: this.round.no });

    console.log(`[第 ${this.round.no} 輪] 正式開局！`);
    this.emitBroadcast();
    this.emit('round-start', { game: this.game, round: this.round });
  }

  endRound(actorId) {
    this.assertHost(actorId);
    this.endRoundInternal('host', true);
  }

  endRoundInternal(reason, scheduleNext = true) {
    if (!this.round || this.round.phase !== 'drawing') return;
    this.round.phase = 'ended';
    this.round.candidates = []; // 沒選到的題目之後還會出現，不跟著答案一起公布
    this.round.notes = {};
    this.round.endedAt = reason === 'time' ? this.round.endAt : Date.now();
    this.liveStroke = null;

    const scores = this.roundScores();
    this.addEvent({ type: 'end', reason, scores, word: this.round.word, roundNo: this.round.no });
    for (const [id, v] of Object.entries(scores)) {
      this.game.totals[id] = (this.game.totals[id] || 0) + v;
    }
    this.game.rounds.push({
      no: this.round.no,
      drawer: this.round.drawer,
      drawerName: this.round.drawerName,
      word: this.round.word,
      file: this.roundFile(this.round.no),
      scores,
    });
    this.saveRound();
    this.saveGame();

    if (scheduleNext && !this.matchOver()) {
      this.schedule('next', this.settings.breakSeconds);
    } else {
      this.auto = null;
    }

    console.log(`[第 ${this.round.no} 輪] 結束（${reason}），答案「${this.round.word}」`);
    this.emitBroadcast();
    this.emit('round-end', { game: this.game, round: this.round, reason });
  }

  toggleAutoPause(actorId, paused) {
    this.assertHost(actorId);
    this.pausedByNoHumans = false;
    this.pausedByHalt = false;
    if (paused) {
      this.autoPaused = true;
      this.auto = null;
    } else {
      this.resumeAuto();
    }
    this.emitBroadcast();
  }

  // ===== 計分、事件、猜詞、聊天 =====
  roundScores(r = this.round) {
    const s = Object.fromEntries((this.game?.roster || []).map(p => [p.id, 0]));
    if (!r) return s;
    for (const e of r.events) {
      if (e.type !== 'correct') continue;
      s[e.player] = (s[e.player] || 0) + e.points;
      s[r.drawer] = (s[r.drawer] || 0) + e.drawerPoints;
    }
    return s;
  }

  totalsNow() {
    if (!this.game) return {};
    if (!this.round || this.round.phase === 'ended') return { ...this.game.totals };
    const s = { ...this.round.totalsBefore };
    for (const [id, v] of Object.entries(this.roundScores())) {
      s[id] = (s[id] || 0) + v;
    }
    return s;
  }

  appendChatLog(entry) {
    const p = entry.player ? this.getPlayerById(entry.player) : null;
    const item = {
      ...entry,
      logId: this.chatSeq++,
      at: entry.at || Date.now(),
      roundNo: entry.roundNo ?? this.round?.no ?? 0,
      playerName: entry.playerName || p?.name || entry.player || '',
      playerColor: entry.playerColor || p?.color || '#5b5bf0',
    };
    this.chatLog.push(item);
    if (this.chatLog.length > 300) {
      this.chatLog.splice(0, this.chatLog.length - 300);
    }
    return item;
  }

  addEvent(e) {
    e.id = this.round.events.length + 1;
    e.at = Date.now();
    this.round.events.push(e);
    const logged = this.appendChatLog(e);
    this.saveRound(false); // 聊天密集時合併寫檔，開局與結束才立即落盤
    return logged;
  }

  // insider：知道答案的人（畫手、已猜對的人）說的話。還在猜的人隨口說到單字答案或別名
  // （例如答案「馬」時說「馬上」）不遮，否則星號反而會告訴大家答案是哪個字
  mask(text, { withCandidates = false, insider = false } = {}) {
    // 答案公布後就不用再遮了
    if (!this.round || this.round.phase === 'ended') return String(text);
    const words = [
      this.round.word,
      ...(this.round.alias || []),
      ...(withCandidates ? (this.round.candidates || []) : []),
    ]
      .filter(w => w && (insider || [...w].length > 1))
      .sort((a, b) => b.length - a.length);

    let out = String(text);
    for (const w of words) {
      // 字與字之間夾空白或標點（例如「珍 珠 奶 茶」）也算洩題
      const chars = [...w].filter(c => !/\s/.test(c)).map(c => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
      if (!chars.length) continue;
      out = out.replace(new RegExp(chars.join('[\\s\\p{P}\\p{S}]*'), 'giu'), '＊'.repeat(chars.length));
    }
    return out;
  }

  isCorrectAnswer(text) {
    const answers = new Set([this.round.word, ...(this.round.alias || [])].map(normalizeAnswer));
    if (guessForms(text).some(f => answers.has(f))) return true;
    // 梗的說法很多，猜「安妮亞的笑」不該比只猜「安妮亞」差：短短一句裡完整講出答案就算對
    const said = bareText(text);
    return this.round.memeWords && !/不是|不會|沒有/.test(said)
      && [...answers].some(a => a.length >= 3 && /\p{Script=Han}/u.test(a) && said.includes(a) && said.length <= a.length + 4);
  }

  isNearAnswer(text) {
    const near = (this.round.near || []).map(normalizeAnswer);
    const answers = [this.round.word, ...(this.round.alias || [])];
    return guessForms(text).some(f => near.includes(f) || isCloseGuess(f, answers));
  }

  // 記錄答對、給分，全員答對就結束本輪
  scoreCorrect(playerId, text) {
    const g = this.round.guesses[playerId];
    // 名次看答對事件數，不看目前名單，才不會因為有人離開而重複
    g.rank = this.round.events.filter(e => e.type === 'correct').length + 1;
    const points = GUESSER_POINTS[g.rank - 1] ?? 1;
    if (this.round.memeWords && this.humans.has(playerId)) this.pool.vote(this.round.word, this.voterId(playerId), true);
    this.addEvent({
      type: 'correct',
      player: playerId,
      text,
      rank: g.rank,
      points,
      drawerPoints: DRAWER_POINTS,
    });
    if (this.allGuessersCorrect()) {
      this.endRoundInternal('all', true);
    } else {
      this.hurryIfOnlyAiLeft();
      this.emitBroadcast();
    }
    return { correct: true, rank: g.rank, points, message: `猜對了！第 ${g.rank} 位答對，+${points} 分` };
  }

  guess(playerId, rawText) {
    if (!this.round || this.round.phase !== 'drawing') fail('目前不在作畫階段，無法猜題');
    if (playerId === this.round.drawer) fail('你是本輪畫手，不能猜題');

    if (!this.round.guesses[playerId]) {
      this.round.guesses[playerId] = { count: 0, rank: 0 };
    }
    const g = this.round.guesses[playerId];
    if (g.rank) fail('你已經猜對了，本輪不能再猜');

    const limit = this.round.maxGuesses;
    if (limit > 0 && g.count >= limit) fail('本輪猜題次數已用完');

    const text = String(rawText ?? '').trim().slice(0, 80);
    if (!text) fail('請輸入內容');

    g.count++;
    const left = limit > 0 ? limit - g.count : -1;

    if (this.isCorrectAnswer(text)) return this.scoreCorrect(playerId, text);

    const close = this.isNearAnswer(text);
    const shown = this.mask(text);
    this.addEvent({ type: 'guess', player: playerId, text: shown });
    this.emitBroadcast();

    let msg = close ? '很接近了！再調整一下字詞～' : '';
    if (limit > 0 && left === 0) msg = '不對喔，本輪猜題次數已用完';
    else if (limit > 0 && !close) msg = `不對喔，還剩 ${left} 次機會`;
    return { correct: false, close, guessesLeft: left, message: msg };
  }

  say(playerId, rawText) {
    const text = String(rawText ?? '').trim().slice(0, 80);
    if (!text) fail('發言內容不能為空');
    const isDrawer = playerId === this.round?.drawer;
    const insider = isDrawer || Boolean(this.round?.guesses[playerId]?.rank);
    const shown = this.round ? this.mask(text, { withCandidates: isDrawer, insider }) : text;
    const entry = this.round
      ? this.addEvent({ type: 'say', player: playerId, text: shown })
      : this.appendChatLog({ type: 'say', player: playerId, text: shown });
    this.emitBroadcast();
    if (this.round?.phase !== 'drawing' && this.humans.has(playerId)) this.emit('idle-chat', entry);
    return { ok: true, text: shown };
  }

  // 合併聊天與猜題：作畫期間未答對的猜手打字會自動判題（答對即加分，未答對則當一般聊天與氣泡發言）
  chatOrGuess(playerId, rawText) {
    const text = String(rawText ?? '').trim().slice(0, 80);
    if (!text) fail('請輸入內容');

    // 按鈕連點送出同一句只算一次；連續搶答不擋，真的洗版才擋（並且告訴他）
    const nowMs = Date.now();
    const last = this.chatTimes.get(playerId) || { text: '', at: [] };
    if (text === last.text && nowMs - last.at.at(-1) < 400) return { throttled: true };
    const recent = last.at.filter(t => nowMs - t < CHAT_WINDOW_MS);
    if (recent.length >= CHAT_WINDOW_MAX) fail('打太快了，休息一下再送～', 429);
    this.chatTimes.set(playerId, { text, at: [...recent, nowMs] });

    if (this.round && this.round.phase === 'drawing' && playerId !== this.round.drawer) {
      if (!this.round.guesses[playerId]) {
        this.round.guesses[playerId] = { count: 0, rank: 0 };
      }
      const g = this.round.guesses[playerId];
      if (!g.rank) {
        if (this.isCorrectAnswer(text)) {
          g.count++;
          return this.scoreCorrect(playerId, text);
        }
        // 未猜中：直接當一般聊天送出（同時顯示頭像氣泡，且自動防劇透打碼）
        g.count++;
        const close = this.isNearAnswer(text);
        const shown = this.mask(text);
        this.addEvent({ type: 'say', player: playerId, text: shown });
        this.emitBroadcast();
        return { correct: false, close };
      }
    }

    // 畫手、已答對者或非作畫階段（包含大廳）：直接聊天
    return this.say(playerId, text);
  }

  // ===== 繪圖動作處理 =====
  cleanPoint(p) {
    if (!Array.isArray(p) || !Number.isFinite(+p[0]) || !Number.isFinite(+p[1])) {
      fail('座標格式應為 [x, y]');
    }
    return [
      Math.round(clamp(+p[0], 0, CANVAS_W) * 10) / 10,
      Math.round(clamp(+p[1], 0, CANVAS_H) * 10) / 10,
    ];
  }

  cleanAction(a) {
    const tool = a?.tool;
    const clientOpId = typeof a?.clientOpId === 'string' ? a.clientOpId.slice(0, 48) : undefined;
    const withOp = obj => (clientOpId ? { ...obj, clientOpId } : obj);

    if (tool === 'undo' || tool === 'clear') return withOp({ tool });
    if (tool === 'fill') {
      const color = (a.color ?? '#000000').toLowerCase();
      if (!isHex(color)) fail(`顏色格式應為 #rrggbb：${color}`);
      return withOp({ tool, color, at: this.cleanPoint(a.at) });
    }
    if (['line', 'rect', 'rect_fill', 'circle', 'circle_fill'].includes(tool)) {
      const color = (a.color ?? '#000000').toLowerCase();
      if (!isHex(color)) fail(`顏色格式應為 #rrggbb：${color}`);
      const size = clamp(Math.round(+a.size || 6), 1, 48);
      return withOp({
        tool,
        color,
        size,
        from: this.cleanPoint(a.from),
        to: this.cleanPoint(a.to),
      });
    }
    if (tool === 'pen' || tool === 'eraser') {
      if (!Array.isArray(a.points) || !a.points.length) fail('points 不能為空');
      const pts = a.points.slice(0, 2000).map(pt => this.cleanPoint(pt));
      const color = tool === 'eraser' ? '#ffffff' : (a.color ?? '#000000').toLowerCase();
      if (!isHex(color)) fail(`顏色格式應為 #rrggbb：${color}`);
      const size = clamp(Math.round(+a.size || (tool === 'eraser' ? 20 : 6)), 1, 48);
      return withOp({ tool, color, size, points: pts });
    }
    fail(`不支援的工具：${tool}`);
  }

  actionDuration(action) {
    if (action.tool === 'fill') return 260;
    if (['line', 'rect', 'rect_fill', 'circle', 'circle_fill'].includes(action.tool)) return 260;
    if (!action.points) return 180;
    let dist = 0;
    for (let i = 1; i < action.points.length; i++) {
      dist += Math.hypot(
        action.points[i][0] - action.points[i - 1][0],
        action.points[i][1] - action.points[i - 1][1]
      );
    }
    return dist ? Math.max(60, Math.round((dist / DRAW_SPEED) * 1000)) : 80;
  }

  // stroke 可為 null（取消）、完整筆畫，或只帶新增點的 { sid, at, append }
  updateLiveStroke(playerId, stroke) {
    if (!this.round || this.round.phase !== 'drawing' || playerId !== this.round.drawer) return;
    if (!stroke) {
      this.liveStroke = null;
    } else {
      try {
        if (Array.isArray(stroke.append)) {
          const cur = this.liveStroke;
          if (!cur?.points || cur.sid !== stroke.sid || cur.points.length !== stroke.at) return;
          const append = stroke.append.slice(0, 2000 - cur.points.length).map(pt => this.cleanPoint(pt));
          if (!append.length) return;
          cur.points.push(...append);
          this.emit('live-stroke', { drawer: playerId, stroke: cur, patch: { sid: cur.sid, at: stroke.at, append } });
          return;
        }
        this.liveStroke = this.cleanAction(stroke);
        if (typeof stroke.sid === 'string') this.liveStroke.sid = stroke.sid.slice(0, 48);
      } catch {
        return;
      }
    }
    this.emit('live-stroke', { drawer: playerId, stroke: this.liveStroke });
  }

  draw(playerId, actions) {
    if (!this.round || this.round.phase !== 'drawing') fail('目前不在作畫階段');
    if (playerId !== this.round.drawer) fail('你不是本輪畫手', 403);
    if (!Array.isArray(actions) || !actions.length) fail('筆畫清單不能為空');
    const onlyEdits = actions.every(a => a?.tool === 'undo' || a?.tool === 'clear');
    if (this.round.actions.length >= MAX_ACTIONS + (onlyEdits ? 200 : 0)) fail(`本輪筆畫數已達上限（${MAX_ACTIONS} 筆）`);

    const player = this.getPlayerById(playerId);
    const isHuman = Boolean(player?.human);
    // 斷線重連後前端會補送未確認的筆畫，已收過的直接略過
    const fresh = actions.slice(0, 60).filter(a => !(a?.clientOpId && this.opIds.has(String(a.clientOpId).slice(0, 48))));
    const cleaned = fresh.map(a => this.cleanAction(a));
    for (const a of cleaned) if (a.clientOpId) this.opIds.add(a.clientOpId);
    const now = Date.now();
    const prevEnd = this.round.actions.at(-1)?.end ?? this.round.startAt;
    let next = Math.max(now, prevEnd);

    const added = cleaned.map((act, i) => {
      const dur = isHuman
        ? Math.min(Math.max(0, +fresh[i].duration || 0), this.round.roundSeconds * 1000)
        : this.actionDuration(act);
      const start = isHuman ? Math.max(prevEnd, now - dur) : next;
      const end = isHuman ? now : start + dur;
      next = end;
      return { id: this.round.actions.length + i + 1, ...act, start, end };
    });

    if (added.length) {
      this.round.actions.push(...added);
      if (isHuman) this.liveStroke = null;
      this.saveRound(false);
      this.emit('actions-added', { actions: added, drawer: playerId, roundUid: this.round.uid });
    }
    return {
      ok: true,
      accepted: added.length,
      actions: added,
      finishInSeconds: secs(Math.max(0, next - now)),
      timeLeft: secs(Math.max(0, this.round.endAt - now)),
    };
  }

  // ===== 每 100ms 心跳檢查倒數、自動流程與離線清理 =====
  tick() {
    const now = Date.now();
    if (!this._lastPruneAt || now - this._lastPruneAt >= 1000) {
      this._lastPruneAt = now;
      this.pruneOfflineHumans(now);
      if (this.ensureHost()) this.emitBroadcast();
      this.checkDrawerAway(now);
      if (this.waitingForPlayers && this.game && this.activePlayers().length >= 2) {
        this.waitingForPlayers = false;
        this.schedule('next', 3);
        this.emitBroadcast();
      }
    }
    if (this.round?.phase === 'drawing' && now >= this.round.endAt) {
      this.endRoundInternal('time', true);
    }
    if (this.auto && now >= this.auto.at) {
      const { action } = this.auto;
      this.auto = null;
      try {
        if (action === 'next') this.nextRoundOrWait();
        else if (action === 'start') this.startRoundInternal();
        else if (action === 'auto-choose' && this.round?.phase === 'ready') {
          if (!this.humans.get(this.round.drawer)?.connected) return this.handleDrawerGone();
          const pick = this.round.candidates[0];
          const entry = this.game.wordList.find(w => w.word === pick);
          this.startRoundInternal(entry);
        }
      } catch (err) {
        console.warn('[自動流程跳過]', err.message);
      }
    }
  }

  checkDrawerAway(now) {
    if (!['ready', 'drawing'].includes(this.round?.phase) || this.onlineHumanCount() === 0) return;
    if (!this.game.roster.find(p => p.id === this.round.drawer)?.human) return;
    const d = this.humans.get(this.round.drawer);
    if (d && (d.connected || now - (d.offlineSince || 0) < DRAWER_AWAY_MS)) return;
    console.log(`[第 ${this.round.no} 輪] 畫手離線過久，自動換下一位`);
    this.handleDrawerGone();
  }

  // ===== 序列化狀態給各客戶端（自動隱藏猜手不該看到的答案） =====
  roundViewFor(viewerId, actionsFrom = 0) {
    if (!this.round) return null;
    const hidden = viewerId !== this.round.drawer && this.round.phase !== 'ended';
    return {
      ...(hidden ? hideAnswer(this.round) : this.round),
      actions: this.round.actions.slice(actionsFrom),
      events: this.round.events
        .filter(e => CLIENT_EVENT_TYPES.has(e.type))
        .map(e => (e.type === 'correct' ? { ...e, text: undefined } : e)),
      wordLength: answerLength(this.round.word),
    };
  }

  // 前端目前已同步到哪裡；下次只送之後新增的部分
  syncCursor() {
    return {
      round: this.round?.uid || '',
      actions: this.round?.actions.length || 0,
      epoch: this.chatEpoch,
      chat: this.chatSeq - 1,
      statics: this.staticVer,
    };
  }

  // cursor 為 null 時送完整狀態；有 cursor 時，筆畫、聊天、題庫與回放清單只送新增的部分
  stateForClient(viewerId, cursor = null, { live = false } = {}) {
    const players = this.getMatchPlayers();
    const sameRound = Boolean(cursor && this.round && cursor.round === this.round.uid);
    const actionsFrom = sameRound ? clamp(Math.floor(+cursor.actions) || 0, 0, this.round.actions.length) : 0;
    const chatFrom = cursor?.epoch === this.chatEpoch ? clamp(Math.floor(+cursor.chat) || 0, 0, this.chatSeq - 1) : 0;
    const chatNew = chatFrom ? this.chatLog.filter(e => e.logId > chatFrom) : this.chatLog;
    const sendStatics = cursor?.statics !== this.staticVer;
    const me = this.humans.get(viewerId);
    return {
      serverNow: Date.now(),
      cursor: this.syncCursor(),
      actionsFrom,
      chatFrom,
      you: viewerId || null,
      isHost: Boolean(me?.isHost),
      isAdmin: Boolean(me?.isAdmin),
      adminPasswordEnabled: Boolean(this.adminPasscode),
      aiHalted: this.aiHalted,
      phase: this.round ? this.round.phase : 'lobby',
      config: {
        width: CANVAS_W,
        height: CANVAS_H,
        drawSpeed: DRAW_SPEED,
        roundSeconds: this.game?.roundSeconds ?? this.settings.roundSeconds,
        totalRounds: this.game?.totalRounds ?? this.effectiveTotalRounds(players.length),
        maxGuesses: this.game?.maxGuesses ?? this.settings.maxGuesses,
      },
      settings: {
        themeId: this.settings.themeId,
        customThemeName: this.settings.customThemeName,
        customWordsCount: this.settings.customWords.length,
        roundSeconds: this.settings.roundSeconds,
        totalRounds: this.settings.totalRounds,
        maxGuesses: this.settings.maxGuesses,
        aiLevel: this.settings.aiLevel,
      },
      providers: this.providerStatus,
      selectedBots: this.selectedBots,
      ...(sendStatics
        ? {
            personas: this.personas,
            themes: [...this.themes.values()].map(t => {
              const words = this.playableWords(t);
              return { id: t.id, name: t.name, description: t.description, count: words.length, submitted: words.filter(w => w.submitted).length, aiOnly: words.filter(w => w.aiOnly).length };
            }),
            myWords: me ? this.pool.mine(this.voterId(viewerId)) : [], // 只給投稿者自己
            replays: this.historyGames,
          }
        : {}),
      players,
      game: this.game
        ? {
            id: this.game.id,
            theme: this.game.theme,
            totals: this.game.totals,
            totalRounds: this.game.totalRounds,
            matchOver: this.matchOver(),
            rounds: this.game.rounds.map(r => ({ ...r, url: `/logs/${this.game.id}/${r.file}` })),
          }
        : null,
      round: this.roundViewFor(viewerId, actionsFrom),
      chatLog: chatNew.map(e => (e.type === 'correct' ? { ...e, text: undefined } : e)),
      ...(live || !sameRound ? { liveStroke: this.liveStroke } : {}),
      auto: this.auto,
      autoPaused: this.autoPaused,
      waitingForPlayers: this.waitingForPlayers,
    };
  }

  emitBroadcast() {
    this.emit('broadcast');
  }
}
