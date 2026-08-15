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
  return findings;
}
