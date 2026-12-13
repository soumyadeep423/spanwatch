/**
 * The tool "succeeded" but returned nothing usable, repeatedly, and the model
 * kept going. Status OK + degenerate output is the failure a status code
 * cannot see and the root cause behind many tool loops.
 */

import type { Detector, Finding } from "../model.js";
import { shareOfTurn } from "../model.js";

const THRESHOLD = 2;
const DEGENERATE = new Set(["", "[]", "{}", "null", "none", "undefined"]);

/**
 * Exporters JSON-stringify tool results, and tools often return JSON strings
 * themselves, so an empty array can arrive as `"[]"` — quotes included
 * (found on live Vercel AI SDK traffic). Unwrap up to two encoding layers
 * before judging.
 */
export function isDegenerate(output: string): boolean {
  let value = output.trim();
  for (let layer = 0; layer < 3; layer++) {
    if (DEGENERATE.has(value.toLowerCase())) return true;
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "string") {
        value = parsed.trim();
        continue;
      }
      if (parsed === null) return true;
      if (Array.isArray(parsed)) return parsed.length === 0;
      if (typeof parsed === "object") return Object.keys(parsed).length === 0;
      return false; // a number or boolean is a real answer
    } catch {
      return DEGENERATE.has(value.toLowerCase());
    }
  }
  return DEGENERATE.has(value.toLowerCase());
}

export const silentToolFailure: Detector = (turns) => {
  const findings: Finding[] = [];
  for (const turn of turns) {
    const byTool = new Map<string, { degenerate: string[]; judged: number }>();
    for (const call of turn.toolCalls) {
      if (call.output === null) continue; // can't judge what wasn't recorded
      const entry = byTool.get(call.tool) ?? { degenerate: [], judged: 0 };
      entry.judged += 1;
      if (call.ok && isDegenerate(call.output)) entry.degenerate.push(call.spanId);
      byTool.set(call.tool, entry);
    }
    for (const [tool, entry] of byTool) {
      if (entry.degenerate.length < THRESHOLD || entry.degenerate.length < entry.judged) continue;
      findings.push({
        detector: "silent_tool_failure",
        severity: "high",
        summary: `${tool} returned an empty result ${entry.degenerate.length}/${entry.judged} times (status OK); the model kept going instead of surfacing it`,
        tokensBurned: shareOfTurn(turn, entry.degenerate.length),
        turnId: turn.id,
        evidence: entry.degenerate,
      });
    }
  }
  return findings;
};
