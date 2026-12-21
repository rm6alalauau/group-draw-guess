// Gemini (@google/genai Interactions API) 與 OpenAI (Chat Completions) 統一呼叫介面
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
