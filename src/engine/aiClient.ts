import { AiChatMessage, AiProvider, AiSettings } from '../types/molding';

export interface AiProviderConfig {
  label: string;
  defaultBaseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  apiKeyPlaceholder: string;
  requiresApiKeyOnCloud: boolean;
}

export const AI_PROVIDER_CONFIGS: Record<AiProvider, AiProviderConfig> = {
  gemini: {
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    apiKeyPlaceholder: 'AIza...',
    requiresApiKeyOnCloud: true,
  },
  openai: {
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'o4-mini'],
    apiKeyPlaceholder: 'sk-...',
    requiresApiKeyOnCloud: true,
  },
  anthropic: {
    label: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    suggestedModels: [
      'claude-sonnet-4-20250514',
      'claude-3-7-sonnet-latest',
      'claude-3-5-haiku-latest',
    ],
    apiKeyPlaceholder: 'sk-ant-...',
    requiresApiKeyOnCloud: true,
  },
  openai_compat: {
    label: 'Custom OpenAI-Compatible',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: '',
    suggestedModels: [],
    apiKeyPlaceholder: 'sk-or-... (optional for localhost)',
    requiresApiKeyOnCloud: true,
  },
};

export const CUSTOM_ENDPOINT_PRESETS: Array<{
  id: string;
  label: string;
  baseUrl: string;
}> = [
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'ollama', label: 'Ollama (Local)', baseUrl: 'http://localhost:11434/v1' },
  { id: 'lmstudio', label: 'LM Studio (Local)', baseUrl: 'http://localhost:1234/v1' },
];

export const DEFAULT_AI_SETTINGS: AiSettings = {
  enabled: false,
  provider: 'gemini',
  baseUrl: AI_PROVIDER_CONFIGS.gemini.defaultBaseUrl,
  model: AI_PROVIDER_CONFIGS.gemini.defaultModel,
  temperature: 0.2,
  rememberApiKey: false,
  anonymizeMetadata: true,
};

export function isLocalHostUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

export function validateEndpointUrl(
  rawUrl: string
): { ok: true; normalizedUrl: string; isLocal: boolean } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Endpoint URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Invalid endpoint URL. Expected http:// or https:// URL.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// or https:// endpoint URLs are allowed.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Credentials inside endpoint URLs are not allowed.' };
  }

  const normalizedUrl = trimmed.replace(/\/+$/, '');
  return {
    ok: true,
    normalizedUrl,
    isLocal: isLocalHostUrl(normalizedUrl),
  };
}

const STORAGE_KEY_PREFIX = 'moldtune_ai_key_v1_';

function getStorageSafe(kind: 'session' | 'local'): Storage | null {
  try {
    if (typeof globalThis === 'undefined') return null;
    const store =
      kind === 'session'
        ? (globalThis as { sessionStorage?: Storage }).sessionStorage
        : (globalThis as { localStorage?: Storage }).localStorage;
    return store ?? null;
  } catch {
    return null;
  }
}

export function loadStoredApiKey(provider: AiProvider, remember: boolean): string {
  const keyName = `${STORAGE_KEY_PREFIX}${provider}`;
  try {
    const sess = getStorageSafe('session');
    const sessVal = sess?.getItem(keyName);
    if (sessVal) return sessVal;
    if (remember) {
      const local = getStorageSafe('local');
      const localVal = local?.getItem(keyName);
      if (localVal) {
        sess?.setItem(keyName, localVal);
        return localVal;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return '';
}

export function saveStoredApiKey(
  provider: AiProvider,
  apiKey: string,
  remember: boolean
): void {
  const keyName = `${STORAGE_KEY_PREFIX}${provider}`;
  const trimmed = apiKey.trim();
  try {
    const sess = getStorageSafe('session');
    const local = getStorageSafe('local');
    if (!trimmed) {
      sess?.removeItem(keyName);
      local?.removeItem(keyName);
      return;
    }
    sess?.setItem(keyName, trimmed);
    if (remember) {
      local?.setItem(keyName, trimmed);
    } else {
      local?.removeItem(keyName);
    }
  } catch {
    // Ignore storage access errors
  }
}

export function clearStoredApiKey(provider: AiProvider): void {
  const keyName = `${STORAGE_KEY_PREFIX}${provider}`;
  try {
    getStorageSafe('session')?.removeItem(keyName);
    getStorageSafe('local')?.removeItem(keyName);
  } catch {
    // Ignore storage access errors
  }
}

function buildOpenAiBase(normalizedUrl: string): string {
  return normalizedUrl.endsWith('/v1') ? normalizedUrl : `${normalizedUrl}/v1`;
}

function isTemperatureUnsupportedError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return (
    /temperature/i.test(bodyText) &&
    /(deprecated|unsupported|not supported|invalid|does not support|cannot be set|not allowed)/i.test(
      bodyText
    )
  );
}

function ensureApiKeyIfNeeded(
  provider: AiProvider,
  apiKey: string,
  isLocal: boolean
): string {
  const trimmed = apiKey.trim();
  if (!trimmed && !(provider === 'openai_compat' && isLocal)) {
    throw new Error(`Enter your ${AI_PROVIDER_CONFIGS[provider].label} API key first.`);
  }
  return trimmed;
}

async function formatHttpError(res: Response, provider: AiProvider): Promise<Error> {
  const label = AI_PROVIDER_CONFIGS[provider].label;
  const body = await res.text().catch(() => '');
  let detail = body.slice(0, 220);
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === 'string') detail = parsed.error;
    else if (parsed.error?.message) detail = parsed.error.message;
    else if (parsed.message) detail = parsed.message;
  } catch {
    // Keep raw text snippet
  }

  if (res.status === 401 || res.status === 403) {
    return new Error(
      `Invalid or unauthorized ${label} API key (HTTP ${res.status})${detail ? `: ${detail}` : ''}`
    );
  }
  if (res.status === 429) {
    return new Error(
      `${label} rate limit or quota exceeded (HTTP 429)${detail ? `: ${detail}` : ''}`
    );
  }
  return new Error(
    `${label} returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`
  );
}

function formatTransportError(
  err: unknown,
  provider: AiProvider,
  normalizedUrl: string,
  isLocal: boolean
): Error {
  if (err instanceof Error && err.name === 'AbortError') {
    return new Error('AI request timed out or was cancelled.');
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof TypeError || /failed to fetch|networkerror/i.test(msg)) {
    if (isLocal) {
      return new Error(
        `Could not reach local AI server at ${normalizedUrl}. Ensure the local server is running and CORS is enabled.`
      );
    }
    return new Error(
      `Network or CORS error reaching ${AI_PROVIDER_CONFIGS[provider].label} at ${normalizedUrl}. Check internet connectivity or endpoint CORS settings.`
    );
  }
  return err instanceof Error ? err : new Error(msg);
}

export async function listProviderModels(
  settings: Pick<AiSettings, 'provider' | 'baseUrl'>,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10000
): Promise<string[]> {
  const check = validateEndpointUrl(settings.baseUrl);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const key = ensureApiKeyIfNeeded(settings.provider, apiKey, check.isLocal);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let res: Response;
    if (settings.provider === 'gemini') {
      res = await fetchImpl(`${check.normalizedUrl}/models`, {
        method: 'GET',
        headers: { 'x-goog-api-key': key },
        signal: controller.signal,
      });
      if (!res.ok) throw await formatHttpError(res, settings.provider);
      const data = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const names = (data.models ?? [])
        .filter(
          (m) =>
            !m.supportedGenerationMethods ||
            m.supportedGenerationMethods.includes('generateContent')
        )
        .map((m) => (m.name ?? '').replace(/^models\//, '').trim())
        .filter(Boolean);
      return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b));
    }

    if (settings.provider === 'anthropic') {
      res = await fetchImpl(`${check.normalizedUrl}/models`, {
        method: 'GET',
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        signal: controller.signal,
      });
      if (!res.ok) throw await formatHttpError(res, settings.provider);
      const data = (await res.json()) as { data?: Array<{ id?: string }> };
      const names = (data.data ?? []).map((m) => (m.id ?? '').trim()).filter(Boolean);
      return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b));
    }

    // OpenAI & Custom OpenAI-Compatible
    const headers: Record<string, string> = {};
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }
    res = await fetchImpl(`${buildOpenAiBase(check.normalizedUrl)}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) throw await formatHttpError(res, settings.provider);
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const names = (data.data ?? []).map((m) => (m.id ?? '').trim()).filter(Boolean);
    return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b));
  } catch (err) {
    throw formatTransportError(err, settings.provider, check.normalizedUrl, check.isLocal);
  } finally {
    clearTimeout(timer);
  }
}

export interface CallAiProviderOptions {
  jsonMode?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function callAiProvider(
  settings: AiSettings,
  apiKey: string,
  messages: AiChatMessage[],
  options: CallAiProviderOptions = {},
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const check = validateEndpointUrl(settings.baseUrl);
  if (!check.ok) {
    throw new Error(check.error);
  }

  const model = settings.model.trim();
  if (!model) {
    throw new Error('Select or enter a model ID before running AI analysis.');
  }

  const key = ensureApiKeyIfNeeded(settings.provider, apiKey, check.isLocal);
  const timeoutMs = options.timeoutMs ?? 90000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new Error('AI request was cancelled.');
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    if (settings.provider === 'gemini') {
      const systemTexts = messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content.trim())
        .filter(Boolean);
      const nonSystem = messages.filter((m) => m.role !== 'system');

      const generationConfig: Record<string, unknown> = {
        temperature: settings.temperature,
      };
      if (options.jsonMode) {
        generationConfig.responseMimeType = 'application/json';
      }

      const payload: Record<string, unknown> = {
        contents: nonSystem.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        })),
        generationConfig,
      };
      if (systemTexts.length > 0) {
        payload.systemInstruction = {
          parts: [{ text: systemTexts.join('\n\n') }],
        };
      }

      const res = await fetchImpl(
        `${check.normalizedUrl}/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }
      );

      if (!res.ok) throw await formatHttpError(res, settings.provider);
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = (data.candidates?.[0]?.content?.parts ?? [])
        .map((p) => p.text ?? '')
        .join('')
        .trim();
      if (!text) {
        throw new Error('Google Gemini returned an empty response.');
      }
      return text;
    }

    if (settings.provider === 'anthropic') {
      const systemTexts = messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content.trim())
        .filter(Boolean);
      const nonSystem = messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
        }));

      const sendTemp = !/claude-(?:opus|sonnet|haiku)-([5-9]|\d{2,})/i.test(model);
      const maxTokens = options.jsonMode ? 8192 : 4096;
      const makeAnthropicPayload = (includeTemperature: boolean) => {
        const payload: Record<string, unknown> = {
          model,
          max_tokens: maxTokens,
          messages: nonSystem,
        };
        if (includeTemperature) {
          payload.temperature = settings.temperature;
        }
        if (systemTexts.length > 0) {
          payload.system = systemTexts.join('\n\n');
        }
        return payload;
      };

      const anthropicHeaders = {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      };

      let res = await fetchImpl(`${check.normalizedUrl}/messages`, {
        method: 'POST',
        headers: anthropicHeaders,
        body: JSON.stringify(makeAnthropicPayload(sendTemp)),
        signal: controller.signal,
      });

      if (!res.ok && sendTemp && (res.status === 400 || res.status === 422)) {
        const errText = await res.clone().text().catch(() => '');
        if (isTemperatureUnsupportedError(res.status, errText)) {
          res = await fetchImpl(`${check.normalizedUrl}/messages`, {
            method: 'POST',
            headers: anthropicHeaders,
            body: JSON.stringify(makeAnthropicPayload(false)),
            signal: controller.signal,
          });
        }
      }

      if (!res.ok) throw await formatHttpError(res, settings.provider);
      const data = (await res.json()) as {
        stop_reason?: string;
        content?: Array<{ type?: string; text?: string }>;
      };
      const textBlocks = (data.content ?? []).filter(
        (b) => b.type === 'text' && typeof b.text === 'string'
      );
      const sourceBlocks =
        textBlocks.length > 0
          ? textBlocks
          : (data.content ?? []).filter((b) => typeof b.text === 'string');
      const text = sourceBlocks
        .map((b) => b.text ?? '')
        .join('')
        .trim();
      if (!text) {
        throw new Error('Anthropic Claude returned an empty response.');
      }
      if (options.jsonMode && data.stop_reason === 'max_tokens') {
        throw new Error(
          'Anthropic Claude response was cut off before finishing the JSON audit (max_tokens reached). Try again or switch to a faster/non-thinking model.'
        );
      }
      return text;
    }

    // OpenAI & Custom OpenAI-Compatible
    const chatUrl = `${buildOpenAiBase(check.normalizedUrl)}/chat/completions`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }

    const sendTemp = !/^o[134](-|$)/i.test(model);
    const makePayload = (includeJsonFormat: boolean, includeTemperature: boolean) => {
      const body: Record<string, unknown> = {
        model,
        messages,
      };
      if (includeTemperature) {
        body.temperature = settings.temperature;
      }
      if (includeJsonFormat) {
        body.response_format = { type: 'json_object' };
      }
      return body;
    };

    let res = await fetchImpl(chatUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(makePayload(Boolean(options.jsonMode), sendTemp)),
      signal: controller.signal,
    });

    if (!res.ok && (res.status === 400 || res.status === 422)) {
      const errText = await res.clone().text().catch(() => '');
      const tempUnsupported = sendTemp && isTemperatureUnsupportedError(res.status, errText);
      if (options.jsonMode || tempUnsupported) {
        res = await fetchImpl(chatUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(makePayload(false, tempUnsupported ? false : sendTemp)),
          signal: controller.signal,
        });
      }
    }

    if (!res.ok) throw await formatHttpError(res, settings.provider);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) {
      throw new Error(`${AI_PROVIDER_CONFIGS[settings.provider].label} returned an empty response.`);
    }
    return text;
  } catch (err) {
    throw formatTransportError(err, settings.provider, check.normalizedUrl, check.isLocal);
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
