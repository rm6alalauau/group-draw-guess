// Gemini (@google/genai Interactions API) 與 OpenAI (Chat Completions) 統一呼叫介面與動態模型查詢
import { GoogleGenAI } from '@google/genai';

export function getProviderStatus() {
  return {
    gemini: Boolean(process.env.GEMINI_API_KEY?.trim()),
    openai: Boolean(process.env.OPENAI_API_KEY?.trim()),
  };
}

let geminiClient = null;
function getGeminiClient() {
  if (!geminiClient) {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) throw new Error('尚未設定 GEMINI_API_KEY');
    geminiClient = new GoogleGenAI({ apiKey });
  }
  return geminiClient;
}

// ===== 動態查詢各廠商 API 可調用模型清單（排除停用舊版與非繪畫／非對話專用模型） =====
const EXCLUDE_GEMINI_RE = /(embedding|aqa|imagen|veo|lyria|tts|transcribe|decision|robotics|native-audio|live|image|learnlm|nano-banana|genie|omni|gemini-1\.|gemini-2\.0|gemini-2\.5|gemini-4-argon|gemini-pro-vision|-exp$)/i;
const EXCLUDE_OPENAI_RE = /(embedding|tts|whisper|dall-e|moderation|audio|realtime|transcribe|sora|babbage|davinci|image|search|codex|instruct|deep-research|computer-use|diarize|healthcare|gpt-3\.5|^ft:|preview-0)/i;
// 排除不支援看圖（Vision）或已過時的純文字舊版 OpenAI 模型
const EXCLUDE_OPENAI_NON_VISION_RE = /^(gpt-4$|gpt-4-0|gpt-4-1106|gpt-4-32k|gpt-4-turbo-preview|o1-mini|o1-preview|o3-mini)/i;
// 排除冗餘日期快照（例如 gpt-4o-2024-08-06、gpt-4.1-2025-04-14、gpt-4-0613）
const DATED_SNAPSHOT_RE = /(-\d{4}-\d{2}-\d{2}|-\d{4})$/;

const modelCache = {
  gemini: { at: 0, models: [], error: null },
  openai: { at: 0, models: [], error: null },
};
const CACHE_TTL_MS = 5 * 60 * 1000;

export async function listGeminiModels(force = false) {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    return { configured: false, models: [], error: '尚未設定 GEMINI_API_KEY' };
  }
  const cached = modelCache.gemini;
  if (!force && cached.models.length && Date.now() - cached.at < CACHE_TTL_MS) {
    return { configured: true, models: cached.models, error: null };
  }
  try {
    const ai = getGeminiClient();
    const pager = await ai.models.list({ config: { pageSize: 100 } });
    const list = [];
    for await (const m of pager) {
      const rawName = String(m?.name || '');
      const id = rawName.replace(/^models\//, '');
      if (!id) continue;
      if (EXCLUDE_GEMINI_RE.test(id)) continue;
      const actions = m?.supportedActions || m?.supportedGenerationMethods || [];
      if (Array.isArray(actions) && actions.length > 0) {
        const canGen = actions.some(a => /generateContent|createInteraction|interactions/i.test(String(a)));
        if (!canGen) continue;
      }
      list.push({
        id,
        label: m?.displayName && m.displayName !== id ? `${id} (${m.displayName})` : id,
      });
    }
    // 優先把 gemini-4 / gemini-3 系列排在最前面
    const rank = id => {
      if (/^gemini-4-hydrogen/i.test(id)) return 100;
      if (/^gemini-4-neon/i.test(id)) return 95;
      if (/^gemini-4-/i.test(id)) return 90;
      if (/^gemini-3\./i.test(id)) return 80;
      if (/^gemini-/i.test(id)) return 70;
      return 50;
    };
    list.sort((a, b) => (rank(b.id) - rank(a.id)) || b.id.localeCompare(a.id, undefined, { numeric: true }));
    modelCache.gemini = { at: Date.now(), models: list, error: null };
    return { configured: true, models: list, error: null };
  } catch (err) {
    modelCache.gemini = { at: Date.now(), models: [], error: err.message };
    return { configured: true, models: [], error: err.message };
  }
}

export async function listOpenAIModels(force = false) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return { configured: false, models: [], error: '尚未設定 OPENAI_API_KEY' };
  }
  const cached = modelCache.openai;
  if (!force && cached.models.length && Date.now() - cached.at < CACHE_TTL_MS) {
    return { configured: true, models: cached.models, error: null };
  }
  const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 160)}`);
    }
    const json = await res.json();
    const rawList = Array.isArray(json?.data) ? json.data : [];
    const isOfficial = /api\.openai\.com/i.test(baseUrl);
    const allIds = new Set(rawList.map(m => String(m?.id || '').trim()).filter(Boolean));

    const list = [];
    for (const m of rawList) {
      const id = String(m?.id || '').trim();
      if (!id) continue;
      if (EXCLUDE_OPENAI_RE.test(id)) continue;
      if (EXCLUDE_OPENAI_NON_VISION_RE.test(id)) continue;
      if (isOfficial && !/^(gpt-|o1|o3|o4|chatgpt-)/i.test(id)) continue;
      // 去掉冗餘日期快照（官方端點直接過濾；自架代理若已有無日期別名也過濾）
      if (DATED_SNAPSHOT_RE.test(id)) {
        const baseId = id.replace(DATED_SNAPSHOT_RE, '');
        if (isOfficial || allIds.has(baseId)) continue;
      }
      // 過濾過重昂貴的 pro 深度研究變體（保留一般主線版本）
      if (/-pro$/i.test(id) && /^(o1|o3|gpt-[5-9])/i.test(id)) continue;
      list.push({ id, label: id, created: Number(m?.created) || 0 });
    }

    const rankOpenAI = id => {
      // gpt-6 之後的新世代排最前面，小型版優先（看圖猜詞夠用，又快又省）
      const next = id.match(/^gpt-([6-9]|\d{2})(?!\d)/i);
      if (next) return 100 + Number(next[1]) * 10 + (/-mini/i.test(id) ? 5 : 0);
      if (/^gpt-5\.\d+-mini/i.test(id)) return 110;
      if (/^gpt-5\.\d+$/i.test(id)) return 108;
      if (/^gpt-5-mini/i.test(id)) return 105;
      if (/^gpt-5$/i.test(id)) return 102;
      if (/^gpt-5-nano/i.test(id)) return 98;
      if (/^gpt-5/i.test(id)) return 95;
      if (/^gpt-4\.1-mini/i.test(id)) return 92;
      if (/^gpt-4\.1$/i.test(id)) return 90;
      if (/^gpt-4\.1-nano/i.test(id)) return 86;
      if (/^gpt-4o-mini/i.test(id)) return 84;
      if (/^gpt-4o$/i.test(id)) return 82;
      if (/^chatgpt-4o/i.test(id)) return 78;
      if (/^o4-mini/i.test(id)) return 74;
      if (/^o3$/i.test(id)) return 70;
      if (/^o1$/i.test(id)) return 66;
      if (/^gpt-4-turbo$/i.test(id)) return 60;
      return 50;
    };

    list.sort((a, b) =>
      (rankOpenAI(b.id) - rankOpenAI(a.id)) ||
      (b.created - a.created) ||
      b.id.localeCompare(a.id, undefined, { numeric: true })
    );
    const cleaned = list.map(({ id, label }) => ({ id, label }));
    modelCache.openai = { at: Date.now(), models: cleaned, error: null };
    return { configured: true, models: cleaned, error: null };
  } catch (err) {
    modelCache.openai = { at: Date.now(), models: [], error: err.message };
    return { configured: true, models: [], error: err.message };
  }
}

export async function listAllProviderModels(force = false) {
  const [gemini, openai] = await Promise.all([
    listGeminiModels(force),
    listOpenAIModels(force),
  ]);
  return { gemini, openai };
}

function extractJsonObject(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text) throw new Error('AI 回傳內容為空');
  try {
    return JSON.parse(text);
  } catch {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(text.slice(start, end + 1));
    }
    throw new Error('AI 回傳格式非合法 JSON');
  }
}

function extractGeminiOutputText(response) {
  if (response?.output_text && String(response.output_text).trim()) {
    return response.output_text;
  }
  // 備援：從 steps / outputs 提取文字內容
  const parts = [];
  for (const step of response?.steps ?? []) {
    if (step?.type !== 'model_output') continue;
    for (const item of step?.content ?? []) {
      if (item?.type === 'text' && item.text) parts.push(item.text);
    }
  }
  for (const out of response?.outputs ?? []) {
    if (out?.type === 'text' && out.text) parts.push(out.text);
  }
  return parts.join('');
}

async function callGemini({ model, systemPrompt, userPrompt, pngBuffer, schema, maxTokens = 8192, signal }) {
  const ai = getGeminiClient();
  const input = pngBuffer
    ? [
        { type: 'text', text: userPrompt },
        {
          type: 'image',
          data: pngBuffer.toString('base64'),
          mime_type: 'image/png',
        },
      ]
    : userPrompt;

  // Gemini 4 / 3.x 等思考模型必須限制 thinking_level='low' 並給足 max_output_tokens，
  // 否則思考 token 會耗盡 max_output_tokens 導致 output_text 為空或超時！
  const useThinking = /^gemini-/i.test(model);
  const baseReq = {
    model,
    system_instruction: systemPrompt,
    input,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      ...(schema ? { schema } : {}),
    },
    generation_config: {
      ...(useThinking ? { thinking_level: 'low' } : {}),
      max_output_tokens: Math.max(2048, maxTokens),
    },
  };

  // 回合結束或緊急煞車時要真的中止請求，並限制最長等待時間（與 OpenAI 一致）
  const options = () => {
    const timeoutSignal = AbortSignal.timeout(45_000);
    return { signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal };
  };

  let response;
  try {
    response = await ai.interactions.create(baseReq, options());
  } catch (err) {
    // 若特定模型不支援 thinking_level，自動移除該欄位重試一次
    if (useThinking && /thinking/i.test(String(err?.message || ''))) {
      const retryReq = {
        ...baseReq,
        generation_config: { max_output_tokens: Math.max(2048, maxTokens) },
      };
      response = await ai.interactions.create(retryReq, options());
    } else {
      throw err;
    }
  }

  return extractJsonObject(extractGeminiOutputText(response));
}

const noEffortModels = new Set(); // 不支援 reasoning_effort 的模型

async function callOpenAI({ model, systemPrompt, userPrompt, pngBuffer, maxTokens = 4096, signal }) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error('尚未設定 OPENAI_API_KEY');
  const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');

  const userContent = pngBuffer
    ? [
        { type: 'text', text: userPrompt },
        {
          type: 'image_url',
          image_url: {
            url: `data:image/png;base64,${pngBuffer.toString('base64')}`,
            detail: 'low',
          },
        },
      ]
    : userPrompt;

  const isReasoning = /^(o\d|gpt-([5-9]|\d{2}))/i.test(model) && !noEffortModels.has(model);
  const sendRequest = async withEffort => {
    const timeoutSignal = AbortSignal.timeout(45_000);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const payload = {
      model,
      response_format: { type: 'json_object' },
      max_completion_tokens: Math.max(isReasoning ? 4096 : 2048, maxTokens),
      ...(withEffort ? { reasoning_effort: 'low' } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    };
    return fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: combinedSignal,
    });
  };

  let res = await sendRequest(isReasoning);
  if (!res.ok && isReasoning && res.status === 400) {
    const errPreview = await res.text().catch(() => '');
    if (/reasoning_effort|unsupported/i.test(errPreview)) {
      noEffortModels.add(model); // 記住，下次就不用先失敗一次
      res = await sendRequest(false);
    } else {
      throw new Error(`OpenAI API 錯誤 (400): ${errPreview.slice(0, 200)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI API 錯誤 (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  return extractJsonObject(content);
}

export async function callBotJson({ provider, model, systemPrompt, userPrompt, pngBuffer, schema, maxTokens, signal }) {
  if (provider === 'gemini') {
    return callGemini({ model, systemPrompt, userPrompt, pngBuffer, schema, maxTokens, signal });
  }
  if (provider === 'openai') {
    return callOpenAI({ model, systemPrompt, userPrompt, pngBuffer, maxTokens, signal });
  }
  throw new Error(`不支援的 AI 供應商：${provider}`);
}
