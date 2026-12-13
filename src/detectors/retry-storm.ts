/**
 * The same failing call retried across turns: distinct from tool_loop (which
 * is any identical repetition inside one turn) — this is the agent carrying a
 * known-bad call forward, turn after turn, paying full price each time.
 */

import type { Detector, Finding } from "../model.js";
import { shareOfTurn } from "../model.js";

const THRESHOLD = 3;

export const retryStorm: Detector = (turns) => {
  const groups = new Map<string, { tool: string; spanIds: string[]; turnIds: Set<string>; tokens: number }>();
  for (const turn of turns) {
    for (const call of turn.toolCalls) {
      if (call.ok) continue;
      const key = `${call.tool} ${call.argsHash ?? ""}`;
      const group = groups.get(key) ?? { tool: call.tool, spanIds: [], turnIds: new Set(), tokens: 0 };
      group.spanIds.push(call.spanId);
      group.turnIds.add(turn.id);
      group.tokens += shareOfTurn(turn, 1); // this call's share, not the whole turn
      groups.set(key, group);
    }
  }

  const findings: Finding[] = [];
  for (const group of groups.values()) {
    if (group.spanIds.length < THRESHOLD || group.turnIds.size < 2) continue;
    findings.push({
      detector: "retry_storm",
      severity: "medium",
      summary: `${group.tool} failed with the same arguments ${group.spanIds.length}x across ${group.turnIds.size} turns — a known-bad call being retried`,
      tokensBurned: group.tokens,
      turnId: null,
      evidence: group.spanIds,
    });
  }
  return findings;
};
