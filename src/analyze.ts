/**
 * The engine: turns in, ranked findings out. Ranking currency is tokens
 * burned, so ordering is objective, not vibes. A broken detector must never
 * take down the analysis — its failure becomes a warning, not a crash.
 */

import type { Finding, Turn } from "./model.js";
import { DETECTORS } from "./detectors/index.js";

export interface AnalyzeOptions {
  /** Run only these detectors (registry keys). Default: all. */
  readonly detectors?: readonly string[];
  /** Called when a detector throws; default silently skips it. */
  readonly onDetectorError?: (detector: string, error: unknown) => void;
}

export function analyze(turns: readonly Turn[], options: AnalyzeOptions = {}): Finding[] {
  const names = options.detectors ?? Object.keys(DETECTORS);
  const findings: Finding[] = [];
  for (const name of names) {
    const detector = DETECTORS[name];
    if (!detector) continue;
    try {
      findings.push(...detector(turns));
    } catch (error) {
      options.onDetectorError?.(name, error);
    }
  }
  findings.sort((a, b) => b.tokensBurned - a.tokensBurned);
  return chargeOnce(turns, findings).sort((a, b) => b.tokensBurned - a.tokensBurned);
}

/**
 * A token can only be wasted once. A loop, the empty results that caused it
 * and the runaway turn they produced are three views of the same tokens, and
 * adding them up would report more waste than the turn ever spent.
 *
 * So within one turn the largest finding keeps its tokens, and each finding
 * after it keeps only what the turn has left. What it gave up is kept in
 * `tokensShared`, so the report can still say how big it was.
 * `findings` must already be sorted, largest first.
 */
function chargeOnce(turns: readonly Turn[], findings: readonly Finding[]): Finding[] {
  const left = new Map(turns.map((turn) => [turn.id, turn.totalTokens]));
  return findings.map((finding) => {
    if (finding.turnId === null) return finding;
    const available = left.get(finding.turnId) ?? 0;
    const charged = Math.min(finding.tokensBurned, available);
    left.set(finding.turnId, available - charged);
    if (charged === finding.tokensBurned) return finding;
    return { ...finding, tokensBurned: charged, tokensShared: finding.tokensBurned - charged };
  });
}
