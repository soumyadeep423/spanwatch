/**
 * The internal model every ingest adapter normalises into and every detector
 * reads from. Nothing outside `ingest/` knows what OTel is; nothing here
 * belongs to any framework.
 *
 * `null` always means "the trace did not report this" — never a fake zero.
 */

export interface Generation {
  readonly spanId: string;
  readonly startMs: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly model: string | null;
}

export interface ToolCall {
  readonly spanId: string;
  readonly startMs: number | null;
  readonly tool: string;
  /** Raw argument payload as a string, if the trace carried one. */
  readonly args: string | null;
  /** Stable hash of the arguments, for "identical call" comparisons. */
  readonly argsHash: string | null;
  /** Parsed argument object when args is a JSON object; otherwise null. */
  readonly argsObject: Readonly<Record<string, unknown>> | null;
  /** Tool output payload as a string, if the trace carried one. */
  readonly output: string | null;
  /** Span status: true = OK/unset, false = error. */
  readonly ok: boolean;
}

export interface Turn {
  readonly id: string;
  readonly traceId: string;
  readonly startMs: number | null;
  readonly generations: readonly Generation[];
  readonly toolCalls: readonly ToolCall[];
  /** Sum of all reported generation tokens in this turn (0 if none reported). */
  readonly totalTokens: number;
}

export type Severity = "low" | "medium" | "high";

export interface Finding {
  readonly detector: string;
  readonly severity: Severity;
  /** One human sentence: what happened, where, how big. */
  readonly summary: string;
  /** Tokens attributable to this failure — the ranking currency. */
  readonly tokensBurned: number;
  readonly turnId: string | null;
  /** Span ids a human can look up in their tracing UI. */
  readonly evidence: readonly string[];
}

/** A detector is a pure function: turns in, findings out. */
export type Detector = (turns: readonly Turn[]) => Finding[];

const SEVERITY_ORDER: Record<Severity, number> = { low: 0, medium: 1, high: 2 };

export function meetsSeverity(finding: Finding, minimum: Severity): boolean {
  return SEVERITY_ORDER[finding.severity] >= SEVERITY_ORDER[minimum];
}

/** FNV-1a — tiny, stable, dependency-free. Collision risk is irrelevant at
 * "how many distinct tool arguments appear in one trace" scale. */
export function hashString(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** JSON.stringify with sorted keys, so equal objects hash equally. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(",")}}`;
}
