/**
 * Span builders for tests: hand-written fakes shaped like real OTLP output,
 * so no OTel packages are needed to exercise every path — the same fakes
 * philosophy as cachemux's test suite.
 */

let spanCounter = 0;

export interface SpanInput {
  traceId?: string;
  parent?: string | null;
  name?: string;
  startMs?: number;
  ok?: boolean;
  attributes?: Record<string, unknown>;
}

export function span(input: SpanInput = {}): Record<string, unknown> {
  spanCounter += 1;
  return {
    traceId: input.traceId ?? "t1",
    spanId: `s${spanCounter}`,
    ...(input.parent ? { parentSpanId: input.parent } : {}),
    name: input.name ?? "span",
    startTimeUnixNano: String((input.startMs ?? spanCounter * 1000) * 1e6),
    ...(input.ok === false ? { status: { code: 2 } } : {}),
    attributes: input.attributes ?? {},
  };
}

export function root(traceId: string, startMs?: number): Record<string, unknown> {
  return span({ traceId, name: "agent turn", startMs, attributes: { "gen_ai.operation.name": "chat" } });
}

export function generation(parent: string, tokens: { in: number; out: number }, traceId = "t1", startMs?: number): Record<string, unknown> {
  return span({
    traceId,
    parent,
    name: "llm.generate",
    startMs,
    attributes: {
      "gen_ai.usage.input_tokens": tokens.in,
      "gen_ai.usage.output_tokens": tokens.out,
      "gen_ai.request.model": "test-model",
    },
  });
}

export function toolCall(
  parent: string,
  tool: string,
  options: { args?: unknown; output?: string; ok?: boolean; traceId?: string; startMs?: number } = {},
): Record<string, unknown> {
  return span({
    traceId: options.traceId ?? "t1",
    parent,
    name: `tool ${tool}`,
    startMs: options.startMs,
    ok: options.ok,
    attributes: {
      "gen_ai.tool.name": tool,
      ...(options.args !== undefined ? { "gen_ai.tool.call.arguments": JSON.stringify(options.args) } : {}),
      ...(options.output !== undefined ? { "gen_ai.tool.call.result": options.output } : {}),
    },
  });
}

export function toJsonl(spans: Record<string, unknown>[]): string {
  return spans.map((s) => JSON.stringify(s)).join("\n");
}

export function toOtlpEnvelope(spans: Record<string, unknown>[]): Record<string, unknown> {
  // OTLP attribute arrays, the wire shape SDKs actually POST.
  const wireSpans = spans.map((s) => ({
    ...s,
    attributes: Object.entries(s.attributes as Record<string, unknown>).map(([key, value]) => ({
      key,
      value: typeof value === "number" ? { intValue: String(value) } : { stringValue: String(value) },
    })),
  }));
  return { resourceSpans: [{ scopeSpans: [{ spans: wireSpans }] }] };
}

/** id of the span object (they're generated) */
export function idOf(s: Record<string, unknown>): string {
  return s.spanId as string;
}
