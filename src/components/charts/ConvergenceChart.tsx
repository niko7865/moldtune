import { useMemo, useState } from 'react';
import { TargetOutput, TrialRun, UnitSystem } from '../../types/molding';
import { formatValue, getUnitLabel, toDisplayValue } from '../../utils/units';

interface Props {
  trials: TrialRun[];
  outputs: TargetOutput[];
  unitSystem: UnitSystem;
}

export function ConvergenceChart({ trials, outputs, unitSystem }: Props) {
  const [selectedOutputId, setSelectedOutputId] = useState<string>(outputs[0]?.id ?? '');
  const [hoverTrialId, setHoverTrialId] = useState<string | null>(null);

  const output = outputs.find((o) => o.id === selectedOutputId) ?? outputs[0];
  const sortedTrials = useMemo(
    () => [...trials].filter((t) => !t.excluded).sort((a, b) => a.trialNumber - b.trialNumber),
    [trials]
  );

  if (!output) {
    return <div className="card-body">Add at least one target output to view convergence.</div>;
  }

  const width = 560;
  const height = 240;
  const pad = { top: 18, right: 20, bottom: 34, left: 60 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const targetDisp = toDisplayValue(output.target, output.quantity, unitSystem);
  const tolDisp =
    output.quantity === 'temp'
      ? (output.tolerance * 9) / 5
      : toDisplayValue(output.tolerance, output.quantity, unitSystem);
  //Wait: for non-temp units, tolerance scales linearly like delta. For temp, delta*9/5.
  // Actually let's compute exact upper/lower in SI then convert via toDisplayValue so zero ambiguity!
  const specLowSi = output.goal === 'maximize' ? output.target - output.tolerance : output.target - output.tolerance;
  const specHighSi = output.goal === 'minimize' ? output.target + output.tolerance : output.target + output.tolerance;
  const specLow = toDisplayValue(specLowSi, output.quantity, unitSystem);
  const specHigh = toDisplayValue(specHighSi, output.quantity, unitSystem);
  void tolDisp;

  const points = sortedTrials
    .map((t) => {
      const si = t.outputs[output.id];
      if (!Number.isFinite(si)) return null;
      return {
        trial: t,
        ySi: si,
        yDisp: toDisplayValue(si, output.quantity, unitSystem),
      };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const allY = [targetDisp, specLow, specHigh, ...points.map((p) => p.yDisp)];
  const rawMin = Math.min(...allY);
  const rawMax = Math.max(...allY);
  const span = Math.max(1e-6, rawMax - rawMin);
  const yMin = rawMin - span * 0.14;
  const yMax = rawMax + span * 0.14;

  const scaleX = (idx: number) => {
    if (points.length <= 1) return pad.left + plotW / 2;
    return pad.left + (idx / (points.length - 1)) * plotW;
  };

  const scaleY = (val: number) => {
    return pad.top + plotH - ((val - yMin) / (yMax - yMin)) * plotH;
  };

  // Show at most ~16 x-axis labels so trial numbers don't overlap on long histories
  const labelEvery = Math.max(1, Math.ceil(points.length / 16));
  const polylinePts = points.map((p, idx) => `${scaleX(idx)},${scaleY(p.yDisp)}`).join(' ');
  const yBandTop = scaleY(specHigh);
  const yBandBottom = scaleY(specLow);
  const yTarget = scaleY(targetDisp);

  const unitLabel = getUnitLabel(output.quantity, unitSystem, output.customUnit);
  const hovered = points.find((p) => p.trial.id === hoverTrialId) ?? points[points.length - 1];

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMin + f * (yMax - yMin));

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h3 className="card-title">Trial-by-Trial Convergence</h3>
          <p className="card-subtitle">
            Measured {output.name} vs. target window ({unitLabel})
          </p>
        </div>
        {outputs.length > 1 && (
          <select
            className="select input-sm"
            style={{ width: 'auto', minWidth: 140 }}
            value={output.id}
            onChange={(e) => setSelectedOutputId(e.target.value)}
            aria-label="Convergence chart output"
          >
            {outputs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="card-body">
        <div className="chart-wrap">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: '100%', height: 'auto', display: 'block' }}
            role="img"
            aria-label={`Convergence chart for ${output.name}`}
          >
            {/* Grid lines */}
            {yTicks.map((tick, i) => {
              const py = scaleY(tick);
              return (
                <g key={i}>
                  <line
                    x1={pad.left}
                    x2={width - pad.right}
                    y1={py}
                    y2={py}
                    stroke="#e2e8f0"
                    strokeWidth={1}
                  />
                  <text
                    x={pad.left - 8}
                    y={py + 4}
                    textAnchor="end"
                    fontSize={10.5}
                    fill="#64748b"
                    className="tabular"
                  >
                    {tick.toFixed(output.quantity === 'distance' && unitSystem === 'US' ? 3 : 2)}
                  </text>
                </g>
              );
            })}

            {/* Tolerance Band */}
            <rect
              x={pad.left}
              y={Math.min(yBandTop, yBandBottom)}
              width={plotW}
              height={Math.max(2, Math.abs(yBandBottom - yBandTop))}
              fill="rgba(21, 128, 61, 0.13)"
            />

            {/* Target line */}
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={yTarget}
              y2={yTarget}
              stroke="#15803d"
              strokeWidth={1.5}
              strokeDasharray="5 4"
            />

            {/* Trend line */}
            {points.length > 1 && (
              <polyline
                fill="none"
                stroke="#0f4c81"
                strokeWidth={2}
                points={polylinePts}
              />
            )}

            {/* Points */}
            {points.map((p, idx) => {
              const cx = scaleX(idx);
              const cy = scaleY(p.yDisp);
              const hasDefect = p.trial.defects.length > 0;
              const inSpec =
                p.ySi >= specLowSi - 1e-9 && p.ySi <= specHighSi + 1e-9;

              return (
                <g
                  key={p.trial.id}
                  onMouseEnter={() => setHoverTrialId(p.trial.id)}
                  style={{ cursor: 'pointer' }}
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={hoverTrialId === p.trial.id ? 6.5 : 5}
                    fill={hasDefect ? '#b91c1c' : inSpec ? '#15803d' : '#0f4c81'}
                    stroke="#ffffff"
                    strokeWidth={1.5}
                  />
                  {hasDefect && (
                    <text
                      x={cx}
                      y={cy - 9}
                      textAnchor="middle"
                      fontSize={10}
                      fontWeight={700}
                      fill="#b91c1c"
                    >
                      !
                    </text>
                  )}
                  {(idx % labelEvery === 0 || idx === points.length - 1) && (
                    <text
                      x={cx}
                      y={height - 10}
                      textAnchor="middle"
                      fontSize={10.5}
                      fill="#64748b"
                      className="tabular"
                    >
                      T{p.trial.trialNumber}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="chart-tooltip">
          {hovered ? (
            <>
              <span>
                <strong>Trial #{hovered.trial.trialNumber}</strong>:{' '}
                <span className="tabular">
                  {formatValue(hovered.ySi, output.quantity, unitSystem)} {unitLabel}
                </span>
              </span>
              <span>
                {hovered.trial.defects.length > 0 ? (
                  <span className="badge badge-danger">
                    Defect: {hovered.trial.defects.map((d) => d.replace('_', ' ')).join(', ')}
                  </span>
                ) : hovered.ySi >= specLowSi - 1e-9 && hovered.ySi <= specHighSi + 1e-9 ? (
                  <span className="badge badge-success">In Spec</span>
                ) : (
                  <span className="badge badge-warn">Outside Tolerance</span>
                )}
              </span>
            </>
          ) : (
            <span>Log trials to see convergence toward target.</span>
          )}
        </div>
      </div>
    </div>
  );
}
