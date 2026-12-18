export type UnitSystem = 'SI' | 'US';

export type UnitQuantity =
  | 'temp'
  | 'pressure'
  | 'speed'
  | 'distance'
  | 'time'
  | 'weight'
  | 'rpm'
  | 'percent'
  | 'custom';

export type ParameterCategory =
  | 'thermal'
  | 'fill'
  | 'pack_hold'
  | 'cooling'
  | 'plasticizing'
  | 'custom';

export type ResponseCategory =
  | 'part_weight'
  | 'dimension'
  | 'warpage'
  | 'cycle_time'
  | 'appearance'
  | 'custom';

export type GoalType = 'target' | 'minimize' | 'maximize';

export type DefectType =
  | 'flash'
  | 'short_shot'
  | 'sink_marks'
  | 'warpage'
  | 'burn_marks'
  | 'jetting'
  | 'splay'
  | 'voids';

export type AdjustmentMode = 'single' | 'multi';

export type ConfidenceLevel = 'heuristic' | 'early_model' | 'data_modeled';

export interface ProcessParameter {
  id: string;
  name: string;
  shortName: string;
  category: ParameterCategory;
  quantity: UnitQuantity;
  customUnit?: string;
  /** Canonical SI min bound */
  min: number;
  /** Canonical SI max bound */
  max: number;
  /** Canonical SI practical machine adjustment increment */
  stepSize: number;
  active: boolean;
  locked: boolean;
}

export interface TargetOutput {
  id: string;
  name: string;
  shortName: string;
  category: ResponseCategory;
  quantity: UnitQuantity;
  customUnit?: string;
  goal: GoalType;
  /** Target value in canonical SI units (for 'target', or acceptable threshold for 'minimize'/'maximize') */
  target: number;
  /** Acceptable +/- tolerance in canonical SI units (or upper/lower allowance for min/max) */
  tolerance: number;
  /** Priority weight >= 0.1 */
  weight: number;
}

export interface TrialRun {
  id: string;
  trialNumber: number;
  timestamp: string;
  /** Parameter values stored in canonical SI units keyed by parameter id */
  params: Record<string, number>;
  /** Measured output values stored in canonical SI units keyed by output id */
  outputs: Record<string, number>;
  defects: DefectType[];
  notes: string;
  excluded?: boolean;
}

export interface MoldingJob {
  id: string;
  name: string;
  partNumber: string;
  resinId: string;
  machineName: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  parameters: ProcessParameter[];
  outputs: TargetOutput[];
  trials: TrialRun[];
}

export interface ResinPreset {
  id: string;
  name: string;
  fullName: string;
  family: string;
  /** Recommended melt temperature window in °C */
  meltMin: number;
  meltMax: number;
  /** Recommended mold temperature window in °C */
  moldMin: number;
  moldMax: number;
  /** Typical holding pressure range in bar */
  holdPressureMin: number;
  holdPressureMax: number;
  shrinkagePercent: string;
  notes: string;
}

export interface DefectInfo {
  id: DefectType;
  label: string;
  shortLabel: string;
  description: string;
  typicalCauses: string;
}

export interface OptimizationSettings {
  mode: AdjustmentMode;
  /** Maximum fraction of each parameter's [min, max] range allowed per trial step (0.05..1.0) */
  maxStepFraction: number;
}

export interface SensitivityItem {
  paramId: string;
  paramName: string;
  shortName: string;
  /** Signed normalized impact in [-1, 1] relative to output tolerance/spread */
  signedImpact: number;
  /** Relative absolute importance share summing to 100 across varied parameters */
  importancePercent: number;
  /** Physical change in canonical SI output per 1 canonical SI stepSize of this parameter */
  effectPerStepSi: number;
}

export interface TargetModelSummary {
  outputId: string;
  outputName: string;
  modelType: 'heuristic' | 'constant' | 'linear' | 'quadratic';
  sampleCount: number;
  r2: number;
  mae: number;
  rmse: number;
  loocvRmse: number;
  selectedLambda: number;
  variedParamIds: string[];
  sensitivities: SensitivityItem[];
  /** Pooled run-to-run standard deviation from repeated settings (null when no repeats) */
  pureErrorSd?: number | null;
  pureErrorDf?: number;
  /** Parameters that received a curvature (squared) term */
  curvatureParamIds?: string[];
}

export interface TargetPrediction {
  outputId: string;
  predictedMean: number;
  uncertainty: number;
  desirability: number;
  inSpec: boolean;
  anchorValue?: number;
}

export interface SingleMoveAlternative {
  paramId: string;
  paramName: string;
  shortName: string;
  currentValue: number;
  recommendedValue: number;
  delta: number;
  source: 'model' | 'heuristic';
  predictedScore: number;
  scoreGain: number;
  defectRisk: number;
  predictions: TargetPrediction[];
  rationale: string;
}

export interface OptimizationRecommendation {
  confidenceLevel: ConfidenceLevel;
  confidenceLabel: string;
  statusBanner: string;
  mode: AdjustmentMode;
  anchorTrialId: string | null;
  anchorTrialNumber: number | null;
  /** Number of repeated runs pooled into the anchor's measured values */
  anchorReplicateCount?: number;
  anchorCompositeScore: number;
  anchorInSpecCount: number;
  totalTargets: number;
  currentParams: Record<string, number>;
  recommendedParams: Record<string, number>;
  deltas: Record<string, number>;
  predictedCompositeScore: number;
  predictedPenalizedScore: number;
  defectRisk: number;
  defectWarning: string | null;
  predictions: TargetPrediction[];
  rationale: string[];
  singleMoveAlternatives: SingleMoveAlternative[];
  modelSummaries: TargetModelSummary[];
  /** Best clean trial ID if one exists */
  bestCleanTrialId: string | null;
  bestCleanTrialNumber: number | null;
}

export interface ResponseSlicePoint {
  paramValue: number;
  predictedMean: number;
  lowerBand: number;
  upperBand: number;
}

export interface HeatmapCell {
  xValue: number;
  yValue: number;
  desirability: number;
  penalizedScore: number;
  defectRisk: number;
  inSpecAll: boolean;
}

export interface HeatmapData {
  xParamId: string;
  yParamId: string;
  xValues: number[];
  yValues: number[];
  cells: HeatmapCell[][];
}

export interface TrialFitResidual {
  trialId: string;
  trialNumber: number;
  observed: number;
  predicted: number;
  residual: number;
  leverage: number;
  looResidual: number;
  studentizedResidual: number;
  cooksDistance: number;
}

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export type DiagnosticCategory =
  | 'outlier'
  | 'leverage'
  | 'collinearity'
  | 'physics'
  | 'drift'
  | 'repeatability'
  | 'bounds'
  | 'extrapolation'
  | 'import';

export interface DiagnosticFinding {
  id: string;
  severity: DiagnosticSeverity;
  category: DiagnosticCategory;
  title: string;
  detail: string;
  suggestion: string;
  trialIds?: string[];
  paramIds?: string[];
  outputIds?: string[];
  metricLabel?: string;
}

export interface TrialFlagSummary {
  trialId: string;
  highestSeverity: DiagnosticSeverity;
  findings: DiagnosticFinding[];
}

export interface CollinearPair {
  paramAId: string;
  paramAName: string;
  paramBId: string;
  paramBName: string;
  correlation: number;
}

export interface DataHealthReport {
  status: 'healthy' | 'caution' | 'issues';
  healthScore: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  findings: DiagnosticFinding[];
  trialFlags: Record<string, TrialFlagSummary>;
  collinearPairs: CollinearPair[];
  vifs: Record<string, number>;
}

export type AiProvider = 'gemini' | 'openai' | 'anthropic' | 'openai_compat';

export interface AiSettings {
  enabled: boolean;
  provider: AiProvider;
  baseUrl: string;
  model: string;
  temperature: number;
  rememberApiKey: boolean;
  anonymizeMetadata: boolean;
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiNoteInsight {
  trialNumber: number | null;
  issueType:
    | 'hidden_confounder'
    | 'untagged_defect'
    | 'material_moisture'
    | 'process_event'
    | 'data_quality';
  summary: string;
  suggestedDefect?: DefectType | null;
  suggestExclude?: boolean;
  evidenceQuote?: string;
}

export interface AiDeconfoundingExperiment {
  title: string;
  rationale: string;
  suggestedChanges: string;
  resolvedParamsSi?: Record<string, number> | null;
}

export interface AiProcessReviewResult {
  generatedAt: string;
  providerUsed: AiProvider;
  modelUsed: string;
  anonymized: boolean;
  executiveSummary: string;
  hiddenNoteInsights: AiNoteInsight[];
  biasAndErrorAssessment: string[];
  nextExperimentSuggestion: AiDeconfoundingExperiment | null;
  shopFloorChecklist: string[];
}
