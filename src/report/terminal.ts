/**
 * The terminal report: findings ranked by cost, each with its evidence trail.
 * Built as a list of lines joined once — and kept free of color codes so the
 * output pastes cleanly into issues and Slack.
 */

import type { Finding, Turn } from "../model.js";

/** "~N tokens", plus a note when part of this finding is counted in one above it. */
export function costOf(finding: Finding): string {
  const shared = finding.tokensShared ?? 0;
  const own = finding.tokensBurned > 0 ? `~${finding.tokensBurned.toLocaleString("en-US")} tokens` : "";
  if (shared <= 0) return own;
  const note = `~${shared.toLocaleString("en-US")} already counted above`;
  return own ? `${own} (+${note})` : `(${note})`;
}

export function renderTerminal(turns: readonly Turn[], findings: readonly Finding[]): string {
  const traces = new Set(turns.map((t) => t.traceId)).size;
  const tokens = turns.reduce((sum, t) => sum + t.totalTokens, 0);
  const lines = [
    `spanwatch — ${traces} trace${traces === 1 ? "" : "s"}, ${turns.length} turn${turns.length === 1 ? "" : "s"}, ${tokens.toLocaleString("en-US")} tokens analysed`,
    "",
  ];

  if (findings.length === 0) {
    lines.push("no findings — every detector came back clean");
    return lines.join("\n");
  }

  findings.forEach((finding, index) => {
    const cost = costOf(finding);
    lines.push(`[${index + 1}] ${finding.detector}  (${finding.severity})  ${cost}`.trimEnd());
    lines.push(`    ${finding.summary}`);
    const where = finding.turnId ? `turn ${finding.turnId} · ` : "";
    lines.push(`    ${where}spans ${finding.evidence.slice(0, 6).join(", ")}${finding.evidence.length > 6 ? `, +${finding.evidence.length - 6} more` : ""}`);
    lines.push("");
  });

  return lines.join("\n").trimEnd();
}
