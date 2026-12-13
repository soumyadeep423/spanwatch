/**
 * One turn spending wildly more than its peers. Compared against the median of
 * the OTHER turns (median, not mean: one runaway must not drag the baseline up
 * to meet itself). Needs at least three peer turns to say anything.
 */

import type { Detector, Finding } from "../model.js";

const MULTIPLE = 5;
const MIN_PEERS = 3;
const MIN_TOKENS = 10_000; // small absolute spends are never "runaway"

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const a = sorted[mid - 1];
  const b = sorted[mid];
  return sorted.length % 2 === 0 && a !== undefined && b !== undefined ? (a + b) / 2 : (b ?? 0);
}

export const runawayTurn: Detector = (turns) => {
  const findings: Finding[] = [];
  const measured = turns.filter((t) => t.totalTokens > 0);
  for (const turn of measured) {
    const peers = measured.filter((t) => t.id !== turn.id).map((t) => t.totalTokens);
    if (peers.length < MIN_PEERS) continue;
    const baseline = median(peers);
    if (baseline <= 0) continue;
    const multiple = turn.totalTokens / baseline;
    if (multiple < MULTIPLE || turn.totalTokens < MIN_TOKENS) continue;
    findings.push({
      detector: "runaway_turn",
      severity: multiple >= 20 ? "high" : "medium",
      summary: `turn spent ${turn.totalTokens.toLocaleString("en-US")} tokens — ${multiple.toFixed(0)}x the median turn (${Math.round(baseline).toLocaleString("en-US")})`,
      // What a normal turn costs was going to be spent anyway; the excess is the waste.
      tokensBurned: Math.round(turn.totalTokens - baseline),
      turnId: turn.id,
      evidence: turn.generations.map((g) => g.spanId),
    });
  }
  return findings;
};
