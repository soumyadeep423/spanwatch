/**
 * A tool that fails nearly every time it is called, across the whole window.
 * The agent keeps reaching for a lever that is not connected to anything.
 */

import type { Detector, Finding } from "../model.js";

const MIN_CALLS = 3;
const ERROR_RATE = 0.8;

export const deadTool: Detector = (turns) => {
  const byTool = new Map<string, { failed: string[]; total: number; tokens: number }>();
  for (const turn of turns) {
    for (const call of turn.toolCalls) {
      const entry = byTool.get(call.tool) ?? { failed: [], total: 0, tokens: 0 };
      entry.total += 1;
      if (!call.ok) {
        entry.failed.push(call.spanId);
        entry.tokens += turn.totalTokens > 0 ? Math.round(turn.totalTokens / Math.max(1, turn.toolCalls.length)) : 0;
      }
      byTool.set(call.tool, entry);
    }
  }

  const findings: Finding[] = [];
  for (const [tool, entry] of byTool) {
    if (entry.total < MIN_CALLS) continue;
    const rate = entry.failed.length / entry.total;
    if (rate < ERROR_RATE) continue;
    findings.push({
      detector: "dead_tool",
      severity: rate === 1 ? "high" : "medium",
      summary: `${tool} failed ${entry.failed.length}/${entry.total} calls (${Math.round(rate * 100)}%) across the window`,
      tokensBurned: entry.tokens,
      turnId: null,
      evidence: entry.failed,
    });
  }
  return findings;
};
