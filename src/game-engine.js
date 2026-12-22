// 多人你畫我猜遊戲引擎（純繁體中文、大廳管理、計分、打碼、回放日誌）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { CANVAS_W, CANVAS_H } from './canvas-render.js';

const DRAW_SPEED = 400; // AI 畫筆與橡皮擦：每秒畫布像素數
const GUESSER_POINTS = [5, 4, 3, 2, 1];
const DRAWER_POINTS = 1;

const AVATAR_COLORS = [
  '#e84393', '#5b5bf0', '#0ea5e9', '#10b981', '#f59e0b',
  '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316',
];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isHex = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const secs = ms => Math.round(ms / 100) / 10;
const shuffle = arr => arr.map(v => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map(v => v[1]);

// 純繁體中文正規化：去除空白、標點符號與常見繁體量詞前綴（不做簡繁轉換）
export function normalizeAnswer(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .replace(/^(一隻|一頭|一條|一匹|一個|一顆|一杯|一碗|一盤|一張|一把|一輛|一台|一座|是)/, '');
}

// Gartic 風格「很接近了！」判斷（僅私密提示答題者本人，不洩露答案）
export function isCloseGuess(inputNorm, candidates) {
  if (!inputNorm || [...inputNorm].length < 2) return false;
  const inChars = [...inputNorm];
  for (const raw of candidates) {
    const target = normalizeAnswer(raw);
    if (!target || target === inputNorm) continue;
    const tChars = [...target];
    if (tChars.length < 2) continue;
    if (tChars.length >= 3 && inChars.length >= 2 && (target.includes(inputNorm) || inputNorm.includes(target))) {
      return true;
    }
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

export function parseCustomWordsText(rawText) {
  const list = [];
  const seen = new Set();
  for (const line of String(rawText ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // 支援格式：「題目」或「題目:別名1,別名2」或「題目：別名1、別名2」
    const match = trimmed.match(/^([^:：]+)(?:[:：](.+))?$/);
    if (!match) continue;
    const word = match[1].trim().slice(0, 24);
    if (!word || seen.has(word)) continue;
    seen.add(word);
    const alias = match[2]
      ? match[2].split(/[,，、/]/).map(s => s.trim().slice(0, 24)).filter(Boolean)
      : [];
    list.push({ word, alias });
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
    this.lastChatAt = new Map(); // playerId -> timestamp（防連點洗版）
    this._saveRoundTimer = null;
    this._noHumanTimer = null; // 全員離線寬限計時器（35 秒後才自動暫停）
    this.pausedByNoHumans = false;
    this.historyGames = this.scanRecentReplays();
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
            words: data.words.map(w => ({ word: String(w.word).trim(), alias: Array.isArray(w.alias) ? w.alias : [] })),
          });
        }
      } catch (err) {
        console.error(`載入題庫失敗 ${file}:`, err.message);
      }
    }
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
          list.push({
            id: g.id,
            theme: g.theme,
            createdAt: g.createdAt,
            rounds: g.rounds.map(r => ({ ...r, url: `/logs/${g.id}/${r.file}` })),
          });
        }
      } catch { /* ignore */ }
    }
    return list;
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

    // 1. 優先以舊 token 重連
    if (token && this.tokenToHumanId.has(token)) {
      const existing = this.humans.get(this.tokenToHumanId.get(token));
      if (existing) {
        if (cleanName) existing.name = cleanName;
        if (isHex(color)) existing.color = color;
        if (cleanClientId) {
          if (existing.clientId && existing.clientId !== cleanClientId) {
            this.clientIdToHumanId.delete(existing.clientId);
          }
          existing.clientId = cleanClientId;
          this.clientIdToHumanId.set(cleanClientId, existing.id);
        }
        existing.lastSeen = Date.now();
        if (!existing.connected) existing.offlineSince = Date.now();
        this.emitBroadcast();
        return existing;
      }
    }

    // 2. 同一個瀏覽器（相同 clientId）重新進入：一律沿用原本那一位，絕不複製出分身！
    if (cleanClientId && this.clientIdToHumanId.has(cleanClientId)) {
      const existing = this.humans.get(this.clientIdToHumanId.get(cleanClientId));
      if (existing) {
        this.tokenToHumanId.delete(existing.token);
        const freshToken = crypto.randomBytes(16).toString('hex');
        existing.token = freshToken;
        if (cleanName) existing.name = cleanName;
        if (isHex(color)) existing.color = color;
        existing.lastSeen = Date.now();
        if (!existing.connected) existing.offlineSince = Date.now();
        this.tokenToHumanId.set(freshToken, existing.id);
        this.emitBroadcast();
        return existing;
      }
    }

    if (!cleanName) fail('請輸入暱稱');

    // 3. 若有同名且目前「已離線」的玩家，直接接手原位置並換發新 token
    for (const old of this.humans.values()) {
      if (!old.connected && old.name === cleanName) {
        this.tokenToHumanId.delete(old.token);
        if (old.clientId) this.clientIdToHumanId.delete(old.clientId);
        const freshToken = crypto.randomBytes(16).toString('hex');
        old.token = freshToken;
        old.clientId = cleanClientId || old.clientId || '';
        if (old.clientId) this.clientIdToHumanId.set(old.clientId, old.id);
        if (isHex(color)) old.color = color;
        old.lastSeen = Date.now();
        old.offlineSince = Date.now();
        this.tokenToHumanId.set(freshToken, old.id);
        this.emitBroadcast();
        return old;
      }
    }

    // 4. 避免兩位同時在線的不同真人撞名：若已存在在線同名玩家，自動加上編號（例如 小明(2)）
    let finalName = cleanName;
    const onlineNames = new Set([...this.humans.values()].filter(h => h.connected).map(h => h.name));
    if (onlineNames.has(finalName)) {
      let suffix = 2;
      while (onlineNames.has(`${cleanName.slice(0, 11)}(${suffix})`)) suffix++;
      finalName = `${cleanName.slice(0, 11)}(${suffix})`;
    }

    const id = 'h_' + crypto.randomBytes(4).toString('hex');
    const newToken = crypto.randomBytes(16).toString('hex');
    const chosenColor = isHex(color)
      ? color
      : AVATAR_COLORS[this.humans.size % AVATAR_COLORS.length];

    // 重要：剛透過 HTTP /api/join 建立時先標為 connected=false，等 WebSocket 實際連上才變 true，
    // 徹底杜絕沒連上 WS 的幽靈玩家卡在在線名單！
    const player = {
      id,
      name: finalName,
      color: chosenColor,
      token: newToken,
      clientId: cleanClientId,
      connected: false,
      hasConnectedWs: false,
      offlineSince: Date.now(),
      lastSeen: Date.now(),
      isHost: false,
      isAdmin: false,
      human: true,
    };

    this.humans.set(id, player);
    this.tokenToHumanId.set(newToken, id);
    if (cleanClientId) this.clientIdToHumanId.set(cleanClientId, id);
    this.ensureHost();

    // 若比賽已經在進行中，中途加入的真人立即加入名單並可以猜題（確保不重複塞入同 ID）
    if (this.game && !this.matchOver() && !this.game.roster.some(p => p.id === player.id)) {
      const entry = {
        id: player.id,
        name: player.name,
        color: player.color,
        human: true,
        isHost: player.isHost,
        model: player.isHost ? '房主' : '真人玩家',
      };
      this.game.roster.push(entry);
      this.game.totals[player.id] = this.game.totals[player.id] ?? 0;
      if (this.round && this.round.phase !== 'ended') {
        this.round.totalsBefore[player.id] = this.round.totalsBefore[player.id] ?? 0;
        if (this.round.drawer !== player.id && !this.round.guesses[player.id]) {
          this.round.guesses[player.id] = { count: 0, rank: 0 };
        }
      }
    }

    this.emitBroadcast();
    return player;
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
        existing.connected = true;
        this.emitBroadcast();
        return existing;
      }
    }

    const cleanName = String(name ?? '').trim().slice(0, 14) || 'Muse';
    // 同名外部 Agent 重新呼叫 join 時沿用同一位，避免重複分身
    for (const a of this.externalAgents.values()) {
      if (a.name === cleanName) {
        a.lastSeen = Date.now();
        a.connected = true;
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
      connected: true,
      lastSeen: Date.now(),
    };

    this.externalAgents.set(id, agent);
    this.tokenToAgentId.set(newToken, id);

    if (this.game && !this.matchOver()) {
      this.game.roster.push({
        id: agent.id,
        name: agent.name,
        color: agent.color,
        human: false,
        externalAgent: true,
        model: agent.model,
        nickname: agent.nickname,
        style: agent.style,
        configured: true,
      });
      this.game.totals[agent.id] = 0;
      if (this.round && this.round.phase !== 'ended' && this.round.drawer !== agent.id) {
        this.round.totalsBefore[agent.id] = 0;
        this.round.guesses[agent.id] = { count: 0, rank: 0 };
      }
    }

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
      hint: r.word && r.phase !== 'ready' ? `${[...r.word].length} 個字` : null,
      hasInk: hasInkFn ? hasInkFn(r.actions, now) : Boolean(r.actions?.length),
    };

    if (isDrawer) {
      if (r.phase === 'drawing') {
        s.word = r.word;
        s.drawQueueSeconds = secs(Math.max(0, (r.actions.at(-1)?.end ?? now) - now));
      }
    } else {
      const g = r.guesses[playerId] || { count: 0, rank: 0 };
      s.maxGuesses = r.maxGuesses;
      s.guessesLeft = r.maxGuesses === 0 ? 99 : Math.max(0, r.maxGuesses - g.count);
      s.youGuessedRight = Boolean(g.rank);
    }

    if (r.phase === 'ended') s.word = r.word;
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
        ? `你是畫手！題目是「${r.word}」，請用 POST /api/draw 提交筆畫（嚴禁寫字）`
        : '你是猜手！等 hasInk=true 時下載 GET /api/canvas.png 看圖，再用 POST /api/guess 猜繁體中文答案',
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
      const onlineHumans = [...this.humans.values()].filter(x => x.connected).length;
      if (onlineHumans === 0 && (this.game || this.round)) {
        this.autoPaused = true;
        this.pausedByNoHumans = true;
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
      this.autoPaused = false;
      if (!this.auto && this.round?.phase === 'ended' && !this.matchOver()) {
        this.schedule('next', this.settings.breakSeconds);
      } else if (!this.auto && this.round?.phase === 'ready') {
        const d = this.getPlayerById(this.round.drawer);
        this.schedule(d?.human ? 'auto-choose' : 'start', d?.human ? this.settings.chooseSeconds : this.settings.readySeconds);
      }
      console.log('[防燒額度保護] 真人已重連，自動恢復先前的流程');
    }
  }

  setHumanConnected(playerId, connected) {
    const h = this.humans.get(playerId);
    if (!h) return;
    h.connected = connected;
    if (connected) h.hasConnectedWs = true;
    h.offlineSince = connected ? null : Date.now();
    h.lastSeen = Date.now();
    this.ensureHost();

    // 防燒額度保護：無在線真人時給予 35 秒寬限期（切分頁／手機切 App 不會立刻暫停）
    const onlineHumans = [...this.humans.values()].filter(x => x.connected).length;
    if (onlineHumans === 0 && (this.game || this.round)) {
      this.scheduleNoHumanGracePause();
    } else if (onlineHumans > 0) {
      this.cancelNoHumanGracePause();
      if (!connected) {
        this.checkRoundCompletionAfterPlayerChange(playerId, false);
      }
    }

    this.emitBroadcast();
  }

  deleteHumanRecord(id) {
    const h = this.humans.get(id);
    if (!h) return;
    this.tokenToHumanId.delete(h.token);
    if (h.clientId && this.clientIdToHumanId.get(h.clientId) === id) {
      this.clientIdToHumanId.delete(h.clientId);
    }
    this.humans.delete(id);
  }

  pruneOfflineHumans(now = Date.now()) {
    // 延長保留時間（大廳 60 秒、比賽中 5 分鐘）；剛 /api/join 尚未連上 WS 給予 45 秒握手寬限（相容較慢行動網路）
    const maxOfflineMs = this.game ? 300_000 : 60_000;
    let changed = false;
    for (const [id, h] of this.humans.entries()) {
      const limit = h.hasConnectedWs ? maxOfflineMs : 45_000;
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
    if (changed) {
      this.ensureHost();
      this.emitBroadcast();
    }
  }

  leaveHuman(playerId) {
    const h = this.humans.get(playerId);
    if (!h) return;
    this.deleteHumanRecord(playerId);
    this.ensureHost();

    const onlineHumans = [...this.humans.values()].filter(x => x.connected).length;
    if (onlineHumans === 0 && (this.game || this.round)) {
      this.scheduleNoHumanGracePause();
    } else {
      this.checkRoundCompletionAfterPlayerChange(playerId, true);
    }

    this.emitBroadcast();
  }

  checkRoundCompletionAfterPlayerChange(playerId, explicitLeave) {
    if (!this.round) return;
    if (explicitLeave && this.round.drawer === playerId) {
      if (this.round.phase === 'drawing') {
        this.endRoundInternal('host', true);
      } else if (this.round.phase === 'ready') {
        this.round = null;
        this.auto = null;
        if (this.game && !this.matchOver() && this.getMatchPlayers().filter(p => p.connected !== false).length >= 2) {
          this.newRoundInternal();
        }
      }
      return;
    }
    if (this.round.phase === 'drawing' && playerId !== this.round.drawer) {
      const activeGuessers = this.getMatchPlayers()
        .filter(p => p.id !== this.round.drawer && (p.human || p.externalAgent ? p.connected : p.configured));
      if (activeGuessers.length > 0 && activeGuessers.every(p => this.round.guesses[p.id]?.rank > 0)) {
        this.endRoundInternal('all', true);
      }
    }
  }

  ensureHost() {
    const onlineHumans = [...this.humans.values()].filter(h => h.connected);
    const currentHost = [...this.humans.values()].find(h => h.isHost);
    if (currentHost && currentHost.connected) return;
    // 若房主不在線，過渡期由目前在線第一位接手
    if (onlineHumans.length > 0) {
      for (const h of this.humans.values()) h.isHost = false;
      onlineHumans[0].isHost = true;
    }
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
      this.emit('stop-bots');
    } else {
      fail('找不到目標玩家');
    }

    if (this.game) {
      this.game.roster = this.game.roster.filter(p => p.id !== targetId);
    }
    if (this.round) {
      if (this.round.guesses) delete this.round.guesses[targetId];
      // 若被踢出的是當前畫手，立刻安全結束本輪以免卡死
      if (this.round.drawer === targetId) {
        if (this.round.phase === 'drawing') {
          this.endRoundInternal('host', true);
        } else if (this.round.phase === 'ready') {
          this.round = null;
          this.auto = null;
          if (!this.matchOver() && this.game && this.game.roster.length >= 2) {
            this.newRoundInternal();
          }
        }
      }
    }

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
      this.autoPaused = true;
      this.auto = null;
      this.emit('stop-bots');
      console.log('[管理員] 已啟動 AI 緊急煞車並暫停自動流程');
    } else {
      console.log('[管理員] 已解除 AI 煞車');
    }
    this.emitBroadcast();
  }

  adminClearBots(actorId) {
    this.assertAdmin(actorId);
    this.emit('stop-bots');
    this.selectedBots = [];
    this.emitBroadcast();
  }

  purgeOfflineHumansNow() {
    for (const [id, h] of this.humans.entries()) {
      if (!h.connected) {
        this.deleteHumanRecord(id);
      }
    }
    this.ensureHost();
  }

  adminResetLobby(actorId) {
    this.assertAdmin(actorId);
    this.emit('stop-bots');
    if (this.round?.phase === 'drawing') {
      this.endRoundInternal('host', false);
    }
    this.game = null;
    this.round = null;
    this.auto = null;
    this.autoPaused = false;
    this.liveStroke = null;
    this.purgeOfflineHumansNow();
    this.historyGames = this.scanRecentReplays();
    console.log('[管理員] 已強制停止 AI 並重置回大廳');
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
    this.emitBroadcast();
  }

  // ===== 大廳設定 =====
  updateSettings(actorId, patch) {
    this.assertHost(actorId);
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
    const used = new Set(this.game.usedWords);
    return this.game.wordList.filter(w => !used.has(w.word));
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
    fs.mkdirSync(this.gameDir(), { recursive: true });
    const toSave = {
      id: this.game.id,
      theme: this.game.theme,
      themeId: this.game.themeId,
      createdAt: this.game.createdAt,
      totalRounds: this.game.totalRounds,
      totals: this.game.totals,
      roster: this.game.roster,
      rounds: this.game.rounds,
      usedWords: this.game.usedWords,
    };
    fs.writeFileSync(path.join(this.gameDir(), 'game.json'), JSON.stringify(toSave, null, 2));
  }

  saveRound(immediate = true) {
    if (!this.game || !this.round) return;
    const writeNow = () => {
      this._saveRoundTimer = null;
      if (!this.game || !this.round) return;
      try {
        fs.mkdirSync(this.gameDir(), { recursive: true });
        const payload = {
          ...this.round,
          players: this.getMatchPlayers(),
        };
        fs.writeFileSync(path.join(this.gameDir(), this.roundFile(this.round.no)), JSON.stringify(payload));
      } catch (err) {
        console.error('[寫入回合日誌失敗]', err.message);
      }
    };
    if (immediate) {
      if (this._saveRoundTimer) clearTimeout(this._saveRoundTimer);
      writeNow();
    } else if (!this._saveRoundTimer) {
      this._saveRoundTimer = setTimeout(writeNow, 1000);
    }
  }

  schedule(action, seconds) {
    this.auto = this.autoPaused ? null : { action, at: Date.now() + seconds * 1000 };
  }

  startMatch(actorId) {
    this.assertHost(actorId);
    if (this.round?.phase === 'drawing') fail('本輪還在進行中，請先結束本輪');

    const roster = this.getLobbyPlayers().filter(p => p.human ? p.connected : p.configured);
    if (roster.length < 2) fail('至少需要 2 位參賽者（真人或已啟用的 AI）才能開局');

    const theme = this.getActiveTheme();
    if (!theme || theme.words.length < 3) {
      fail(this.settings.themeId === 'custom'
        ? '自訂題庫至少需要 3 個題目才能開局'
        : '題庫題目數量不足');
    }

    const totalRounds = Math.min(this.effectiveTotalRounds(roster.length), theme.words.length);
    const totals = Object.fromEntries(roster.map(p => [p.id, 0]));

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
      wordList: theme.words.map(w => ({ word: w.word, alias: w.alias ?? [] })),
    };
    this.round = null;
    this.auto = null;
    this.autoPaused = false;
    this.liveStroke = null;
    this.chatLog = [];
    this.saveGame();

    console.log(`[比賽] 新比賽 ${this.game.id}｜主題「${this.game.theme}」｜共 ${totalRounds} 輪｜選手 ${roster.map(p => p.name).join('、')}`);
    this.newRoundInternal();
  }

  returnToLobby(actorId) {
    this.assertHost(actorId);
    this.emit('stop-bots');
    if (this.round?.phase === 'drawing') {
      this.endRoundInternal('host', false);
    }
    this.game = null;
    this.round = null;
    this.auto = null;
    this.autoPaused = false;
    this.liveStroke = null;
    this.purgeOfflineHumansNow();
    this.historyGames = this.scanRecentReplays();
    this.emitBroadcast();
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
    const eligibleDrawers = this.getMatchPlayers().filter(p => p.human ? p.connected : p.configured);
    const poolDrawers = eligibleDrawers.length ? eligibleDrawers : this.game.roster;

    let drawerObj = forcedDrawerId ? poolDrawers.find(p => p.id === forcedDrawerId) : null;
    if (!drawerObj) {
      drawerObj = poolDrawers[(no - 1) % poolDrawers.length];
    }

    const candidates = drawerObj.human
      ? shuffle(this.wordPool()).slice(0, 3).map(w => w.word)
      : [];

    this.liveStroke = null;
    this.round = {
      no,
      totalRounds: this.game.totalRounds,
      roundSeconds: this.game.roundSeconds,
      maxGuesses: this.game.maxGuesses,
      theme: this.game.theme,
      drawer: drawerObj.id,
      candidates,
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
    this.saveRound();

    if (drawerObj.human) {
      this.schedule('auto-choose', this.settings.chooseSeconds);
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
      const pool = this.wordPool();
      if (!pool.length) {
        this.auto = null;
        this.emitBroadcast();
        return;
      }
      entry = pool[crypto.randomInt(pool.length)];
    }

    this.round.word = entry.word;
    this.round.alias = entry.alias ?? [];
    this.round.phase = 'drawing';
    this.round.startAt = Date.now();
    this.round.endAt = this.round.startAt + this.round.roundSeconds * 1000;
    this.auto = null;
    this.liveStroke = null;

    this.game.usedWords.push(this.round.word);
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
      word: this.round.word,
      file: this.roundFile(this.round.no),
      scores,
    });
    this.saveRound();
    this.saveGame();
    this.historyGames = this.scanRecentReplays();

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
    this.autoPaused = Boolean(paused);
    this.pausedByNoHumans = false;
    if (this.autoPaused) {
      this.auto = null;
    } else if (!this.auto && this.round?.phase === 'ended' && !this.matchOver()) {
      this.schedule('next', this.settings.breakSeconds);
    } else if (!this.auto && this.round?.phase === 'ready') {
      const d = this.getPlayerById(this.round.drawer);
      this.schedule(d?.human ? 'auto-choose' : 'start', d?.human ? this.settings.chooseSeconds : this.settings.readySeconds);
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
    this.appendChatLog(e);
    this.saveRound();
    return e;
  }

  mask(text, withCandidates = false) {
    if (!this.round) return String(text);
    const words = [
      this.round.word,
      ...(this.round.alias || []),
      ...(withCandidates ? (this.round.candidates || []) : []),
    ]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);

    let out = String(text);
    for (const w of words) {
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escaped, 'gi'), '＊'.repeat([...w].length));
    }
    return out;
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

    const normalizedInput = normalizeAnswer(text);
    const candidates = [this.round.word, ...(this.round.alias || [])];
    const isCorrect = Boolean(normalizedInput) && candidates.some(w => normalizeAnswer(w) === normalizedInput);

    if (isCorrect) {
      g.rank = Object.values(this.round.guesses).filter(x => x.rank).length + 1;
      const points = GUESSER_POINTS[g.rank - 1] ?? 1;
      this.addEvent({
        type: 'correct',
        player: playerId,
        text,
        rank: g.rank,
        points,
        drawerPoints: DRAWER_POINTS,
      });

      const activeGuessers = this.getMatchPlayers()
        .filter(p => p.id !== this.round.drawer && (p.human || p.externalAgent ? p.connected : p.configured));
      const allCorrect = activeGuessers.length > 0
        && activeGuessers.every(p => this.round.guesses[p.id]?.rank > 0);

      if (allCorrect) {
        this.endRoundInternal('all', true);
      } else {
        this.emitBroadcast();
      }
      return { correct: true, rank: g.rank, points, message: `猜對了！第 ${g.rank} 位答對，+${points} 分` };
    }

    const shown = this.mask(text, false);
    this.addEvent({ type: 'guess', player: playerId, text: shown });
    this.emitBroadcast();

    const msg = limit === 0
      ? ''
      : left > 0
        ? `不對喔，還剩 ${left} 次機會`
        : '不對喔，本輪猜題次數已用完';
    return { correct: false, guessesLeft: left, message: msg };
  }

  say(playerId, rawText) {
    const text = String(rawText ?? '').trim().slice(0, 80);
    if (!text) fail('發言內容不能為空');
    const shown = this.round ? this.mask(text, playerId === this.round.drawer) : text;
    if (this.round) {
      this.addEvent({ type: 'say', player: playerId, text: shown });
    } else {
      this.appendChatLog({ type: 'say', player: playerId, text: shown });
    }
    this.emitBroadcast();
    return { ok: true, text: shown };
  }

  // 合併聊天與猜題：作畫期間未答對的猜手打字會自動判題（答對即加分，未答對則當一般聊天與氣泡發言）
  chatOrGuess(playerId, rawText) {
    const text = String(rawText ?? '').trim().slice(0, 80);
    if (!text) fail('請輸入內容');

    // 防連點洗版節流（150ms）
    const nowMs = Date.now();
    const prevAt = this.lastChatAt.get(playerId) || 0;
    if (nowMs - prevAt < 150) {
      return { throttled: true };
    }
    this.lastChatAt.set(playerId, nowMs);

    if (this.round && this.round.phase === 'drawing' && playerId !== this.round.drawer) {
      if (!this.round.guesses[playerId]) {
        this.round.guesses[playerId] = { count: 0, rank: 0 };
      }
      const g = this.round.guesses[playerId];
      if (!g.rank) {
        const normalizedInput = normalizeAnswer(text);
        const candidates = [this.round.word, ...(this.round.alias || [])];
        const isCorrect = Boolean(normalizedInput) && candidates.some(w => normalizeAnswer(w) === normalizedInput);
        if (isCorrect) {
          g.count++;
          g.rank = Object.values(this.round.guesses).filter(x => x.rank).length + 1;
          const points = GUESSER_POINTS[g.rank - 1] ?? 1;
          this.addEvent({
            type: 'correct',
            player: playerId,
            text,
            rank: g.rank,
            points,
            drawerPoints: DRAWER_POINTS,
          });
          const activeGuessers = this.getMatchPlayers()
            .filter(p => p.id !== this.round.drawer && (p.human || p.externalAgent ? p.connected : p.configured));
          const allCorrect = activeGuessers.length > 0
            && activeGuessers.every(p => this.round.guesses[p.id]?.rank > 0);
          if (allCorrect) {
            this.endRoundInternal('all', true);
          } else {
            this.emitBroadcast();
          }
          return { correct: true, rank: g.rank, points, message: `猜對了！第 ${g.rank} 位答對，+${points} 分` };
        }
        // 未猜中：直接當一般聊天送出（同時顯示頭像氣泡，且自動防劇透打碼）
        g.count++;
        const close = isCloseGuess(normalizedInput, candidates);
        const shown = this.mask(text, false);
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

  updateLiveStroke(playerId, stroke) {
    if (!this.round || this.round.phase !== 'drawing' || playerId !== this.round.drawer) return;
    if (!stroke) {
      this.liveStroke = null;
    } else {
      try {
        this.liveStroke = this.cleanAction(stroke);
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
    if (this.round.actions.length >= 600) fail('本輪筆畫數已達上限（600 筆）');

    const player = this.getPlayerById(playerId);
    const isHuman = Boolean(player?.human);
    const cleaned = actions.slice(0, 40).map(a => this.cleanAction(a));
    const now = Date.now();
    const prevEnd = this.round.actions.at(-1)?.end ?? this.round.startAt;
    let next = Math.max(now, prevEnd);

    const added = cleaned.map((act, i) => {
      const dur = isHuman
        ? Math.min(Math.max(0, +actions[i].duration || 0), this.round.roundSeconds * 1000)
        : this.actionDuration(act);
      const start = isHuman ? Math.max(prevEnd, now - dur) : next;
      const end = isHuman ? now : start + dur;
      next = end;
      return { id: this.round.actions.length + i + 1, ...act, start, end };
    });

    this.round.actions.push(...added);
    if (isHuman) this.liveStroke = null;
    this.saveRound(false);

    this.emit('actions-added', { actions: added, drawer: playerId });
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
    if (!this._lastPruneAt || now - this._lastPruneAt >= 2000) {
      this._lastPruneAt = now;
      this.pruneOfflineHumans(now);
    }
    if (this.round?.phase === 'drawing' && now >= this.round.endAt) {
      this.endRoundInternal('time', true);
    }
    if (this.auto && now >= this.auto.at) {
      const { action } = this.auto;
      this.auto = null;
      try {
        if (action === 'next') this.newRoundInternal();
        else if (action === 'start') this.startRoundInternal();
        else if (action === 'auto-choose' && this.round?.phase === 'ready') {
          const pick = this.round.candidates[0];
          const entry = this.game.wordList.find(w => w.word === pick);
          this.startRoundInternal(entry);
        }
      } catch (err) {
        console.warn('[自動流程跳過]', err.message);
      }
    }
  }

  // ===== 序列化狀態給各客戶端（自動隱藏猜手不該看到的答案） =====
  roundViewFor(viewerId) {
    if (!this.round) return null;
    const r = {
      ...this.round,
      wordLength: this.round.word ? [...this.round.word].length : 0,
    };
    const isDrawer = viewerId === this.round.drawer;
    if (!isDrawer && this.round.phase !== 'ended') {
      r.word = null;
      r.alias = [];
      r.candidates = [];
      r.events = this.round.events.map(e => (e.type === 'correct' ? { ...e, text: undefined } : e));
    }
    return r;
  }

  stateForClient(viewerId) {
    const players = this.getMatchPlayers();
    const me = this.humans.get(viewerId);
    return {
      serverNow: Date.now(),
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
      },
      providers: this.providerStatus,
      personas: this.personas,
      selectedBots: this.selectedBots,
      themes: [...this.themes.values()].map(t => ({
        id: t.id,
        name: t.name,
        description: t.description,
        count: t.words.length,
      })),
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
      round: this.roundViewFor(viewerId),
      chatLog: this.chatLog.map(e => (e.type === 'correct' ? { ...e, text: undefined } : e)),
      liveStroke: this.liveStroke,
      auto: this.auto,
      autoPaused: this.autoPaused,
      replays: this.historyGames,
    };
  }

  emitBroadcast() {
    this.emit('broadcast');
  }
}
