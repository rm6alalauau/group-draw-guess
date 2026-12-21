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

// ===== 動態查詢各廠商 API 可調用模型清單（不寫死模型） =====
const EXCLUDE_GEMINI_RE = /(embedding|aqa|imagen|veo|lyria|tts|transcribe|decision|robotics|native-audio|live|image|learnlm|nano-banana|genie|omni)/i;
const EXCLUDE_OPENAI_RE = /(embedding|tts|whisper|dall-e|moderation|audio|realtime|transcribe|sora|babbage|davinci|image|search|codex|instruct)/i;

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
      // 保留對話／多模態生成模型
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
    // 優先把較新的 gemini 模型排前面
    list.sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }));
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
    const list = [];
    for (const m of rawList) {
      const id = String(m?.id || '').trim();
      if (!id) continue;
      if (EXCLUDE_OPENAI_RE.test(id)) continue;
      // 針對官方 OpenAI 過濾出主要對話與視覺模型；若是自架相容端點則放行所有非排除模型
      const isOfficial = /api\.openai\.com/i.test(baseUrl);
      if (isOfficial && !/^(gpt-|o1|o3|o4|chatgpt-)/i.test(id)) continue;
      list.push({ id, label: id, created: Number(m?.created) || 0 });
    }
    list.sort((a, b) => (b.created - a.created) || a.id.localeCompare(b.id));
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

async function callGemini({ model, systemPrompt, userPrompt, pngBuffer, schema, maxTokens = 4096 }) {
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

  const response = await ai.interactions.create({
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
      max_output_tokens: maxTokens,
    },
  });

  return extractJsonObject(response.output_text);
}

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

  const timeoutSignal = AbortSignal.timeout(45_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      max_completion_tokens: maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    }),
    signal: combinedSignal,
  });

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
    return callGemini({ model, systemPrompt, userPrompt, pngBuffer, schema, maxTokens });
  }
  if (provider === 'openai') {
    return callOpenAI({ model, systemPrompt, userPrompt, pngBuffer, maxTokens, signal });
  }
  throw new Error(`不支援的 AI 供應商：${provider}`);
}
