import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_JOBS } from '../data/sampleJobs';
import {
  AI_PROVIDER_CONFIGS,
  callAiProvider,
  clearStoredApiKey,
  isLocalHostUrl,
  listProviderModels,
  loadStoredApiKey,
  saveStoredApiKey,
  validateEndpointUrl,
} from './aiClient';
import {
  buildGroundedJobContext,
  buildProcessAuditMessages,
  parseAiColumnMappings,
  parseAiProcessReview,
  sanitizeProposedExperimentParams,
} from './aiPrompts';
import { runDataHealthAudit } from './diagnostics';
import { runOptimization } from './optimizer';

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe('Endpoint validation and API key storage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('validates http/https endpoints and identifies local host URLs', () => {
    expect(validateEndpointUrl('https://api.openai.com/v1/')).toEqual({
      ok: true,
      normalizedUrl: 'https://api.openai.com/v1',
      isLocal: false,
    });
    expect(validateEndpointUrl('http://localhost:11434/v1')).toEqual({
      ok: true,
      normalizedUrl: 'http://localhost:11434/v1',
      isLocal: true,
    });
    expect(isLocalHostUrl('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isLocalHostUrl('https://generativelanguage.googleapis.com/v1beta')).toBe(false);

    expect(validateEndpointUrl('ftp://example.com').ok).toBe(false);
    expect(validateEndpointUrl('https://user:pass@api.openai.com/v1').ok).toBe(false);
    expect(validateEndpointUrl('not-a-url').ok).toBe(false);
  });

  it('stores API keys session-only by default and purges localStorage when remember is unchecked', () => {
    const sess = makeMemoryStorage();
    const local = makeMemoryStorage();
    vi.stubGlobal('sessionStorage', sess);
    vi.stubGlobal('localStorage', local);

    // Session-only
    saveStoredApiKey('gemini', 'AIza-test-123', false);
    expect(loadStoredApiKey('gemini', false)).toBe('AIza-test-123');
    expect(local.length).toBe(0);

    // Remember in browser
    saveStoredApiKey('gemini', 'AIza-test-123', true);
    expect(local.length).toBe(1);

    // Unchecking remember immediately purges localStorage while keeping sessionStorage
    saveStoredApiKey('gemini', 'AIza-test-123', false);
    expect(local.length).toBe(0);
    expect(loadStoredApiKey('gemini', false)).toBe('AIza-test-123');

    // Clear removes from both
    clearStoredApiKey('gemini');
    expect(loadStoredApiKey('gemini', true)).toBe('');
  });
});

describe('Multi-provider listProviderModels & callAiProvider', () => {
  it('supports Google Gemini model listing and generateContent payloads', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
        { status: 200 }
      )
    );

    const models = await listProviderModels(
      { provider: 'gemini', baseUrl: AI_PROVIDER_CONFIGS.gemini.defaultBaseUrl },
      'AIza-key',
      mockFetch
    );
    expect(models).toEqual(['gemini-2.5-flash']);
    expect(mockFetch).toHaveBeenLastCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models',
      expect.objectContaining({
        method: 'GET',
        headers: { 'x-goog-api-key': 'AIza-key' },
      })
    );

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"executiveSummary":"gemini ok"}' }] } }],
        }),
        { status: 200 }
      )
    );

    const reply = await callAiProvider(
      {
        enabled: true,
        provider: 'gemini',
        baseUrl: AI_PROVIDER_CONFIGS.gemini.defaultBaseUrl,
        model: 'gemini-2.5-flash',
        temperature: 0.2,
        rememberApiKey: false,
        anonymizeMetadata: true,
      },
      'AIza-key',
      [
        { role: 'system', content: 'sys prompt' },
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
        { role: 'user', content: 'audit' },
      ],
      { jsonMode: true },
      mockFetch
    );
    expect(reply).toBe('{"executiveSummary":"gemini ok"}');
    const lastCall = mockFetch.mock.calls[1];
    expect(lastCall[0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
    );
    const body = JSON.parse(String(lastCall[1]?.body));
    expect(body.systemInstruction.parts[0].text).toBe('sys prompt');
    expect(body.contents[1].role).toBe('model');
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });

  it('supports OpenAI (including o4-mini temperature omission & JSON fallback) and localhost OpenAI-compat without key', async () => {
    const mockFetch = vi.fn<typeof fetch>();

    // OpenAI o4-mini rejects response_format 400 -> retries without response_format
    mockFetch.mockResolvedValueOnce(new Response('unsupported response_format', { status: 400 }));
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'openai ok' } }] }),
        { status: 200 }
      )
    );

    const oaiReply = await callAiProvider(
      {
        enabled: true,
        provider: 'openai',
        baseUrl: AI_PROVIDER_CONFIGS.openai.defaultBaseUrl,
        model: 'o4-mini',
        temperature: 0.2,
        rememberApiKey: false,
        anonymizeMetadata: true,
      },
      'sk-test',
      [{ role: 'user', content: 'hi' }],
      { jsonMode: true },
      mockFetch
    );
    expect(oaiReply).toBe('openai ok');
    const firstBody = JSON.parse(String(mockFetch.mock.calls[0][1]?.body));
    expect(firstBody.temperature).toBeUndefined();
    expect(firstBody.response_format).toEqual({ type: 'json_object' });
    const retryBody = JSON.parse(String(mockFetch.mock.calls[1][1]?.body));
    expect(retryBody.response_format).toBeUndefined();

    // Local OpenAI-compatible allows empty API key, whereas cloud OpenAI-compat requires a key
    await expect(
      listProviderModels(
        { provider: 'openai_compat', baseUrl: 'https://openrouter.ai/api/v1' },
        '',
        mockFetch
      )
    ).rejects.toThrow(/API key/i);

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: 'qwen2.5:7b' }] }), { status: 200 })
    );
    const localModels = await listProviderModels(
      { provider: 'openai_compat', baseUrl: 'http://localhost:11434/v1' },
      '',
      mockFetch
    );
    expect(localModels).toEqual(['qwen2.5:7b']);
  });

  it('supports Anthropic Claude headers, system prompt extraction, and message parsing', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'claude ok' }],
        }),
        { status: 200 }
      )
    );

    const reply = await callAiProvider(
      {
        enabled: true,
        provider: 'anthropic',
        baseUrl: AI_PROVIDER_CONFIGS.anthropic.defaultBaseUrl,
        model: 'claude-sonnet-4-20250514',
        temperature: 0.2,
        rememberApiKey: false,
        anonymizeMetadata: true,
      },
      'sk-ant-test',
      [
        { role: 'system', content: 'be concise' },
        { role: 'user', content: 'analyze' },
      ],
      {},
      mockFetch
    );

    expect(reply).toBe('claude ok');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init?.headers).toEqual(
      expect.objectContaining({
        'x-api-key': 'sk-ant-test',
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      })
    );
    const body = JSON.parse(String(init?.body));
    expect(body.system).toBe('be concise');
    expect(body.messages).toEqual([{ role: 'user', content: 'analyze' }]);
    expect(body.temperature).toBe(0.2);
  });

  it('omits temperature upfront for Claude 5+ models (claude-opus-5-5)', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ content: [{ type: 'text', text: 'opus 5.5 ok' }] }), {
        status: 200,
      })
    );

    const reply = await callAiProvider(
      {
        enabled: true,
        provider: 'anthropic',
        baseUrl: AI_PROVIDER_CONFIGS.anthropic.defaultBaseUrl,
        model: 'claude-opus-5-5',
        temperature: 0.2,
        rememberApiKey: false,
        anonymizeMetadata: true,
      },
      'sk-ant-test',
      [{ role: 'user', content: 'analyze' }],
      {},
      mockFetch
    );

    expect(reply).toBe('opus 5.5 ok');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(mockFetch.mock.calls[0][1]?.body));
    expect(body.temperature).toBeUndefined();
  });

  it('retries without temperature when Anthropic or OpenAI-compatible models reject temperature with HTTP 400', async () => {
    const mockFetch = vi.fn<typeof fetch>();

    // Anthropic model returns HTTP 400 complaining temperature is deprecated -> retries once without temperature
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { message: "'temperature' is deprecated for this model." },
        }),
        { status: 400 }
      )
    );
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ content: [{ type: 'text', text: 'anthropic retry ok' }] }), {
        status: 200,
      })
    );

    const antReply = await callAiProvider(
      {
        enabled: true,
        provider: 'anthropic',
        baseUrl: AI_PROVIDER_CONFIGS.anthropic.defaultBaseUrl,
        model: 'claude-custom-reasoning',
        temperature: 0.2,
        rememberApiKey: false,
        anonymizeMetadata: true,
      },
      'sk-ant-test',
      [{ role: 'user', content: 'analyze' }],
      {},
      mockFetch
    );
    expect(antReply).toBe('anthropic retry ok');
    expect(JSON.parse(String(mockFetch.mock.calls[0][1]?.body)).temperature).toBe(0.2);
    expect(JSON.parse(String(mockFetch.mock.calls[1][1]?.body)).temperature).toBeUndefined();

    // OpenAI-compatible model returns HTTP 400 for unsupported temperature -> retries once without temperature
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { message: 'Unsupported parameter: temperature is not supported for this model.' },
        }),
        { status: 400 }
      )
    );
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'openai retry ok' } }] }),
        { status: 200 }
      )
    );

    const oaiReply = await callAiProvider(
      {
        enabled: true,
        provider: 'openai_compat',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'reasoning-model-x',
        temperature: 0.2,
        rememberApiKey: false,
        anonymizeMetadata: true,
      },
      'sk-or-test',
      [{ role: 'user', content: 'analyze' }],
      {},
      mockFetch
    );
    expect(oaiReply).toBe('openai retry ok');
    expect(JSON.parse(String(mockFetch.mock.calls[2][1]?.body)).temperature).toBe(0.2);
    expect(JSON.parse(String(mockFetch.mock.calls[3][1]?.body)).temperature).toBeUndefined();
  });
});

describe('Anonymization, experiment parameter sanitization, and parsers', () => {
  it('anonymizes job metadata by default while preserving resin, trial data, and Phase 1 diagnostics', () => {
    const job = SAMPLE_JOBS[0];
    const rec = runOptimization(job, { mode: 'single', maxStepFraction: 0.25 });
    const health = runDataHealthAudit(job, rec, 'SI');

    const anonCtx = buildGroundedJobContext(job, rec, health, 'SI', true);
    expect(anonCtx).toContain('[Redacted Job]');
    expect(anonCtx).not.toContain(job.partNumber);
    expect(anonCtx).not.toContain(job.machineName);
    expect(anonCtx).toContain('ABS (Acrylonitrile Butadiene Styrene');
    expect(anonCtx).toContain('Initial startup baseline; slight sink over boss rib.');

    const fullCtx = buildGroundedJobContext(job, rec, health, 'SI', false);
    expect(fullCtx).toContain(job.name);
    expect(fullCtx).toContain(job.partNumber);
    expect(fullCtx).toContain(job.machineName);

    const msgs = buildProcessAuditMessages(job, rec, health, 'SI', true);
    expect(msgs[1].content).toContain('[Redacted Job]');
  });

  it('sanitizes AI-proposed experiment parameters: clamps to bounds, snaps to stepSize, converts US units, and ignores locked params', () => {
    const absJob = {
      ...SAMPLE_JOBS[0],
      parameters: SAMPLE_JOBS[0].parameters.map((p) =>
        p.id === 'melt_temp' ? { ...p, locked: true } : p
      ),
    };
    const anchor = {
      hold_pressure: 600,
      hold_time: 6.5,
      melt_temp: 230,
      mold_temp: 60,
    };

    // Propose hold_pressure way above max (1500 bar -> clamped to 850), valid hold_time, and locked melt_temp (must be ignored!)
    const resolvedSi = sanitizeProposedExperimentParams(
      {
        hold_pressure: 1500,
        hold_time: 7.4,
        melt_temp: 250,
        unknown_param: 99,
      },
      absJob,
      anchor,
      'SI'
    );
    expect(resolvedSi).not.toBeNull();
    expect(resolvedSi!.hold_pressure).toBe(850); // clamped to max 850
    expect(resolvedSi!.hold_time).toBe(7.5); // snapped to stepSize 0.5
    expect(resolvedSi!.melt_temp).toBe(230); // locked param preserved!

    // US units conversion: 140 °F -> 60 °C, 158 °F -> 70 °C on mold_temp
    const resolvedUs = sanitizeProposedExperimentParams(
      { mold_temp: 158 },
      absJob,
      anchor,
      'US'
    );
    expect(resolvedUs).not.toBeNull();
    expect(resolvedUs!.mold_temp).toBeCloseTo(70, 1);
  });

  it('parses fenced JSON review with suggestExclude, valid defect tags, resolvedParamsSi, and prose fallback', () => {
    const job = SAMPLE_JOBS[0];
    const anchor = {
      hold_pressure: 600,
      hold_time: 6.5,
      melt_temp: 230,
      mold_temp: 60,
    };

    const fenced = [
      '```json',
      JSON.stringify({
        executiveSummary: 'T1 note indicates unlogged moisture.',
        hiddenNoteInsights: [
          {
            trialNumber: 1,
            issueType: 'material_moisture',
            summary: 'Silver streaks noted.',
            suggestedDefect: 'splay',
            suggestExclude: true,
            evidenceQuote: 'silver streaks',
          },
          {
            trialNumber: 2,
            issueType: 'process_event',
            summary: 'Invalid defect sanitized.',
            suggestedDefect: 'bogus_defect',
          },
        ],
        biasAndErrorAssessment: ['Small sample size (n=3).'],
        nextExperimentSuggestion: {
          title: 'Test higher hold pressure',
          rationale: 'Recover part weight.',
          suggestedChanges: 'Set Hold Pressure to 640 bar.',
          proposedParams: { hold_pressure: 642 },
        },
        shopFloorChecklist: ['Check resin dryer'],
      }),
      '```',
    ].join('\n');

    const parsed = parseAiProcessReview(
      fenced,
      { provider: 'gemini', model: 'gemini-2.5-flash', anonymized: true },
      { job, anchorParamsSi: anchor, unitSystem: 'SI' }
    );

    expect(parsed.providerUsed).toBe('gemini');
    expect(parsed.anonymized).toBe(true);
    expect(parsed.hiddenNoteInsights[0].suggestedDefect).toBe('splay');
    expect(parsed.hiddenNoteInsights[0].suggestExclude).toBe(true);
    expect(parsed.hiddenNoteInsights[1].suggestedDefect).toBeNull();
    expect(parsed.nextExperimentSuggestion?.resolvedParamsSi?.hold_pressure).toBe(640);

    const prose = parseAiProcessReview(
      'Plain text summary.',
      { provider: 'openai', model: 'gpt-4o-mini', anonymized: false }
    );
    expect(prose.executiveSummary).toBe('Plain text summary.');
    expect(prose.hiddenNoteInsights).toEqual([]);
  });

  it('parses AI smart column mappings while blocking hallucinated IDs and duplicates', () => {
    const absJob = SAMPLE_JOBS[0];
    const headers = ['RunID', 'HldP_psi', 'T_Melt_F', 'PartWt_oz', 'Issue', 'Obs', 'Extra'];
    const rawJson = JSON.stringify({
      mappings: [
        { columnIndex: 0, target: 'trialNumber' },
        { columnIndex: 1, target: 'param:hold_pressure' },
        { columnIndex: 2, target: 'param:melt_temp' },
        { columnIndex: 3, target: 'output:part_weight' },
        { columnIndex: 4, target: 'defects' },
        { columnIndex: 5, target: 'notes' },
        { columnIndex: 6, target: 'param:hold_pressure' },
      ],
      suggestedUnitSystem: 'US',
    });

    const res = parseAiColumnMappings(rawJson, headers, absJob);
    expect(res.suggestedUnitSystem).toBe('US');
    expect(res.mappedCount).toBe(6);
    expect(res.mappings[6]).toEqual({ kind: 'ignore' });
  });

  it('uses higher max_tokens for Anthropic JSON audits and throws on stop_reason=max_tokens', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          stop_reason: 'max_tokens',
          content: [{ type: 'text', text: '```json\n{"executiveSummary": "Cut off' }],
        }),
        { status: 200 }
      )
    );

    await expect(
      callAiProvider(
        {
          enabled: true,
          provider: 'anthropic',
          baseUrl: AI_PROVIDER_CONFIGS.anthropic.defaultBaseUrl,
          model: 'claude-opus-5-5',
          temperature: 0.2,
          rememberApiKey: false,
          anonymizeMetadata: true,
        },
        'sk-ant-test',
        [{ role: 'user', content: 'audit' }],
        { jsonMode: true },
        mockFetch
      )
    ).rejects.toThrow(/max_tokens/i);

    const body = JSON.parse(String(mockFetch.mock.calls[0][1]?.body));
    expect(body.max_tokens).toBe(8192);
  });

  it('extracts JSON wrapped in prose/fences with trailing commas and never dumps raw json markup on truncation', () => {
    const wrappedWithTrailingComma = [
      'Here is the audit result:',
      '```json',
      '{"executiveSummary": "Clean fit overall.", "biasAndErrorAssessment": ["Note A",],}',
      '```',
      'Let me know if you want more detail.',
    ].join('\n');

    const ok = parseAiProcessReview(wrappedWithTrailingComma, {
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      anonymized: true,
    });
    expect(ok.executiveSummary).toBe('Clean fit overall.');
    expect(ok.biasAndErrorAssessment).toEqual(['Note A']);

    const truncated = '```json\n{\n  "executiveSummary": "Run T4 looks noisy.",\n  "hiddenNoteInsights": [{"trialNumber": 4';
    const recovered = parseAiProcessReview(truncated, {
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      anonymized: true,
    });
    expect(recovered.executiveSummary).toBe('Run T4 looks noisy.');
    expect(recovered.biasAndErrorAssessment[0]).toMatch(/truncated or contained invalid JSON/i);

    const brokenNoSummary = '```json\n{\n  "hiddenNoteInsights": [';
    const fallback = parseAiProcessReview(brokenNoSummary, {
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      anonymized: true,
    });
    expect(fallback.executiveSummary).not.toContain('```');
    expect(fallback.executiveSummary).not.toContain('{');
  });
});
