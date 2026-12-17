import { TargetModelSummary, TargetOutput, UnitSystem } from '../../types/molding';
import { formatDelta, getUnitLabel } from '../../utils/units';

interface Props {
  summary: TargetModelSummary | undefined;
  output: TargetOutput | undefined;
  unitSystem: UnitSystem;
}

export function SensitivityChart({ summary, output, unitSystem }: Props) {
  if (!summary || !output || summary.sensitivities.length === 0) {
    return (
      <div
        style={{
          padding: '22px 14px',
          textAlign: 'center',
          background: 'var(--bg-subtle)',
          borderRadius: 'var(--radius-sm)',
          border: '1px dashed var(--border-strong)',
          color: 'var(--text-muted)',
          fontSize: 13,
        }}
      >
        Log at least 2 trials varying parameters to compute empirical parameter sensitivities.
      </div>
    );
  }

  const width = 540;
  const rowH = 38;
  const padTop = 24;
  const padBottom = 18;
  const labelW = 128;
  const rightPad = 115;
  const chartW = width - labelW - rightPad;
  const centerX = labelW + chartW / 2;
  const height = padTop + padBottom + summary.sensitivities.length * rowH;

  const yUnit = getUnitLabel(output.quantity, unitSystem, output.customUnit);

  return (
    <div className="chart-wrap">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
        role="img"
        aria-label={`Parameter sensitivity tornado chart for ${output.name}`}
      >
        {/* Top Direction Legend */}
        <text x={centerX - 8} y={13} textAnchor="end" fontSize={10.5} fill="#b45309" fontWeight={600}>
          ← Lowers {output.shortName}
        </text>
        <text x={centerX + 8} y={13} textAnchor="start" fontSize={10.5} fill="#0f4c81" fontWeight={600}>
          Raises {output.shortName} →
        </text>

        {/* Zero centerline */}
        <line
          x1={centerX}
          x2={centerX}
          y1={padTop - 4}
          y2={height - padBottom}
          stroke="#94a3b8"
          strokeWidth={1.2}
        />

        {summary.sensitivities.map((item, idx) => {
          const y = padTop + idx * rowH;
          const barLen = Math.abs(item.signedImpact) * (chartW / 2 - 4);
          const isPos = item.signedImpact >= 0;
          const barX = isPos ? centerX : centerX - barLen;
          const barColor = isPos ? '#0f4c81' : '#d97706';

          return (
            <g key={item.paramId}>
              <text
                x={labelW - 10}
                y={y + rowH / 2 + 4}
                textAnchor="end"
                fontSize={12}
                fontWeight={600}
                fill="#0f172a"
              >
                {item.shortName}
              </text>

              {/* Track */}
              <rect
                x={labelW}
                y={y + 8}
                width={chartW}
                height={rowH - 16}
                rx={4}
                fill="#f1f5f9"
              />

              {/* Diverging Bar */}
              <rect
                x={barX}
                y={y + 8}
                width={Math.max(3, barLen)}
                height={rowH - 16}
                rx={4}
                fill={barColor}
              />

              {/* Share & Effect per step */}
              <text
                x={labelW + chartW + 10}
                y={y + rowH / 2 + 4}
                textAnchor="start"
                fontSize={11.5}
                fill="#475569"
                className="tabular"
              >
                {item.importancePercent.toFixed(0)}% ({formatDelta(item.effectPerStepSi, output.quantity, unitSystem)} {yUnit}/step)
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
