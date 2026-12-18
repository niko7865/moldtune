import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, RotateCcw, Sparkles } from 'lucide-react';
import { checkExtrapolation } from '../../engine/diagnostics';
import { evaluateWhatIf } from '../../engine/optimizer';
import { useJobStore } from '../../store/JobContext';
import {
  formatDelta,
  formatValue,
  fromDisplayValue,
  getDecimals,
  getUnitLabel,
  roundToDecimals,
  toDisplayValue,
} from '../../utils/units';
import { AiCopilotPanel } from '../AiCopilotPanel';
import { DataHealthPanel } from '../DataHealthPanel';
import { OperatingWindowHeatmap } from '../charts/OperatingWindowHeatmap';
import { SensitivityChart } from '../charts/SensitivityChart';

export function AnalysisWhatIfTab() {
  const {
    activeJob,
    unitSystem,
    recommendation,
    whatIfParams,
    setWhatIfParams,
    applyParamsToTrialForm,
  } = useJobStore();

  const activeParams = useMemo(
    () => activeJob.parameters.filter((p) => p.active),
    [activeJob.parameters]
  );

  const [selectedOutputId, setSelectedOutputId] = useState<string>(
    activeJob.outputs[0]?.id ?? ''
  );

  useEffect(() => {
    if (!activeJob.outputs.some((o) => o.id === selectedOutputId)) {
      setSelectedOutputId(activeJob.outputs[0]?.id ?? '');
    }
  }, [activeJob.outputs, selectedOutputId]);

  const currentSimParams = useMemo(() => {
    if (whatIfParams) {
      const merged: Record<string, number> = {};
      for (const p of activeParams) {
        merged[p.id] = Number.isFinite(whatIfParams[p.id])
          ? whatIfParams[p.id]
          : recommendation.recommendedParams[p.id];
      }
      return merged;
    }
    return recommendation.recommendedParams;
  }, [whatIfParams, activeParams, recommendation.recommendedParams]);

  const whatIfEval = useMemo(
    () => evaluateWhatIf(activeJob, currentSimParams),
    [activeJob, currentSimParams]
  );

  const whatIfExtrapolation = useMemo(
    () => checkExtrapolation(activeJob, currentSimParams, unitSystem, 'What-If settings'),
    [activeJob, currentSimParams, unitSystem]
  );

  const selectedOutput =
    activeJob.outputs.find((o) => o.id === selectedOutputId) ?? activeJob.outputs[0];
  const selectedSummary = recommendation.modelSummaries.find(
    (m) => m.outputId === selectedOutput?.id
  );

  const updateSimParam = (paramId: string, valSi: number) => {
    setWhatIfParams({
      ...currentSimParams,
      [paramId]: valSi,
    });
  };

  return (
    <div className="stack-gap">
      <DataHealthPanel />
      <AiCopilotPanel />

      <section className="grid-2-equal">
        {/* Left: Batch Parameter Sensitivity & Model Diagnostics */}
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Parameter Sensitivity &amp; Model Fit</h2>
              <p className="card-subtitle">
                Which parameters move {selectedOutput?.name ?? 'results'} most across logged trials
              </p>
            </div>
            {activeJob.outputs.length > 1 && (
              <select
                className="select input-sm"
                style={{ width: 'auto' }}
                value={selectedOutput?.id ?? ''}
                onChange={(e) => setSelectedOutputId(e.target.value)}
                aria-label="Sensitivity target output"
              >
                {activeJob.outputs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="card-body stack-gap">
            {selectedSummary && selectedOutput && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  gap: 8,
                }}
              >
                <div style={{ padding: '8px 10px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>MODEL</div>
                  <div style={{ fontWeight: 700, textTransform: 'capitalize' }}>
                    {selectedSummary.modelType}
                  </div>
                </div>
                <div style={{ padding: '8px 10px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>FIT R²</div>
                  <div className="tabular" style={{ fontWeight: 700 }}>
                    {selectedSummary.sampleCount >= 2 ? selectedSummary.r2.toFixed(3) : '—'}
                  </div>
                </div>
                <div style={{ padding: '8px 10px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>LOOCV RMSE</div>
                  <div className="tabular" style={{ fontWeight: 700 }}>
                    {selectedSummary.sampleCount >= 2
                      ? `${formatDelta(selectedSummary.loocvRmse, selectedOutput.quantity, unitSystem).replace('+', '')} ${getUnitLabel(selectedOutput.quantity, unitSystem, selectedOutput.customUnit)}`
                      : '—'}
                  </div>
                </div>
                <div style={{ padding: '8px 10px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>SAMPLES</div>
                  <div className="tabular" style={{ fontWeight: 700 }}>
                    {selectedSummary.sampleCount}
                  </div>
                </div>
              </div>
            )}

            <SensitivityChart
              summary={selectedSummary}
              output={selectedOutput}
              unitSystem={unitSystem}
            />
          </div>
        </div>

        {/* Right: Interactive What-If Simulator */}
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Interactive What-If Simulator</h2>
              <p className="card-subtitle">
                Drag machine settings to test predicted outcomes &amp; defect proximity
              </p>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                id="btn-whatif-optimal"
                type="button"
                className="btn btn-sm"
                onClick={() => setWhatIfParams({ ...recommendation.recommendedParams })}
              >
                <Sparkles size={13} />
                Snap to Optimal
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setWhatIfParams({ ...recommendation.currentParams })}
              >
                <RotateCcw size={13} />
                Anchor
              </button>
              <button
                id="btn-whatif-log"
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => applyParamsToTrialForm(currentSimParams)}
              >
                Use in Trial Form
              </button>
            </div>
          </div>

          <div className="card-body stack-gap">
            {/* Parameter Sliders */}
            <div className="stack-gap" style={{ gap: 12 }}>
              {activeParams.map((p) => {
                const unit = getUnitLabel(p.quantity, unitSystem, p.customUnit);
                const valSi = currentSimParams[p.id] ?? (p.min + p.max) / 2;
                const minDisp = toDisplayValue(p.min, p.quantity, unitSystem);
                const maxDisp = toDisplayValue(p.max, p.quantity, unitSystem);
                const valDisp = toDisplayValue(valSi, p.quantity, unitSystem);
                const dec = getDecimals(p.quantity, unitSystem);

                return (
                  <div key={p.id}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 4,
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600 }}>
                        {p.name}{' '}
                        {p.locked && (
                          <span className="badge badge-warn" style={{ marginLeft: 4 }}>
                            Locked
                          </span>
                        )}
                      </span>
                      <span className="tabular" style={{ fontWeight: 700, color: 'var(--accent)' }}>
                        {roundToDecimals(valDisp, dec).toFixed(dec)} {unit}
                      </span>
                    </div>
                    <input
                      id={`whatif-slider-${p.id}`}
                      type="range"
                      className="range-slider"
                      min={minDisp}
                      max={maxDisp}
                      step={(maxDisp - minDisp) / 100}
                      value={valDisp}
                      onChange={(e) => {
                        const nextDisp = Number(e.target.value);
                        updateSimParam(p.id, fromDisplayValue(nextDisp, p.quantity, unitSystem));
                      }}
                    />
                  </div>
                );
              })}
            </div>

            {/* Predicted Outcomes Gauges */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                  Predicted Outcomes
                </span>
                <span className="badge badge-info tabular">
                  Composite Desirability: {(whatIfEval.compositeDesirability * 100).toFixed(0)}%
                </span>
              </div>

              <div className="stack-gap" style={{ gap: 10 }}>
                {activeJob.outputs.map((o) => {
                  const pred = whatIfEval.predictions.find((pr) => pr.outputId === o.id);
                  const unit = getUnitLabel(o.quantity, unitSystem, o.customUnit);
                  const mean = pred?.predictedMean ?? o.target;
                  const lowView = o.target - 3 * o.tolerance;
                  const highView = o.target + 3 * o.tolerance;
                  const pct = (v: number) =>
                    Math.max(2, Math.min(98, ((v - lowView) / Math.max(1e-9, highView - lowView)) * 100));

                  const specStart = pct(o.target - o.tolerance);
                  const specEnd = pct(o.target + o.tolerance);
                  const markerPos = pct(mean);

                  return (
                    <div
                      key={o.id}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 'var(--radius-sm)',
                        border: `1px solid ${pred?.inSpec ? 'var(--success-border)' : 'var(--border)'}`,
                        background: pred?.inSpec ? '#f4fbf7' : 'var(--bg-subtle)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 13 }}>{o.name}</strong>
                        <span className="tabular" style={{ fontWeight: 700 }}>
                          {formatValue(mean, o.quantity, unitSystem)} ±{' '}
                          {formatDelta(pred?.uncertainty ?? 0, o.quantity, unitSystem).replace('+', '')}{' '}
                          {unit}{' '}
                          <span
                            className={`badge ${pred?.inSpec ? 'badge-success' : 'badge-warn'}`}
                            style={{ marginLeft: 4 }}
                          >
                            {pred?.inSpec ? 'In Spec' : 'Out'}
                          </span>
                        </span>
                      </div>
                      <div className="gauge-track">
                        <div
                          className="gauge-spec-zone"
                          style={{ left: `${specStart}%`, width: `${specEnd - specStart}%` }}
                        />
                        <div className="gauge-marker" style={{ left: `${markerPos}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              {whatIfEval.defectWarning && (
                <div className="status-banner danger" style={{ marginTop: 10, marginBottom: 0 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <AlertTriangle size={15} />
                    {whatIfEval.defectWarning} (Risk {(whatIfEval.defectRisk * 100).toFixed(0)}%)
                  </span>
                </div>
              )}

              {whatIfExtrapolation.length > 0 && (
                <div className="status-banner warn" style={{ marginTop: 10, marginBottom: 0 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <AlertTriangle size={15} />
                    <span>
                      <strong>Extrapolation:</strong> {whatIfExtrapolation[0].detail}
                    </span>
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Bottom: 2D Operating Window Heatmap */}
      <OperatingWindowHeatmap
        job={activeJob}
        baselineParams={currentSimParams}
        optimalParams={recommendation.recommendedParams}
        unitSystem={unitSystem}
      />
    </div>
  );
}
