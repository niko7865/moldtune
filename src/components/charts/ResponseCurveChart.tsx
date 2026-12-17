import { useMemo, useState } from 'react';
import { computeResponseSlice } from '../../engine/optimizer';
import { MoldingJob, OptimizationRecommendation, UnitSystem } from '../../types/molding';
import { formatValue, getUnitLabel, toDisplayValue } from '../../utils/units';

interface Props {
  job: MoldingJob;
  recommendation: OptimizationRecommendation;
  unitSystem: UnitSystem;
}

export function ResponseCurveChart({ job, recommendation, unitSystem }: Props) {
  const activeParams = useMemo(() => job.parameters.filter((p) => p.active), [job.parameters]);

  // Default to the first parameter with a non-zero recommended delta, or first active param
  const defaultParamId = useMemo(() => {
    const moved = activeParams.find((p) => Math.abs(recommendation.deltas[p.id] ?? 0) > 1e-6);
    return moved?.id ?? activeParams[0]?.id ?? '';
  }, [activeParams, recommendation.deltas]);

  const [paramId, setParamId] = useState<string>(defaultParamId);
  const [outputId, setOutputId] = useState<string>(job.outputs[0]?.id ?? '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const param = activeParams.find((p) => p.id === paramId) ?? activeParams[0];
  const output = job.outputs.find((o) => o.id === outputId) ?? job.outputs[0];

  const slice = useMemo(() => {
    if (!param || !output) return [];
    return computeResponseSlice(job, param.id, output.id, recommendation.recommendedParams, 41);
  }, [job, param, output, recommendation.recommendedParams]);

  if (!param || !output) {
    return (
      <div className="card">
        <div className="card-body">Configure at least one active parameter and output.</div>
      </div>
    );
  }

  const width = 560;
  const height = 240;
  const pad = { top: 18, right: 20, bottom: 34, left: 60 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const xMin = toDisplayValue(param.min, param.quantity, unitSystem);
  const xMax = toDisplayValue(param.max, param.quantity, unitSystem);
  const xUnit = getUnitLabel(param.quantity, unitSystem, param.customUnit);
  const yUnit = getUnitLabel(output.quantity, unitSystem, output.customUnit);

  const sliceDisp = slice.map((pt) => ({
    x: toDisplayValue(pt.paramValue, param.quantity, unitSystem),
    mean: toDisplayValue(pt.predictedMean, output.quantity, unitSystem),
    low: toDisplayValue(pt.lowerBand, output.quantity, unitSystem),
    high: toDisplayValue(pt.upperBand, output.quantity, unitSystem),
    xSi: pt.paramValue,
    meanSi: pt.predictedMean,
  }));

  const scatterPts = job.trials
    .filter((t) => !t.excluded && Number.isFinite(t.params[param.id]) && Number.isFinite(t.outputs[output.id]))
    .map((t) => ({
      trial: t,
      x: toDisplayValue(t.params[param.id], param.quantity, unitSystem),
      y: toDisplayValue(t.outputs[output.id], output.quantity, unitSystem),
    }));

  const specLow = toDisplayValue(output.target - output.tolerance, output.quantity, unitSystem);
  const specHigh = toDisplayValue(output.target + output.tolerance, output.quantity, unitSystem);
  const targetDisp = toDisplayValue(output.target, output.quantity, unitSystem);

  const allY = [
    targetDisp,
    specLow,
    specHigh,
    ...sliceDisp.flatMap((s) => [s.low, s.high]),
    ...scatterPts.map((s) => s.y),
  ];
  const rawYMin = Math.min(...allY);
  const rawYMax = Math.max(...allY);
  const ySpan = Math.max(1e-6, rawYMax - rawYMin);
  const yMin = rawYMin - ySpan * 0.1;
  const yMax = rawYMax + ySpan * 0.1;

  const scaleX = (val: number) =>
    pad.left + ((val - xMin) / Math.max(1e-9, xMax - xMin)) * plotW;
  const scaleY = (val: number) =>
    pad.top + plotH - ((val - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

  const curvePath = sliceDisp
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${scaleX(pt.x)} ${scaleY(pt.mean)}`)
    .join(' ');

  const bandPolygon = [
    ...sliceDisp.map((pt) => `${scaleX(pt.x)},${scaleY(pt.high)}`),
    ...[...sliceDisp].reverse().map((pt) => `${scaleX(pt.x)},${scaleY(pt.low)}`),
  ].join(' ');

  const recXVal = recommendation.recommendedParams[param.id];
  const recYPred = recommendation.predictions.find((pr) => pr.outputId === output.id);
  const recXDisp = toDisplayValue(recXVal, param.quantity, unitSystem);
  const recYDisp = toDisplayValue(recYPred?.predictedMean ?? output.target, output.quantity, unitSystem);

  const hovered = hoverIdx !== null ? sliceDisp[hoverIdx] : null;
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMin + f * (yMax - yMin));
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => xMin + f * (xMax - xMin));

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h3 className="card-title">1D Response Slice</h3>
          <p className="card-subtitle">
            Predicted {output.shortName} vs. {param.name}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <select
            className="select input-sm"
            style={{ width: 'auto' }}
            value={param.id}
            onChange={(e) => setParamId(e.target.value)}
            aria-label="Response slice X parameter"
          >
            {activeParams.map((p) => (
              <option key={p.id} value={p.id}>
                X: {p.name}
              </option>
            ))}
          </select>
          {job.outputs.length > 1 && (
            <select
              className="select input-sm"
              style={{ width: 'auto' }}
              value={output.id}
              onChange={(e) => setOutputId(e.target.value)}
              aria-label="Response slice Y output"
            >
              {job.outputs.map((o) => (
                <option key={o.id} value={o.id}>
                  Y: {o.shortName}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <div className="card-body">
        <div className="chart-wrap">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: '100%', height: 'auto', display: 'block' }}
            role="img"
            aria-label={`1D response slice for ${output.name} versus ${param.name}`}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {/* Grid */}
            {yTicks.map((tick, i) => {
              const py = scaleY(tick);
              return (
                <g key={i}>
                  <line x1={pad.left} x2={width - pad.right} y1={py} y2={py} stroke="#e2e8f0" />
                  <text x={pad.left - 8} y={py + 4} textAnchor="end" fontSize={10.5} fill="#64748b" className="tabular">
                    {tick.toFixed(output.quantity === 'distance' && unitSystem === 'US' ? 3 : 2)}
                  </text>
                </g>
              );
            })}
            {xTicks.map((tick, i) => {
              const px = scaleX(tick);
              return (
                <text
                  key={i}
                  x={px}
                  y={height - 10}
                  textAnchor="middle"
                  fontSize={10.5}
                  fill="#64748b"
                  className="tabular"
                >
                  {tick.toFixed(param.quantity === 'pressure' || param.quantity === 'temp' ? 0 : 1)}
                </text>
              );
            })}

            {/* Target Spec Band */}
            <rect
              x={pad.left}
              y={Math.min(scaleY(specHigh), scaleY(specLow))}
              width={plotW}
              height={Math.max(2, Math.abs(scaleY(specLow) - scaleY(specHigh)))}
              fill="rgba(21, 128, 61, 0.13)"
            />
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={scaleY(targetDisp)}
              y2={scaleY(targetDisp)}
              stroke="#15803d"
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />

            {/* Uncertainty Band */}
            {sliceDisp.length > 1 && (
              <polygon points={bandPolygon} fill="rgba(15, 76, 129, 0.12)" />
            )}

            {/* Predicted Curve */}
            {sliceDisp.length > 1 && (
              <path d={curvePath} fill="none" stroke="#0f4c81" strokeWidth={2.2} />
            )}

            {/* Trial Scatter */}
            {scatterPts.map((pt) => {
              const cx = scaleX(pt.x);
              const cy = scaleY(pt.y);
              const hasDefect = pt.trial.defects.length > 0;
              return (
                <circle
                  key={pt.trial.id}
                  cx={cx}
                  cy={cy}
                  r={4}
                  fill={hasDefect ? '#b91c1c' : '#475569'}
                  stroke="#ffffff"
                  strokeWidth={1.2}
                />
              );
            })}

            {/* Recommended Setpoint Diamond */}
            {Number.isFinite(recXDisp) && Number.isFinite(recYDisp) && (
              <g>
                <line
                  x1={scaleX(recXDisp)}
                  x2={scaleX(recXDisp)}
                  y1={pad.top}
                  y2={height - pad.bottom}
                  stroke="#0f4c81"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <polygon
                  points={`${scaleX(recXDisp)},${scaleY(recYDisp) - 7} ${scaleX(recXDisp) + 7},${scaleY(recYDisp)} ${scaleX(recXDisp)},${scaleY(recYDisp) + 7} ${scaleX(recXDisp) - 7},${scaleY(recYDisp)}`}
                  fill="#0f4c81"
                  stroke="#ffffff"
                  strokeWidth={1.5}
                />
              </g>
            )}

            {/* Hover Hit Columns */}
            {sliceDisp.map((_, idx) => {
              const colW = plotW / sliceDisp.length;
              return (
                <rect
                  key={idx}
                  x={pad.left + idx * colW}
                  y={pad.top}
                  width={colW}
                  height={plotH}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(idx)}
                />
              );
            })}
          </svg>
        </div>

        <div className="chart-tooltip">
          {hovered ? (
            <span>
              At{' '}
              <strong className="tabular">
                {formatValue(hovered.xSi, param.quantity, unitSystem)} {xUnit}
              </strong>{' '}
              → Predicted {output.shortName}:{' '}
              <strong className="tabular">
                {formatValue(hovered.meanSi, output.quantity, unitSystem)} {yUnit}
              </strong>
            </span>
          ) : (
            <span>
              Diamond = recommended setpoint ({formatValue(recXVal, param.quantity, unitSystem)} {xUnit}). Hover curve to inspect.
            </span>
          )}
          <span className="badge badge-info">Shaded = model uncertainty</span>
        </div>
      </div>
    </div>
  );
}
