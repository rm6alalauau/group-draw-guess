// AI 選手自動作畫、看圖猜詞與人設互動控制器
import { callBotJson } from './ai-providers.js';
import {
  CANVAS_W,
  CANVAS_H,
  renderCanvasToPng,
  hasVisibleInk,
  getCanvasSignature,
} from './canvas-render.js';

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error('aborted'));
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    reject(new Error('aborted'));
  };
  signal?.addEventListener('abort', onAbort, { once: true });
});

const DRAW_SCHEMA = {
  type: 'object',
  properties: {
    say: { type: 'string', description: '簡短一句符合廠商人設的純繁體中文發言（不超過 20 字，不可洩題）' },
    actions: {
      type: 'array',
      description: '繪圖動作清單（支援筆畫、填色與幾何圖形）',
      items: {
        type: 'object',
        properties: {
          tool: { type: 'string', enum: ['pen', 'eraser', 'fill', 'line', 'rect', 'rect_fill', 'circle', 'circle_fill'] },
          color: { type: 'string', description: '#rrggbb 十六進位色碼' },
          size: { type: 'integer', description: '線條粗細 3~28' },
          points: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' } },
          },
          at: { type: 'array', items: { type: 'number' } },
          from: { type: 'array', items: { type: 'number' } },
          to: { type: 'array', items: { type: 'number' } },
        },
        required: ['tool'],
      },
    },
  },
  required: ['actions'],
};

const GUESS_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['guess', 'wait', 'say'] },
    guess: { type: 'string', description: '純繁體中文猜題答案（僅在 action=guess 時填寫）' },
    say: { type: 'string', description: '可選，簡短一句符合人設的純繁體中文吐槽或互動（不超過 20 字，不可洩露答案）' },
  },
  required: ['action'],
};

const CSS_COLORS = {
  white: '#ffffff', black: '#000000', red: '#ef130b', green: '#16a34a',
  darkgreen: '#15803d', lightgreen: '#86efac', lime: '#65a30d',
  blue: '#2563eb', skyblue: '#38bdf8', lightblue: '#7dd3fc', navy: '#1e3a8a',
  yellow: '#facc15', gold: '#eab308', orange: '#f97316',
  brown: '#92400e', tan: '#d2b48c', beige: '#f5f5dc',
  pink: '#ec4899', lightpink: '#f9a8d4', purple: '#9333ea', violet: '#8b5cf6',
  gray: '#6b7280', grey: '#6b7280', lightgray: '#d1d5db', darkgray: '#374151',
  silver: '#c0c0c0', cyan: '#06b6d4', teal: '#0d9488', magenta: '#d946ef',
  cream: '#fffdd0', peach: '#ffdab9',
};

function normalizeColor(raw) {
  if (typeof raw !== 'string') return '#000000';
  const s = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  const key = s.replace(/[\s_-]/g, '');
  if (CSS_COLORS[key]) return CSS_COLORS[key];
  return '#000000';
}

function sanitizeActions(rawActions) {
  if (!Array.isArray(rawActions)) return [];
  const valid = [];
  for (const a of rawActions.slice(0, 35)) {
    if (!a || typeof a !== 'object') continue;
    const tool = a.tool;
    const color = normalizeColor(a.color);

    if (tool === 'fill') {
      if (Array.isArray(a.at) && Number.isFinite(+a.at[0]) && Number.isFinite(+a.at[1])) {
        valid.push({ tool: 'fill', color, at: [+a.at[0], +a.at[1]] });
      }
    } else if (['line', 'rect', 'rect_fill', 'circle', 'circle_fill'].includes(tool)) {
      if (
        Array.isArray(a.from) && Number.isFinite(+a.from[0]) && Number.isFinite(+a.from[1]) &&
        Array.isArray(a.to) && Number.isFinite(+a.to[0]) && Number.isFinite(+a.to[1])
      ) {
        const size = Math.min(36, Math.max(2, Math.round(Number(a.size) || 6)));
        valid.push({ tool, color, size, from: [+a.from[0], +a.from[1]], to: [+a.to[0], +a.to[1]] });
      }
    } else if (tool === 'pen' || tool === 'eraser') {
      if (!Array.isArray(a.points) || a.points.length < 1) continue;
      const pts = a.points
        .filter(p => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1]))
        .slice(0, 300)
        .map(p => [+p[0], +p[1]]);
      if (!pts.length) continue;
      const size = Math.min(36, Math.max(2, Math.round(Number(a.size) || (tool === 'eraser' ? 18 : 6))));
      valid.push({ tool, color: tool === 'eraser' ? '#ffffff' : color, size, points: pts });
    }
  }
  return valid;
}

function formatRecentFeed(engine, round) {
  const lines = [];
  for (const e of (round.events || []).slice(-18)) {
    const p = engine.getPlayerById(e.player);
    const name = p?.name || e.player;
    if (e.type === 'guess') lines.push(`- ${name} 猜了「${e.text}」（猜錯）`);
    else if (e.type === 'correct') lines.push(`- ${name} 猜對了！（第 ${e.rank} 名）`);
    else if (e.type === 'say') lines.push(`- ${name} 說：「${e.text}」`);
  }
  return lines.length ? lines.join('\n') : '（目前尚無聊天或猜題紀錄）';
}

function formatRosterContext(engine, selfId) {
  return engine.getMatchPlayers()
    .filter(p => p.id !== selfId)
    .map(p => (p.human ? `${p.name}（真人玩家）` : `${p.name}（${p.nickname || p.name}）`))
    .join('、');
}

export class BotRunner {
  constructor(engine) {
    this.engine = engine;
    this.abortController = null;
    this.activeRoundKey = '';

    engine.on('round-start', ({ game, round }) => {
      this.startForRound(game.id, round.no);
    });
    engine.on('round-end', () => {
      this.stopAll();
    });
    engine.on('stop-bots', () => {
      this.stopAll();
    });
  }

  stopAll() {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.activeRoundKey = '';
  }

  isStillCurrent(roundKey) {
    const r = this.engine.round;
    return !this.engine.aiHalted && this.activeRoundKey === roundKey && r && r.phase === 'drawing';
  }

  startForRound(gameId, roundNo) {
    this.stopAll();
    if (this.engine.aiHalted) {
      console.log('[AI 引擎] 管理員已啟動緊急煞車，本輪不呼叫任何 API AI');
      return;
    }
    const roundKey = `${gameId}#${roundNo}`;
    this.activeRoundKey = roundKey;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    const round = this.engine.round;
    if (!round) return;

    const players = this.engine.getMatchPlayers();
    const activeBots = players.filter(p => !p.human && !p.externalAgent && p.configured);

    for (const bot of activeBots) {
      if (bot.id === round.drawer) {
        this.runDrawerBot(bot, roundKey, signal).catch(err => {
          if (err.message !== 'aborted') {
            console.error(`[AI 畫手 ${bot.name}] 錯誤:`, err.message);
          }
        });
      } else {
        this.runGuesserBot(bot, roundKey, signal).catch(err => {
          if (err.message !== 'aborted') {
            console.error(`[AI 猜手 ${bot.name}] 錯誤:`, err.message);
          }
        });
      }
    }
  }

  async runDrawerBot(bot, roundKey, signal) {
    const round = this.engine.round;
    if (!round) return;

    const opponents = formatRosterContext(this.engine, bot.id);
    const systemPrompt = [
      '你正在參加群組的《你畫我猜》遊戲，請全程使用「純繁體中文（台灣慣用語）」。',
      `【你的角色人設】你是「${bot.name}」（外號：${bot.nickname || bot.name}）。${bot.style || ''}`,
      `【同場對手】${opponents || '群組朋友'}。可以在發言裡輕鬆點名互動，每句發言務必精簡（20 字以內）。`,
      '【畫圖最高守則】絕對不能在畫布上寫任何中文字、英文字母、注音或數字！只能用幾何形狀、輪廓線與色塊清楚畫出題目的視覺特徵。',
      `【畫布座標】寬 ${CANVAS_W}、高 ${CANVAS_H}，左上角為 [0,0]，右下角為 [${CANVAS_W},${CANVAS_H}]。主體請畫在畫面中央（x: 160~640, y: 90~510），比例要夠大且清楚辨識。`,
      '【輸出格式】只能輸出合法 JSON 物件：{"say":"簡短開場白","actions":[...]}。',
      '每個 action 可以是：',
      '- {"tool":"pen","color":"#000000","size":8,"points":[[x1,y1],[x2,y2],...]}（自由筆畫）',
      '- {"tool":"line","color":"#000000","size":6,"from":[x1,y1],"to":[x2,y2]}（直線）',
      '- {"tool":"rect","color":"#000000","size":6,"from":[x1,y1],"to":[x2,y2]} / "rect_fill"（空心／實心矩形）',
      '- {"tool":"circle","color":"#000000","size":6,"from":[x1,y1],"to":[x2,y2]} / "circle_fill"（空心／實心圓形與橢圓）',
      '- {"tool":"fill","color":"#ffcc00","at":[x,y]}（油漆桶填色，請點在已封閉區域內部）',
    ].join('\n');

    const pass1Prompt = [
      `本輪主題：「${round.theme}」`,
      `你要畫的題目是：「${round.word}」`,
      '請先畫出最具辨識度的完整主體輪廓、關鍵細節與配色（建議 10~20 筆 pen/fill，善用對比色，由大輪廓畫到小特徵），並附帶一句符合你人設的短開場白（絕不可洩題）。',
    ].join('\n');

    try {
      const res1 = await callBotJson({
        provider: bot.provider,
        model: bot.model,
        systemPrompt,
        userPrompt: pass1Prompt,
        schema: DRAW_SCHEMA,
        maxTokens: 8192,
        signal,
      });

      if (!this.isStillCurrent(roundKey)) return;

      const actions1 = sanitizeActions(res1?.actions);
      if (actions1.length) {
        this.engine.draw(bot.id, actions1);
      }
      if (res1?.say && String(res1.say).trim()) {
        this.engine.say(bot.id, String(res1.say).trim().slice(0, 40));
      }
    } catch (err) {
      if (signal.aborted) return;
      console.error(`[AI 畫手 ${bot.name} 第一筆失敗]`, err.message);
      if (this.isStillCurrent(roundKey)) {
        try { this.engine.say(bot.id, '畫筆突然卡住了，等等我重試一下…'); } catch { /* ignore */ }
      }
      return;
    }

    // 等候約 22 秒，如果還有人沒猜對，進行第二階段補細節與回應聊天室
    await sleep(22_000, signal);
    if (!this.isStillCurrent(roundKey)) return;

    const currentRound = this.engine.round;
    const timeLeft = (currentRound.endAt - Date.now()) / 1000;
    if (timeLeft < 12) return;

    try {
      const png = renderCanvasToPng(currentRound.actions, Date.now(), 0.5);
      const pass2Prompt = [
        `題目依然是：「${currentRound.word}」（主題：${currentRound.theme}），剩餘約 ${Math.round(timeLeft)} 秒。`,
        '附圖是你目前畫在畫布上的樣子。近期聊天與猜錯紀錄：',
        formatRecentFeed(this.engine, currentRound),
        '請再補 4~10 筆關鍵特徵或背景提示（依然嚴禁寫任何文字、字母或數字），讓大家更容易猜出來！同時用一句 20 字內的短話回應大家的猜測（不可洩露答案）。',
      ].join('\n');

      const res2 = await callBotJson({
        provider: bot.provider,
        model: bot.model,
        systemPrompt,
        userPrompt: pass2Prompt,
        pngBuffer: png,
        schema: DRAW_SCHEMA,
        maxTokens: 6144,
        signal,
      });

      if (!this.isStillCurrent(roundKey)) return;
      const actions2 = sanitizeActions(res2?.actions);
      if (actions2.length) {
        this.engine.draw(bot.id, actions2);
      }
      if (res2?.say && String(res2.say).trim()) {
        this.engine.say(bot.id, String(res2.say).trim().slice(0, 40));
      }
    } catch (err) {
      if (!signal.aborted) {
        console.error(`[AI 畫手 ${bot.name} 補畫失敗]`, err.message);
      }
    }
  }

  async runGuesserBot(bot, roundKey, signal) {
    // 錯開各個 AI 猜手的啟動時間，比較自然也不會同時擠爆 API
    const initialDelay = 3500 + Math.floor(Math.random() * 3500);
    await sleep(initialDelay, signal);

    let lastSeenSig = '';
    let sayCount = 0;
    const triedGuesses = new Set();

    const opponents = formatRosterContext(this.engine, bot.id);
    const systemPrompt = [
      '你正在參加群組的《你畫我猜》遊戲，目前是「猜手」，請全程使用「純繁體中文（台灣慣用語）」。',
      `【你的角色人設】你是「${bot.name}」（外號：${bot.nickname || bot.name}）。${bot.style || ''}`,
      `【同場玩家】${opponents || '群組朋友'}。`,
      '【規則】仔細看附圖畫布與字數提示，猜出畫手畫的純繁體中文詞彙。',
      '- 若畫面線條還太少看不出頭緒，回傳 {"action":"wait"} 或偶爾 {"action":"say","say":"簡短吐槽"}。',
      '- 若有把握或有不錯的推測，回傳 {"action":"guess","guess":"純繁體答案","say":"可選短句（<=20字）"}。',
      '- 絕對不要猜已經被猜錯過的詞！不要在 say 裡面說出你的猜測答案。',
      '- 只能輸出合法 JSON 物件。',
    ].join('\n');

    while (this.isStillCurrent(roundKey)) {
      const round = this.engine.round;
      const g = round.guesses[bot.id] || { count: 0, rank: 0 };
      const botMaxGuesses = round.maxGuesses === 0 ? 4 : Math.min(round.maxGuesses, 4);

      if (g.rank > 0 || g.count >= botMaxGuesses) break;

      const now = Date.now();
      const timeLeft = (round.endAt - now) / 1000;
      if (timeLeft < 3) break;

      const hasInk = hasVisibleInk(round.actions, now);
      const sig = getCanvasSignature(round.actions, now);

      if (hasInk && sig !== lastSeenSig) {
        lastSeenSig = sig;
        const png = renderCanvasToPng(round.actions, now, 0.5);
        const drawer = this.engine.getPlayerById(round.drawer);
        const wordLen = [...(round.word || '')].length;

        const userPrompt = [
          `主題：「${round.theme}」｜畫手：${drawer?.name || round.drawer}`,
          `答案字數提示：${wordLen} 個字｜剩餘時間：約 ${Math.round(timeLeft)} 秒｜你還剩 ${botMaxGuesses - g.count} 次猜題機會`,
          `你已經猜過的詞（別重複）：${triedGuesses.size ? [...triedGuesses].join('、') : '無'}`,
          '目前聊天與猜錯紀錄：',
          formatRecentFeed(this.engine, round),
          '請看圖決定 action（guess / wait / say），答案必須是純繁體中文。',
        ].join('\n');

        try {
          const res = await callBotJson({
            provider: bot.provider,
            model: bot.model,
            systemPrompt,
            userPrompt,
            pngBuffer: png,
            schema: GUESS_SCHEMA,
            maxTokens: 2048,
            signal,
          });

          if (!this.isStillCurrent(roundKey)) break;

          const cleanSay = typeof res?.say === 'string' ? res.say.trim().slice(0, 36) : '';
          if (res?.action === 'guess' && typeof res?.guess === 'string') {
            const answer = res.guess.trim().slice(0, 24);
            if (answer && !triedGuesses.has(answer)) {
              triedGuesses.add(answer);
              const result = this.engine.guess(bot.id, answer);
              if (cleanSay && sayCount < 3) {
                sayCount++;
                try { this.engine.say(bot.id, cleanSay); } catch { /* ignore */ }
              }
              if (result.correct) break;
            }
          } else if (cleanSay && sayCount < 3) {
            sayCount++;
            try { this.engine.say(bot.id, cleanSay); } catch { /* ignore */ }
          }
        } catch (err) {
          if (signal.aborted) break;
          console.error(`[AI 猜手 ${bot.name}] 錯誤:`, err.message);
        }
      }

      const nextInterval = 7000 + Math.floor(Math.random() * 3500);
      await sleep(nextInterval, signal);
    }
  }
}
