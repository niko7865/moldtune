import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { SAMPLE_JOBS } from '../data/sampleJobs';
import {
  AI_PROVIDER_CONFIGS,
  clearStoredApiKey,
  DEFAULT_AI_SETTINGS,
  loadStoredApiKey,
  saveStoredApiKey,
  validateEndpointUrl,
} from '../engine/aiClient';
import { runDataHealthAudit } from '../engine/diagnostics';
import { runOptimization } from '../engine/optimizer';
import {
  AiProvider,
  AiSettings,
  DataHealthReport,
  MoldingJob,
  OptimizationRecommendation,
  OptimizationSettings,
  TrialRun,
  UnitSystem,
} from '../types/molding';

const STORAGE_KEY = 'moldtune_app_state_v1';

interface PersistedState {
  jobs: MoldingJob[];
  activeJobId: string;
  unitSystem: UnitSystem;
  optimizationSettings: OptimizationSettings;
  aiSettings: AiSettings;
}

const VALID_AI_PROVIDERS = new Set<AiProvider>([
  'gemini',
  'openai',
  'anthropic',
  'openai_compat',
]);

function hydrateAiSettings(raw?: Partial<AiSettings>): AiSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_AI_SETTINGS };
  }
  const provider: AiProvider =
    raw.provider && VALID_AI_PROVIDERS.has(raw.provider)
      ? raw.provider
      : DEFAULT_AI_SETTINGS.provider;
  const cfg = AI_PROVIDER_CONFIGS[provider];
  const candidateUrl =
    typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
      ? raw.baseUrl.trim()
      : cfg.defaultBaseUrl;
  const endpointCheck = validateEndpointUrl(candidateUrl);

  return {
    enabled: Boolean(raw.enabled),
    provider,
    baseUrl: endpointCheck.ok ? endpointCheck.normalizedUrl : cfg.defaultBaseUrl,
    model: typeof raw.model === 'string' ? raw.model : cfg.defaultModel,
    temperature:
      typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
        ? Math.max(0, Math.min(1, raw.temperature))
        : DEFAULT_AI_SETTINGS.temperature,
    rememberApiKey: Boolean(raw.rememberApiKey),
    anonymizeMetadata:
      typeof raw.anonymizeMetadata === 'boolean' ? raw.anonymizeMetadata : true,
  };
}

function cloneSampleJobs(): MoldingJob[] {
  return JSON.parse(JSON.stringify(SAMPLE_JOBS)) as MoldingJob[];
}

function loadInitialState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (Array.isArray(parsed.jobs) && parsed.jobs.length > 0) {
        const activeId =
          parsed.activeJobId && parsed.jobs.some((j) => j.id === parsed.activeJobId)
            ? parsed.activeJobId
            : parsed.jobs[0].id;
        return {
          jobs: parsed.jobs,
          activeJobId: activeId,
          unitSystem: parsed.unitSystem === 'US' ? 'US' : 'SI',
          optimizationSettings: {
            mode: parsed.optimizationSettings?.mode === 'multi' ? 'multi' : 'single',
            maxStepFraction:
              typeof parsed.optimizationSettings?.maxStepFraction === 'number'
                ? Math.max(0.05, Math.min(1, parsed.optimizationSettings.maxStepFraction))
                : 0.25,
          },
          aiSettings: hydrateAiSettings(
            (parsed as { aiSettings?: Partial<AiSettings> }).aiSettings
          ),
        };
      }
    }
  } catch {
    // Fall back to sample jobs on corrupted localStorage
  }

  const samples = cloneSampleJobs();
  return {
    jobs: samples,
    activeJobId: samples[0].id,
    unitSystem: 'SI',
    optimizationSettings: {
      mode: 'single',
      maxStepFraction: 0.25,
    },
    aiSettings: { ...DEFAULT_AI_SETTINGS },
  };
}

export type ActiveTab = 'optimize' | 'trials' | 'analysis' | 'setup';

interface JobContextValue {
  jobs: MoldingJob[];
  activeJob: MoldingJob;
  unitSystem: UnitSystem;
  optimizationSettings: OptimizationSettings;
  aiSettings: AiSettings;
  aiApiKey: string;
  recommendation: OptimizationRecommendation;
  dataHealth: DataHealthReport;
  activeTab: ActiveTab;
  draftTrialParams: Record<string, number> | null;
  whatIfParams: Record<string, number> | null;
  setActiveTab: (tab: ActiveTab) => void;
  setUnitSystem: (sys: UnitSystem) => void;
  setOptimizationSettings: (updater: Partial<OptimizationSettings>) => void;
  setAiSettings: (updater: Partial<AiSettings>) => void;
  setAiApiKey: (key: string) => void;
  clearAiApiKey: () => void;
  selectJob: (jobId: string) => void;
  createJob: (job: MoldingJob) => void;
  updateActiveJob: (updater: (prev: MoldingJob) => MoldingJob) => void;
  deleteJob: (jobId: string) => void;
  duplicateActiveJob: () => void;
  resetSampleJobs: () => void;
  addTrial: (trialInput: Omit<TrialRun, 'id' | 'trialNumber' | 'timestamp'>) => TrialRun;
  updateTrial: (trialId: string, updater: Partial<TrialRun>) => void;
  deleteTrial: (trialId: string) => void;
  importTrials: (trials: TrialRun[]) => void;
  applyParamsToTrialForm: (params: Record<string, number>) => void;
  openInWhatIf: (params: Record<string, number>) => void;
  setWhatIfParams: (params: Record<string, number> | null) => void;
  clearDraftTrialParams: () => void;
}

const JobContext = createContext<JobContextValue | null>(null);

export function JobProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<PersistedState>(() => loadInitialState());
  const [aiApiKeyState, setAiApiKeyState] = useState<string>(() =>
    loadStoredApiKey(state.aiSettings.provider, state.aiSettings.rememberApiKey)
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>('optimize');
  const [draftTrialParams, setDraftTrialParams] = useState<Record<string, number> | null>(null);
  const [whatIfParams, setWhatIfParams] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors gracefully
    }
  }, [state]);

  const activeJob = useMemo(() => {
    return state.jobs.find((j) => j.id === state.activeJobId) ?? state.jobs[0];
  }, [state.jobs, state.activeJobId]);

  const recommendation = useMemo(
    () => runOptimization(activeJob, state.optimizationSettings),
    [activeJob, state.optimizationSettings]
  );

  const dataHealth = useMemo(
    () => runDataHealthAudit(activeJob, recommendation, state.unitSystem),
    [activeJob, recommendation, state.unitSystem]
  );

  const selectJob = useCallback((jobId: string) => {
    setState((prev) => ({
      ...prev,
      activeJobId: jobId,
    }));
    setDraftTrialParams(null);
    setWhatIfParams(null);
  }, []);

  const setUnitSystem = useCallback((unitSystem: UnitSystem) => {
    setState((prev) => ({ ...prev, unitSystem }));
  }, []);

  const setOptimizationSettings = useCallback((updater: Partial<OptimizationSettings>) => {
    setState((prev) => ({
      ...prev,
      optimizationSettings: {
        ...prev.optimizationSettings,
        ...updater,
      },
    }));
  }, []);

  const setAiSettings = useCallback(
    (updater: Partial<AiSettings>) => {
      const prevProvider = state.aiSettings.provider;
      const nextProvider = updater.provider ?? prevProvider;
      const nextRemember =
        updater.rememberApiKey !== undefined
          ? updater.rememberApiKey
          : state.aiSettings.rememberApiKey;

      setState((prev) => ({
        ...prev,
        aiSettings: {
          ...prev.aiSettings,
          ...updater,
        },
      }));

      if (nextProvider !== prevProvider) {
        const reloaded = loadStoredApiKey(nextProvider, nextRemember);
        setAiApiKeyState(reloaded);
      } else if (updater.rememberApiKey !== undefined) {
        saveStoredApiKey(nextProvider, aiApiKeyState, nextRemember);
      }
    },
    [state.aiSettings.provider, state.aiSettings.rememberApiKey, aiApiKeyState]
  );

  const setAiApiKey = useCallback(
    (key: string) => {
      setAiApiKeyState(key);
      saveStoredApiKey(
        state.aiSettings.provider,
        key,
        state.aiSettings.rememberApiKey
      );
    },
    [state.aiSettings.provider, state.aiSettings.rememberApiKey]
  );

  const clearAiApiKey = useCallback(() => {
    setAiApiKeyState('');
    clearStoredApiKey(state.aiSettings.provider);
  }, [state.aiSettings.provider]);

  const createJob = useCallback((job: MoldingJob) => {
    setState((prev) => ({
      ...prev,
      jobs: [job, ...prev.jobs],
      activeJobId: job.id,
    }));
    setDraftTrialParams(null);
    setWhatIfParams(null);
  }, []);

  const updateActiveJob = useCallback((updater: (prev: MoldingJob) => MoldingJob) => {
    setState((prev) => ({
      ...prev,
      jobs: prev.jobs.map((j) =>
        j.id === prev.activeJobId
          ? { ...updater(j), updatedAt: new Date().toISOString() }
          : j
      ),
    }));
  }, []);

  const deleteJob = useCallback((jobId: string) => {
    setState((prev) => {
      const remaining = prev.jobs.filter((j) => j.id !== jobId);
      if (remaining.length === 0) {
        const samples = cloneSampleJobs();
        return { ...prev, jobs: samples, activeJobId: samples[0].id };
      }
      const nextActive =
        prev.activeJobId === jobId ? remaining[0].id : prev.activeJobId;
      return { ...prev, jobs: remaining, activeJobId: nextActive };
    });
    setDraftTrialParams(null);
    setWhatIfParams(null);
  }, []);

  const duplicateActiveJob = useCallback(() => {
    const now = new Date().toISOString();
    const copy: MoldingJob = {
      ...(JSON.parse(JSON.stringify(activeJob)) as MoldingJob),
      id: `job-${Date.now()}`,
      name: `${activeJob.name} (Copy)`,
      createdAt: now,
      updatedAt: now,
    };
    createJob(copy);
  }, [activeJob, createJob]);

  const resetSampleJobs = useCallback(() => {
    const samples = cloneSampleJobs();
    setState((prev) => ({
      ...prev,
      jobs: [
        ...samples,
        ...prev.jobs.filter((j) => !samples.some((s) => s.id === j.id)),
      ],
      activeJobId: samples[0].id,
    }));
    setDraftTrialParams(null);
    setWhatIfParams(null);
  }, []);

  const addTrial = useCallback(
    (trialInput: Omit<TrialRun, 'id' | 'trialNumber' | 'timestamp'>): TrialRun => {
      let created!: TrialRun;
      updateActiveJob((job) => {
        const maxNum = job.trials.reduce((m, t) => Math.max(m, t.trialNumber), 0);
        created = {
          ...trialInput,
          id: `trial-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          trialNumber: maxNum + 1,
          timestamp: new Date().toISOString(),
        };
        return {
          ...job,
          trials: [...job.trials, created],
        };
      });
      return created;
    },
    [updateActiveJob]
  );

  const updateTrial = useCallback(
    (trialId: string, updater: Partial<TrialRun>) => {
      updateActiveJob((job) => ({
        ...job,
        trials: job.trials.map((t) => (t.id === trialId ? { ...t, ...updater } : t)),
      }));
    },
    [updateActiveJob]
  );

  const deleteTrial = useCallback(
    (trialId: string) => {
      updateActiveJob((job) => ({
        ...job,
        trials: job.trials.filter((t) => t.id !== trialId),
      }));
    },
    [updateActiveJob]
  );

  const importTrials = useCallback(
    (trials: TrialRun[]) => {
      updateActiveJob((job) => ({
        ...job,
        trials: [...job.trials, ...trials],
      }));
    },
    [updateActiveJob]
  );

  const applyParamsToTrialForm = useCallback((params: Record<string, number>) => {
    setDraftTrialParams({ ...params });
    setActiveTab('optimize');
  }, []);

  const openInWhatIf = useCallback((params: Record<string, number>) => {
    setWhatIfParams({ ...params });
    setActiveTab('analysis');
  }, []);

  const clearDraftTrialParams = useCallback(() => {
    setDraftTrialParams(null);
  }, []);

  const value: JobContextValue = {
    jobs: state.jobs,
    activeJob,
    unitSystem: state.unitSystem,
    optimizationSettings: state.optimizationSettings,
    aiSettings: state.aiSettings,
    aiApiKey: aiApiKeyState,
    recommendation,
    dataHealth,
    activeTab,
    draftTrialParams,
    whatIfParams,
    setActiveTab,
    setUnitSystem,
    setOptimizationSettings,
    setAiSettings,
    setAiApiKey,
    clearAiApiKey,
    selectJob,
    createJob,
    updateActiveJob,
    deleteJob,
    duplicateActiveJob,
    resetSampleJobs,
    addTrial,
    updateTrial,
    deleteTrial,
    importTrials,
    applyParamsToTrialForm,
    openInWhatIf,
    setWhatIfParams,
    clearDraftTrialParams,
  };

  return <JobContext.Provider value={value}>{children}</JobContext.Provider>;
}

export function useJobStore(): JobContextValue {
  const ctx = useContext(JobContext);
  if (!ctx) {
    throw new Error('useJobStore must be used inside JobProvider');
  }
  return ctx;
}
