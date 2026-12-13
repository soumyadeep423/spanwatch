/**
 * A sudden spend spike against the immediately preceding turns. runaway_turn
 * asks "is this turn absurd vs the whole session?"; this asks "did spend jump
 * just now?" — a trailing-window trend detector that catches degradation the
 * global median hides (e.g. a context that grows every turn).
 */

import type { Detector, Finding } from "../model.js";

const WINDOW = 3;
const MULTIPLE = 3;
const MIN_TOKENS = 5_000;

export const costAnomaly: Detector = (turns) => {
  const findings: Finding[] = [];
  const measured = turns.filter((t) => t.totalTokens > 0);
  for (let i = WINDOW; i < measured.length; i++) {
    const turn = measured[i];
    if (!turn) continue;
    const window = measured.slice(i - WINDOW, i);
    const mean = window.reduce((sum, t) => sum + t.totalTokens, 0) / WINDOW;
    if (mean <= 0) continue;
    const multiple = turn.totalTokens / mean;
    if (multiple < MULTIPLE || turn.totalTokens < MIN_TOKENS) continue;
    findings.push({
      detector: "cost_anomaly",
      severity: multiple >= 10 ? "high" : "low",
      summary: `spend jumped to ${turn.totalTokens.toLocaleString("en-US")} tokens — ${multiple.toFixed(1)}x the mean of the previous ${WINDOW} turns`,
      tokensBurned: Math.round(turn.totalTokens - mean),
      turnId: turn.id,
      evidence: turn.generations.map((g) => g.spanId),
    });
  }
  return findings;
};
