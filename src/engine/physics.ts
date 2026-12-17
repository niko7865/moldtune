import {
  DefectType,
  ProcessParameter,
  ResponseCategory,
  TargetOutput,
  TrialRun,
} from '../types/molding';

/**
 * Signed directional sensitivity matrix:
 * Positive value (+1) means increasing this parameter tends to INCREASE the response.
 */
export const PHYSICS_EFFECTS: Record<ResponseCategory, Record<string, number>> = {
  part_weight: {
    hold_pressure: 0.95,
    hold_time: 0.85,
    switchover_pos: -0.65, // Higher switchover pos (further back) = earlier switchover = LESS fill
    back_pressure: 0.35,
    melt_temp: 0.25,
    injection_speed: 0.2,
    mold_temp: -0.15,
    cooling_time: 0,
  },
  dimension: {
    hold_pressure: 0.9,
    hold_time: 0.75,
    mold_temp: -0.5,
    melt_temp: -0.35,
    cooling_time: 0.25,
    switchover_pos: -0.45,
    injection_speed: 0.2,
    back_pressure: 0.2,
  },
  warpage: {
    cooling_time: -0.75,
    hold_pressure: 0.45,
    mold_temp: 0.45,
    melt_temp: -0.35,
    injection_speed: 0.3,
    hold_time: 0.25,
  },
  cycle_time: {
    cooling_time: 0.95,
    hold_time: 0.85,
    mold_temp: 0.35,
    melt_temp: 0.2,
    back_pressure: 0.15,
  },
  appearance: {
    mold_temp: 0.6,
    melt_temp: 0.4,
    injection_speed: 0.35,
    hold_pressure: 0.3,
    hold_time: 0.2,
  },
  custom: {},
};

export interface DefectRemedy {
  paramId: string;
  direction: -1 | 1;
  weight: number;
  reason: string;
}

export const DEFECT_REMEDIES: Record<DefectType, DefectRemedy[]> = {
  flash: [
    {
      paramId: 'hold_pressure',
      direction: -1,
      weight: 1.0,
      reason: 'Reduce hold pressure to relieve cavity parting-line force causing flash.',
    },
    {
      paramId: 'melt_temp',
      direction: -1,
      weight: 0.75,
      reason: 'Lower melt temperature to raise polymer viscosity and stop flashing.',
    },
    {
      paramId: 'injection_speed',
      direction: -1,
      weight: 0.6,
      reason: 'Slow injection speed to lower dynamic fill pressure spikes.',
    },
    {
      paramId: 'switchover_pos',
      direction: 1,
      weight: 0.5,
      reason: 'Shift V/P switchover earlier (higher position) to prevent over-packing.',
    },
  ],
  short_shot: [
    {
      paramId: 'hold_pressure',
      direction: 1,
      weight: 0.95,
      reason: 'Increase hold pressure to push melt completely to end of fill.',
    },
    {
      paramId: 'injection_speed',
      direction: 1,
      weight: 0.85,
      reason: 'Increase injection speed so cavity fills before melt freezes.',
    },
    {
      paramId: 'melt_temp',
      direction: 1,
      weight: 0.75,
      reason: 'Raise melt temperature to reduce viscosity and improve flow length.',
    },
    {
      paramId: 'switchover_pos',
      direction: -1,
      weight: 0.65,
      reason: 'Move V/P switchover closer to cushion (lower position) for fuller primary fill.',
    },
    {
      paramId: 'mold_temp',
      direction: 1,
      weight: 0.45,
      reason: 'Increase mold temperature to delay skin freeze-off during filling.',
    },
  ],
  sink_marks: [
    {
      paramId: 'hold_pressure',
      direction: 1,
      weight: 1.0,
      reason: 'Increase hold pressure to pack additional resin into thick ribs and bosses.',
    },
    {
      paramId: 'hold_time',
      direction: 1,
      weight: 0.9,
      reason: 'Extend hold time so gate stays pressurized until the thick section freezes.',
    },
    {
      paramId: 'melt_temp',
      direction: -1,
      weight: 0.45,
      reason: 'Lower melt temperature slightly to reduce volumetric thermal contraction.',
    },
    {
      paramId: 'mold_temp',
      direction: -1,
      weight: 0.35,
      reason: 'Lower mold temperature slightly to stiffen outer skin against sink.',
    },
  ],
  warpage: [
    {
      paramId: 'cooling_time',
      direction: 1,
      weight: 0.9,
      reason: 'Increase cooling time so part is rigid enough before ejection.',
    },
    {
      paramId: 'hold_pressure',
      direction: -1,
      weight: 0.7,
      reason: 'Reduce hold pressure to relieve molded-in packing stress near the gate.',
    },
    {
      paramId: 'mold_temp',
      direction: -1,
      weight: 0.5,
      reason: 'Lower mold temperature to reduce post-mold differential shrinkage.',
    },
  ],
  burn_marks: [
    {
      paramId: 'injection_speed',
      direction: -1,
      weight: 1.0,
      reason: 'Slow injection speed to let trapped air escape through vents without dieseling.',
    },
    {
      paramId: 'melt_temp',
      direction: -1,
      weight: 0.65,
      reason: 'Lower melt temperature to decrease thermal decomposition / burn risk.',
    },
    {
      paramId: 'hold_pressure',
      direction: -1,
      weight: 0.4,
      reason: 'Reduce hold pressure slightly to improve vent clearance.',
    },
  ],
  jetting: [
    {
      paramId: 'injection_speed',
      direction: -1,
      weight: 1.0,
      reason: 'Reduce initial injection speed so melt swells cleanly across gate.',
    },
    {
      paramId: 'melt_temp',
      direction: 1,
      weight: 0.55,
      reason: 'Increase melt temperature slightly for smoother melt front fusion.',
    },
    {
      paramId: 'mold_temp',
      direction: 1,
      weight: 0.5,
      reason: 'Warm mold surface to prevent premature cold-slug jetting marks.',
    },
  ],
  splay: [
    {
      paramId: 'melt_temp',
      direction: -1,
      weight: 0.95,
      reason: 'Lower melt temperature to prevent resin thermal degradation and splay.',
    },
    {
      paramId: 'back_pressure',
      direction: -1,
      weight: 0.65,
      reason: 'Reduce back pressure to limit shear heating during screw recovery.',
    },
    {
      paramId: 'injection_speed',
      direction: -1,
      weight: 0.5,
      reason: 'Lower injection speed to reduce shear heat at the gate.',
    },
  ],
  voids: [
    {
      paramId: 'hold_pressure',
      direction: 1,
      weight: 0.95,
      reason: 'Increase hold pressure to collapse internal vacuum bubbles before freeze.',
    },
    {
      paramId: 'hold_time',
      direction: 1,
      weight: 0.8,
      reason: 'Extend hold time to maintain packing pressure through core solidification.',
    },
    {
      paramId: 'melt_temp',
      direction: -1,
      weight: 0.55,
      reason: 'Lower melt temperature to reduce total internal shrinkage.',
    },
  ],
};

export interface HeuristicCandidate {
  paramId: string;
  direction: -1 | 1;
  score: number;
  stepFraction: number;
  isExploratoryProbe: boolean;
  reason: string;
}

/**
 * Generates directional molding heuristic move recommendations for cold-start (0-2 trials),
 * unvaried parameters, or defective anchor runs.
 */
export function computeHeuristicCandidates(
  unlockedParams: ProcessParameter[],
  outputs: TargetOutput[],
  anchorTrial: TrialRun | null,
  currentParams: Record<string, number>,
  maxStepFraction: number
): HeuristicCandidate[] {
  const candidates: HeuristicCandidate[] = [];
  const safeMaxFrac = Math.max(0.05, Math.min(maxStepFraction, 0.25));

  for (const param of unlockedParams) {
    const span = param.max - param.min;
    if (span <= 0) continue;
    const curVal = currentParams[param.id] ?? (param.min + param.max) / 2;

    let netScore = 0;
    const reasons: string[] = [];

    // 1. Defect remedies take high priority when anchor has flagged defects
    if (anchorTrial && anchorTrial.defects.length > 0) {
      for (const defect of anchorTrial.defects) {
        const remedies = DEFECT_REMEDIES[defect] ?? [];
        for (const remedy of remedies) {
          if (remedy.paramId === param.id) {
            netScore += remedy.direction * remedy.weight * 2.2;
            reasons.push(remedy.reason);
          }
        }
      }
    }

    // 2. Target error directional physics
    if (anchorTrial) {
      for (const out of outputs) {
        const actual = anchorTrial.outputs[out.id];
        if (!Number.isFinite(actual)) continue;

        let normalizedNeed = 0;
        const tol = Math.max(out.tolerance, 1e-6);

        if (out.goal === 'target') {
          const err = out.target - actual;
          // Only push strongly if meaningfully away from target
          normalizedNeed = Math.max(-2.5, Math.min(2.5, err / tol));
          if (Math.abs(err) <= tol * 0.2) normalizedNeed *= 0.25;
        } else if (out.goal === 'minimize') {
          // Always want lower; stronger push if above acceptable threshold
          const excess = actual - out.target;
          normalizedNeed = excess > 0 ? -Math.min(2.5, 0.8 + excess / tol) : -0.4;
        } else if (out.goal === 'maximize') {
          const deficit = out.target - actual;
          normalizedNeed = deficit > 0 ? Math.min(2.5, 0.8 + deficit / tol) : 0.4;
        }

        const effect = PHYSICS_EFFECTS[out.category]?.[param.id] ?? 0;
        if (Math.abs(effect) > 0 && Math.abs(normalizedNeed) > 0.05) {
          const contrib = effect * normalizedNeed * out.weight;
          netScore += contrib;
          if (Math.abs(contrib) > 0.25) {
            const moveWord = contrib > 0 ? 'Increasing' : 'Decreasing';
            const outAction = normalizedNeed > 0 ? 'raise' : 'reduce';
            reasons.push(
              `${moveWord} ${param.name.toLowerCase()} typically helps ${outAction} ${out.name.toLowerCase()}.`
            );
          }
        }
      }
    }

    if (Math.abs(netScore) > 0.1) {
      const direction: -1 | 1 = netScore >= 0 ? 1 : -1;
      const room = direction > 0 ? param.max - curVal : curVal - param.min;
      if (room > param.stepSize * 0.25) {
        // Scale step proportionally to urgency, capped by safeMaxFrac
        const magnitude = Math.min(safeMaxFrac, Math.max(0.08, Math.min(1, Math.abs(netScore) / 3) * safeMaxFrac));
        candidates.push({
          paramId: param.id,
          direction,
          score: Math.abs(netScore),
          stepFraction: magnitude,
          isExploratoryProbe: false,
          reason:
            reasons[0] ??
            `Molding physics suggests ${direction > 0 ? 'increasing' : 'decreasing'} ${param.name.toLowerCase()}.`,
        });
        continue;
      }
    }

    // 3. Fallback exploratory probe when no physics signal exists (e.g. custom param/output or 0 trials)
    const roomUp = param.max - curVal;
    const roomDown = curVal - param.min;
    const probeDir: -1 | 1 = roomUp >= roomDown ? 1 : -1;
    const probeRoom = probeDir > 0 ? roomUp : roomDown;
    if (probeRoom > param.stepSize * 0.25) {
      candidates.push({
        paramId: param.id,
        direction: probeDir,
        score: 0.05,
        stepFraction: Math.min(safeMaxFrac, 0.12),
        isExploratoryProbe: true,
        reason: `Exploratory probe on ${param.name} to measure its sensitivity before fitting a response curve.`,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}
