import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  MessageSquare,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Tag,
  Trash2,
} from 'lucide-react';
import { DEFECT_CATALOG } from '../data/presets';
import {
  AI_PROVIDER_CONFIGS,
  callAiProvider,
  CUSTOM_ENDPOINT_PRESETS,
  listProviderModels,
  validateEndpointUrl,
} from '../engine/aiClient';
import {
  buildCopilotChatMessages,
  buildProcessAuditMessages,
  parseAiProcessReview,
} from '../engine/aiPrompts';
import { useJobStore } from '../store/JobContext';
import {
  AiChatMessage,
  AiNoteInsight,
  AiProcessReviewResult,
  AiProvider,
} from '../types/molding';
import { formatValue, getUnitLabel } from '../utils/units';

const ISSUE_TYPE_LABELS: Record<AiNoteInsight['issueType'], string> = {
  hidden_confounder: 'Hidden Confounder',
  untagged_defect: 'Untagged Defect',
  material_moisture: 'Material / Moisture',
  process_event: 'Process Event',
  data_quality: 'Data Quality',
};

const STARTER_PROMPTS = [
  'Audit trial notes for hidden issues',
  'Why are targets conflicting?',
  'Best next de-confounding trial?',
  'Explain Phase 1 warnings simply',
];

const PROVIDER_ORDER: AiProvider[] = ['gemini', 'openai', 'anthropic', 'openai_compat'];

export function AiCopilotPanel() {
  const {
    activeJob,
    unitSystem,
    recommendation,
    dataHealth,
    aiSettings,
    aiApiKey,
    setAiSettings,
    setAiApiKey,
    clearAiApiKey,
    updateTrial,
    openInWhatIf,
    applyParamsToTrialForm,
  } = useJobStore();

  const endpointCheck = useMemo(
    () => validateEndpointUrl(aiSettings.baseUrl),
    [aiSettings.baseUrl]
  );
  const providerConfig = AI_PROVIDER_CONFIGS[aiSettings.provider];
  const needsApiKey =
    !(aiSettings.provider === 'openai_compat' && endpointCheck.ok && endpointCheck.isLocal);

  const [expanded, setExpanded] = useState(aiSettings.enabled);
  const [configOpen, setConfigOpen] = useState(
    aiSettings.enabled && (!aiSettings.model.trim() || (needsApiKey && !aiApiKey.trim()))
  );
  const [showKey, setShowKey] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState<'audit' | 'chat'>('audit');

  // Connection & loaded models state
  const [loadedModels, setLoadedModels] = useState<string[]>([]);
  const [testingConn, setTestingConn] = useState(false);
  const [connStatus, setConnStatus] = useState<'idle' | 'ok' | 'error'>('idle');
  const [connMessage, setConnMessage] = useState<string | null>(null);

  // Audit & Chat state (scoped per activeJob.id)
  const [auditResult, setAuditResult] = useState<AiProcessReviewResult | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [chatHistory, setChatHistory] = useState<AiChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsGenerating(false);
    setAuditResult(null);
    setAuditError(null);
    setChatHistory([]);
    setChatError(null);
  }, [activeJob.id]);

  useEffect(() => {
    setLoadedModels([]);
    setConnStatus('idle');
    setConnMessage(null);
  }, [aiSettings.provider]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const modelChoices = useMemo(() => {
    const merged = Array.from(
      new Set([...loadedModels, ...providerConfig.suggestedModels])
    ).filter(Boolean);
    return merged;
  }, [loadedModels, providerConfig.suggestedModels]);

  const hasValidKey = !needsApiKey || aiApiKey.trim().length > 0;
  const canRunAi =
    aiSettings.enabled &&
    endpointCheck.ok &&
    hasValidKey &&
    aiSettings.model.trim().length > 0;

  const handleProviderChange = (nextProvider: AiProvider) => {
    const cfg = AI_PROVIDER_CONFIGS[nextProvider];
    setCustomModelMode(false);
    setAiSettings({
      provider: nextProvider,
      baseUrl: cfg.defaultBaseUrl,
      model: cfg.defaultModel,
    });
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setConnStatus('idle');
    setConnMessage(null);
    try {
      const models = await listProviderModels(
        { provider: aiSettings.provider, baseUrl: aiSettings.baseUrl },
        aiApiKey
      );
      setLoadedModels(models);
      setConnStatus('ok');
      setConnMessage(
        models.length > 0
          ? `Connected to ${providerConfig.label} — ${models.length} ${
              models.length === 1 ? 'model' : 'models'
            } available.`
          : `Connected to ${providerConfig.label}, no models listed.`
      );
      if (models.length > 0 && !aiSettings.model.trim()) {
        setAiSettings({ model: models[0] });
      }
    } catch (err) {
      setConnStatus('error');
      setConnMessage(err instanceof Error ? err.message : 'Failed to connect to AI provider.');
    } finally {
      setTestingConn(false);
    }
  };

  const handleCopyPrompt = async () => {
    const msgs = buildProcessAuditMessages(
      activeJob,
      recommendation,
      dataHealth,
      unitSystem,
      aiSettings.anonymizeMetadata
    );
    const fullText = `[SYSTEM]\n${msgs[0].content}\n\n[USER]\n${msgs[1].content}`;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2000);
    } catch {
      setAuditError('Clipboard write failed — copy permissions may be restricted in this browser.');
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsGenerating(false);
  };

  const handleRunAudit = async () => {
    if (!canRunAi || isGenerating) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsGenerating(true);
    setAuditError(null);

    try {
      const messages = buildProcessAuditMessages(
        activeJob,
        recommendation,
        dataHealth,
        unitSystem,
        aiSettings.anonymizeMetadata
      );
      const raw = await callAiProvider(aiSettings, aiApiKey, messages, {
        jsonMode: true,
        signal: controller.signal,
      });
      const parsed = parseAiProcessReview(
        raw,
        {
          provider: aiSettings.provider,
          model: aiSettings.model.trim(),
          anonymized: aiSettings.anonymizeMetadata,
        },
        {
          job: activeJob,
          anchorParamsSi: recommendation.currentParams,
          unitSystem,
        }
      );
      setAuditResult(parsed);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'AI process audit failed.');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setIsGenerating(false);
    }
  };

  const handleSendChat = async (questionOverride?: string) => {
    const question = (questionOverride ?? chatInput).trim();
    if (!question || !canRunAi || isGenerating) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const nextHistory: AiChatMessage[] = [...chatHistory, { role: 'user', content: question }];
    setChatHistory(nextHistory);
    if (!questionOverride) setChatInput('');
    setChatError(null);
    setIsGenerating(true);

    try {
      const messages = buildCopilotChatMessages(
        activeJob,
        recommendation,
        dataHealth,
        unitSystem,
        chatHistory,
        question,
        aiSettings.anonymizeMetadata
      );
      const reply = await callAiProvider(aiSettings, aiApiKey, messages, {
        jsonMode: false,
        signal: controller.signal,
      });
      setChatHistory([...nextHistory, { role: 'assistant', content: reply }]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'AI chat request failed.');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setIsGenerating(false);
    }
  };

  const activeParams = useMemo(
    () => activeJob.parameters.filter((p) => p.active),
    [activeJob.parameters]
  );

  return (
    <section className="card" aria-label="AI Process Copilot">
      <div className="card-header">
        <div className="card-title-group">
          <Bot size={18} color="var(--accent)" />
          <div>
            <h2 className="card-title">AI Process Copilot (BYO API Key)</h2>
            <p className="card-subtitle">
              Optional AI review for trial-note mining, Phase 1 bias interpretation, and grounded engineering Q&amp;A
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {endpointCheck.ok && endpointCheck.isLocal ? (
            <span className="badge badge-success">
              <ShieldCheck size={11} />
              Local Endpoint
            </span>
          ) : aiSettings.anonymizeMetadata ? (
            <span
              className="badge badge-success"
              title="Job Name, Part #, Machine Name, and Job Notes are redacted before sending"
            >
              <ShieldCheck size={11} />
              Anonymized IDs
            </span>
          ) : (
            <span className="badge badge-warn">Full Job Metadata</span>
          )}

          {aiSettings.enabled && aiSettings.model.trim() && (
            <span className="badge badge-info mono">
              {providerConfig.label} · {aiSettings.model.trim()}
            </span>
          )}

          <button
            id="btn-toggle-ai-copilot"
            type="button"
            className="btn btn-sm"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
          >
            {expanded ? (
              <>
                <ChevronUp size={14} />
                Hide Copilot
              </>
            ) : (
              <>
                <ChevronDown size={14} />
                {aiSettings.enabled ? 'Open Copilot' : 'Connect AI Provider'}
              </>
            )}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="card-body stack-gap" style={{ gap: 14 }}>
          {/* Top Bar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <input
                  id="chk-enable-ai"
                  type="checkbox"
                  checked={aiSettings.enabled}
                  onChange={(e) => {
                    const nextEnabled = e.target.checked;
                    setAiSettings({ enabled: nextEnabled });
                    if (nextEnabled && (!aiSettings.model.trim() || (needsApiKey && !aiApiKey.trim()))) {
                      setConfigOpen(true);
                    }
                  }}
                />
                Enable AI Copilot
              </label>

              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setConfigOpen((v) => !v)}
              >
                <Settings2 size={13} />
                {configOpen ? 'Hide Provider Setup' : 'Provider & API Key'}
              </button>

              <button
                type="button"
                className="btn btn-sm"
                onClick={handleCopyPrompt}
                title="Copy full grounded job + Phase 1 audit prompt to paste into any external AI chat"
              >
                {copiedPrompt ? <Check size={13} color="var(--success)" /> : <Copy size={13} />}
                {copiedPrompt ? 'Copied!' : 'Copy Grounded Prompt'}
              </button>
            </div>

            <div className="segmented" role="group" aria-label="Copilot workspace mode">
              <button
                type="button"
                className={`segmented-btn ${workspaceMode === 'audit' ? 'active' : ''}`}
                onClick={() => setWorkspaceMode('audit')}
              >
                Process &amp; Notes Audit
              </button>
              <button
                type="button"
                className={`segmented-btn ${workspaceMode === 'chat' ? 'active' : ''}`}
                onClick={() => setWorkspaceMode('chat')}
              >
                Ask AI Copilot
              </button>
            </div>
          </div>

          {/* Provider & API Key Setup Box */}
          {configOpen && (
            <div className="ai-config-box">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div className="segmented" role="group" aria-label="AI service provider">
                  {PROVIDER_ORDER.map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      className={`segmented-btn ${
                        aiSettings.provider === pid ? 'active' : ''
                      }`}
                      onClick={() => handleProviderChange(pid)}
                    >
                      {AI_PROVIDER_CONFIGS[pid].label}
                    </button>
                  ))}
                </div>

                {aiSettings.provider === 'openai_compat' && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {CUSTOM_ENDPOINT_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setAiSettings({ baseUrl: preset.baseUrl })}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="form-grid" style={{ alignItems: 'end' }}>
                <div className="field">
                  <label className="field-label" htmlFor="ai-api-key">
                    <span>
                      <KeyRound size={12} style={{ verticalAlign: '-1px', marginRight: 4 }} />
                      {providerConfig.label} API Key
                      {!needsApiKey ? ' (optional for localhost)' : ''}
                    </span>
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      id="ai-api-key"
                      type={showKey ? 'text' : 'password'}
                      className="input input-sm mono"
                      value={aiApiKey}
                      onChange={(e) => setAiApiKey(e.target.value)}
                      placeholder={providerConfig.apiKeyPlaceholder}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      className="btn btn-icon btn-sm"
                      onClick={() => setShowKey((v) => !v)}
                      title={showKey ? 'Hide API key' : 'Show API key'}
                      aria-label={showKey ? 'Hide API key' : 'Show API key'}
                    >
                      {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                    {aiApiKey && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        onClick={clearAiApiKey}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="ai-model-select">
                    <span>Model</span>
                    {modelChoices.length > 0 && (
                      <button
                        type="button"
                        style={{
                          border: 'none',
                          background: 'transparent',
                          padding: 0,
                          color: 'var(--accent)',
                          fontSize: 11.5,
                          fontWeight: 600,
                        }}
                        onClick={() => setCustomModelMode((v) => !v)}
                      >
                        {customModelMode ? 'Use list' : 'Custom ID'}
                      </button>
                    )}
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {!customModelMode && modelChoices.length > 0 ? (
                      <select
                        id="ai-model-select"
                        className="select input-sm mono"
                        value={
                          modelChoices.includes(aiSettings.model) ? aiSettings.model : '__custom__'
                        }
                        onChange={(e) => {
                          if (e.target.value === '__custom__') {
                            setCustomModelMode(true);
                          } else {
                            setAiSettings({ model: e.target.value });
                          }
                        }}
                      >
                        {modelChoices.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                        <option value="__custom__">Enter custom model ID…</option>
                      </select>
                    ) : (
                      <input
                        id="ai-model-select"
                        className="input input-sm mono"
                        value={aiSettings.model}
                        onChange={(e) => setAiSettings({ model: e.target.value })}
                        placeholder="Enter model ID"
                      />
                    )}
                    <button
                      id="btn-test-ai-provider"
                      type="button"
                      className="btn btn-sm"
                      disabled={!endpointCheck.ok || !hasValidKey || testingConn}
                      onClick={handleTestConnection}
                    >
                      <RefreshCw size={13} />
                      {testingConn ? 'Testing…' : 'Test & Load Models'}
                    </button>
                  </div>
                </div>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="ai-base-url">
                  API Base URL
                </label>
                <input
                  id="ai-base-url"
                  className="input input-sm mono"
                  value={aiSettings.baseUrl}
                  onChange={(e) => setAiSettings({ baseUrl: e.target.value })}
                />
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 18,
                  flexWrap: 'wrap',
                  fontSize: 12.5,
                }}
              >
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    id="chk-remember-api-key"
                    type="checkbox"
                    checked={aiSettings.rememberApiKey}
                    onChange={(e) => setAiSettings({ rememberApiKey: e.target.checked })}
                  />
                  Remember API key in this browser (unchecked = session-only, never exported in job JSON)
                </label>

                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    id="chk-anonymize-metadata"
                    type="checkbox"
                    checked={aiSettings.anonymizeMetadata}
                    onChange={(e) => setAiSettings({ anonymizeMetadata: e.target.checked })}
                  />
                  Anonymize Job IDs (redact Job Name, Part #, Machine, and Job Notes)
                </label>
              </div>

              {!endpointCheck.ok && (
                <div className="status-banner danger" style={{ marginBottom: 0 }}>
                  <span>{endpointCheck.error}</span>
                </div>
              )}

              {connMessage && (
                <div
                  className={`status-banner ${connStatus === 'ok' ? 'success' : 'warn'}`}
                  style={{ marginBottom: 0 }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                    {connStatus === 'ok' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                    {connMessage}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Mode 1: Structured Process & Notes Audit */}
          {workspaceMode === 'audit' && (
            <div className="stack-gap" style={{ gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  id="btn-run-ai-audit"
                  type="button"
                  className="btn btn-primary"
                  disabled={!canRunAi || isGenerating}
                  onClick={handleRunAudit}
                >
                  <Sparkles size={15} />
                  {isGenerating ? 'Auditing Job…' : 'Run AI Audit'}
                </button>

                {isGenerating && (
                  <button type="button" className="btn btn-danger-ghost" onClick={handleStop}>
                    <Square size={13} />
                    Stop
                  </button>
                )}

                {!canRunAi && (
                  <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                    {!aiSettings.enabled
                      ? 'Enable AI Copilot above and enter an API key (or use Copy Grounded Prompt).'
                      : !endpointCheck.ok
                      ? 'Fix the endpoint URL in Provider & API Key setup.'
                      : !hasValidKey
                      ? `Enter your ${providerConfig.label} API key in Provider & API Key setup.`
                      : 'Select or enter a model ID in Provider & API Key setup.'}
                  </span>
                )}
              </div>

              {auditError && (
                <div className="status-banner danger" style={{ marginBottom: 0 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <AlertTriangle size={15} />
                    {auditError}
                  </span>
                </div>
              )}

              {auditResult && (
                <div className="stack-gap" style={{ gap: 12 }}>
                  <div
                    style={{
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-subtle)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 6,
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <strong style={{ fontSize: 13 }}>Executive Engineering Summary</strong>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {auditResult.anonymized && (
                          <span className="badge badge-success">Anonymized</span>
                        )}
                        <span className="badge badge-neutral mono">
                          {AI_PROVIDER_CONFIGS[auditResult.providerUsed].label} ·{' '}
                          {auditResult.modelUsed}
                        </span>
                      </div>
                    </div>
                    <p style={{ margin: 0, fontSize: 13, color: 'var(--text-primary)' }}>
                      {auditResult.executiveSummary}
                    </p>
                  </div>

                  {auditResult.hiddenNoteInsights.length > 0 && (
                    <div className="stack-gap" style={{ gap: 8 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          color: 'var(--text-muted)',
                          textTransform: 'uppercase',
                          letterSpacing: '0.04em',
                        }}
                      >
                        Trial Notes &amp; Hidden Confounders ({auditResult.hiddenNoteInsights.length})
                      </div>
                      {auditResult.hiddenNoteInsights.map((insight, idx) => {
                        const matchedTrial =
                          insight.trialNumber !== null
                            ? activeJob.trials.find((t) => t.trialNumber === insight.trialNumber)
                            : undefined;
                        const suggestedDef = insight.suggestedDefect ?? null;
                        const defectInfo = suggestedDef
                          ? DEFECT_CATALOG.find((d) => d.id === suggestedDef)
                          : undefined;
                        const canTagDefect =
                          Boolean(matchedTrial && suggestedDef) &&
                          !matchedTrial!.defects.includes(suggestedDef!);
                        const canExcludeTrial =
                          Boolean(matchedTrial && insight.suggestExclude) &&
                          !matchedTrial!.excluded;

                        return (
                          <div key={idx} className="ai-insight-card">
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                flexWrap: 'wrap',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                {insight.trialNumber !== null && (
                                  <span className="badge badge-info tabular">
                                    T{insight.trialNumber}
                                  </span>
                                )}
                                <span className="badge badge-warn">
                                  {ISSUE_TYPE_LABELS[insight.issueType]}
                                </span>
                                {defectInfo && (
                                  <span className="badge badge-danger">
                                    Suggested: {defectInfo.shortLabel}
                                  </span>
                                )}
                                {insight.suggestExclude && (
                                  <span className="badge badge-danger">Exclude Candidate</span>
                                )}
                              </div>

                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                {canTagDefect && matchedTrial && suggestedDef && defectInfo && (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() =>
                                      updateTrial(matchedTrial.id, {
                                        defects: [...matchedTrial.defects, suggestedDef],
                                      })
                                    }
                                  >
                                    <Tag size={12} />
                                    Tag {defectInfo.shortLabel} on T{matchedTrial.trialNumber}
                                  </button>
                                )}
                                {canExcludeTrial && matchedTrial && (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-danger-ghost"
                                    onClick={() =>
                                      updateTrial(matchedTrial.id, { excluded: true })
                                    }
                                  >
                                    <Ban size={12} />
                                    Exclude T{matchedTrial.trialNumber} from Model
                                  </button>
                                )}
                              </div>
                            </div>

                            <div style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                              {insight.summary}
                            </div>

                            {insight.evidenceQuote && (
                              <div
                                style={{
                                  fontSize: 12,
                                  color: 'var(--text-muted)',
                                  fontStyle: 'italic',
                                }}
                              >
                                Note evidence: &ldquo;{insight.evidenceQuote}&rdquo;
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {auditResult.biasAndErrorAssessment.length > 0 && (
                    <div>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          color: 'var(--text-muted)',
                          textTransform: 'uppercase',
                          letterSpacing: '0.04em',
                          marginBottom: 6,
                        }}
                      >
                        Bias &amp; Data Quality Assessment
                      </div>
                      <ul className="rationale-list">
                        {auditResult.biasAndErrorAssessment.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {auditResult.nextExperimentSuggestion && (
                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--accent-border)',
                        background: 'var(--accent-soft)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontWeight: 700,
                          fontSize: 13,
                          color: 'var(--accent)',
                          marginBottom: 4,
                        }}
                      >
                        <FlaskConical size={14} />
                        Next De-Confounding / Verification Trial:{' '}
                        {auditResult.nextExperimentSuggestion.title}
                      </div>
                      {auditResult.nextExperimentSuggestion.rationale && (
                        <div style={{ fontSize: 12.5, color: 'var(--text-primary)', marginBottom: 4 }}>
                          {auditResult.nextExperimentSuggestion.rationale}
                        </div>
                      )}
                      {auditResult.nextExperimentSuggestion.suggestedChanges && (
                        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                          <strong>Suggested setup:</strong>{' '}
                          {auditResult.nextExperimentSuggestion.suggestedChanges}
                        </div>
                      )}

                      {auditResult.nextExperimentSuggestion.resolvedParamsSi && (
                        <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--accent-border)' }}>
                          <div
                            style={{
                              display: 'flex',
                              gap: 6,
                              flexWrap: 'wrap',
                              marginBottom: 8,
                            }}
                          >
                            {activeParams
                              .filter((p) => {
                                const proposed =
                                  auditResult.nextExperimentSuggestion!.resolvedParamsSi![p.id];
                                const cur = recommendation.currentParams[p.id];
                                return Number.isFinite(proposed) && Math.abs(proposed - cur) > 1e-6;
                              })
                              .map((p) => {
                                const valSi =
                                  auditResult.nextExperimentSuggestion!.resolvedParamsSi![p.id];
                                const u = getUnitLabel(p.quantity, unitSystem, p.customUnit);
                                return (
                                  <span key={p.id} className="badge badge-info tabular">
                                    {p.shortName}: {formatValue(valSi, p.quantity, unitSystem)} {u}
                                  </span>
                                );
                              })}
                          </div>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() =>
                                openInWhatIf(
                                  auditResult.nextExperimentSuggestion!.resolvedParamsSi!
                                )
                              }
                            >
                              <Sliders size={13} />
                              Explore in What-If
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() =>
                                applyParamsToTrialForm(
                                  auditResult.nextExperimentSuggestion!.resolvedParamsSi!
                                )
                              }
                            >
                              <ArrowRight size={13} />
                              Load into Trial Form
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {auditResult.shopFloorChecklist.length > 0 && (
                    <div>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          color: 'var(--text-muted)',
                          textTransform: 'uppercase',
                          letterSpacing: '0.04em',
                          marginBottom: 6,
                        }}
                      >
                        Shop-Floor Verification Checklist
                      </div>
                      <ul className="ai-checklist">
                        {auditResult.shopFloorChecklist.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Mode 2: Grounded Q&A */}
          {workspaceMode === 'chat' && (
            <div className="stack-gap" style={{ gap: 10 }}>
              <div className="ai-chip-row">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="ai-prompt-chip"
                    disabled={!canRunAi || isGenerating}
                    onClick={() => handleSendChat(prompt)}
                  >
                    <MessageSquare size={12} />
                    {prompt}
                  </button>
                ))}
              </div>

              {chatHistory.length > 0 && (
                <div className="ai-chat-thread">
                  {chatHistory.map((msg, idx) => (
                    <div
                      key={idx}
                      className={`ai-chat-bubble ${msg.role === 'user' ? 'user' : 'assistant'}`}
                    >
                      <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.75, marginBottom: 3 }}>
                        {msg.role === 'user' ? 'You' : `AI (${aiSettings.model})`}
                      </div>
                      <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
                    </div>
                  ))}
                </div>
              )}

              {chatError && (
                <div className="status-banner danger" style={{ marginBottom: 0 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <AlertTriangle size={15} />
                    {chatError}
                  </span>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendChat();
                }}
                style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
              >
                <input
                  id="ai-chat-input"
                  className="input"
                  style={{ flex: 1, minWidth: 220 }}
                  placeholder={
                    canRunAi
                      ? 'Ask about tradeoffs, trial notes, locked parameters, or Phase 1 warnings…'
                      : 'Enable AI Copilot and configure provider/API key above to chat…'
                  }
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  disabled={!canRunAi || isGenerating}
                />
                {isGenerating ? (
                  <button type="button" className="btn btn-danger-ghost" onClick={handleStop}>
                    <Square size={13} />
                    Stop
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={!canRunAi || !chatInput.trim()}
                  >
                    <Send size={14} />
                    Send
                  </button>
                )}
                {chatHistory.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setChatHistory([]);
                      setChatError(null);
                    }}
                    title="Clear chat history"
                  >
                    <Trash2 size={13} />
                    Clear
                  </button>
                )}
              </form>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
