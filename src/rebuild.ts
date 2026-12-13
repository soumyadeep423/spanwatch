/**
 * Spans arrive flat; detectors need the story. A Turn is a root GenAI activity
 * and everything beneath it: we walk each span up its parent chain to the
 * highest ancestor that exists in the trace, and group by that root. Traces
 * whose spans share no common root (partial exports) fall back to one turn per
 * trace — a defensible reading of incomplete data, not an error.
 */

import type { Turn } from "./model.js";
import type { RawSpan } from "./ingest/otel.js";
import { isGeneration, isToolCall, sessionOf, toGeneration, toToolCall } from "./ingest/otel.js";

function rootOf(span: RawSpan, byId: ReadonlyMap<string, RawSpan>): RawSpan {
  let current = span;
  const seen = new Set<string>([current.spanId]); // cycle guard for malformed traces
  while (current.parentSpanId !== null) {
    const parent = byId.get(current.parentSpanId);
    if (!parent || seen.has(parent.spanId)) break;
    seen.add(parent.spanId);
    current = parent;
  }
  return current;
}

export function rebuildTurns(spans: readonly RawSpan[]): Turn[] {
  const byTrace = new Map<string, RawSpan[]>();
  for (const span of spans) {
    const list = byTrace.get(span.traceId);
    if (list) list.push(span);
    else byTrace.set(span.traceId, [span]);
  }

  const turns: Turn[] = [];
  for (const [traceId, traceSpans] of byTrace) {
    const byId = new Map(traceSpans.map((s) => [s.spanId, s]));
    const groups = new Map<string, RawSpan[]>();
    for (const span of traceSpans) {
      const rootId = rootOf(span, byId).spanId;
      const group = groups.get(rootId);
      if (group) group.push(span);
      else groups.set(rootId, [span]);
    }

    for (const [rootId, group] of groups) {
      group.sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));
      const generations = group.filter(isGeneration).map(toGeneration);
      const toolCalls = group.filter((s) => !isGeneration(s) && isToolCall(s)).map(toToolCall);
      if (generations.length === 0 && toolCalls.length === 0) continue; // non-AI subtree
      turns.push({
        id: rootId,
        traceId,
        sessionId: group.map(sessionOf).find((id) => id !== null) ?? null,
        startMs: group[0]?.startMs ?? null,
        generations,
        toolCalls,
        totalTokens: generations.reduce(
          (sum, g) => sum + (g.inputTokens ?? 0) + (g.outputTokens ?? 0),
          0,
        ),
      });
    }
  }

  turns.sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));
  return turns;
}
