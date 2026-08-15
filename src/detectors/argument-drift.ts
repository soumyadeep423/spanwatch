/**
 * A fact the user supplied quietly changes between calls to the same tool
 * while its sibling fields hold constant. The anchor rule is what separates
 * real drift (same subject, one corrupted field) from a legitimate subject
 * switch (everything changes together).
 */

import type { Detector, Finding } from "../model.js";

const MIN_ANCHORS = 2;

export const argumentDrift: Detector = (turns) => {
  const findings: Finding[] = [];
  const byTool = new Map<string, { turnId: string; spanId: string; args: Readonly<Record<string, unknown>>; tokens: number }[]>();

  for (const turn of turns) {
    for (const call of turn.toolCalls) {
      if (!call.argsObject) continue;
      const list = byTool.get(call.tool) ?? [];
      list.push({ turnId: turn.id, spanId: call.spanId, args: call.argsObject, tokens: turn.totalTokens });
      byTool.set(call.tool, list);
    }
  }

  for (const [tool, calls] of byTool) {
    for (let i = 1; i < calls.length; i++) {
      const prev = calls[i - 1];
      const curr = calls[i];
      if (!prev || !curr) continue;
      const sharedKeys = Object.keys(prev.args).filter((k) => k in curr.args);
      const changed = sharedKeys.filter((k) => JSON.stringify(prev.args[k]) !== JSON.stringify(curr.args[k]));
      const anchors = sharedKeys.length - changed.length;
      if (changed.length !== 1 || anchors < MIN_ANCHORS) continue;
      const key = changed[0];
      if (key === undefined) continue;
      findings.push({
        detector: "argument_drift",
        severity: "high",
        summary: `${tool}: "${key}" drifted from ${JSON.stringify(prev.args[key])} to ${JSON.stringify(curr.args[key])} while ${anchors} other field(s) held constant`,
        tokensBurned: curr.tokens,
        turnId: curr.turnId,
        evidence: [prev.spanId, curr.spanId],
      });
    }
  }
  return findings;
};
