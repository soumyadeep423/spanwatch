/**
 * The one OTel-aware file. Accepts spans in the shapes they actually arrive:
 *
 *  - OTLP/JSON envelopes ({ resourceSpans: [{ scopeSpans: [{ spans: [...] }] }] })
 *    — what the collector's file exporter writes and what SDKs POST to /v1/traces
 *  - bare span objects (one per JSONL line) with either OTLP attribute arrays
 *    ([{ key, value: { stringValue } }]) or plain object attribute maps
 *
 * Everything is normalised into RawSpan, then rebuild.ts turns spans into Turns.
 * Attribute names follow the OTel GenAI semantic conventions, with fallbacks for
 * the older spellings exporters still emit — same philosophy as trying several
 * usage-field names per provider in cachemux.
 */

import { readFile } from "node:fs/promises";
import type { Generation, ToolCall } from "../model.js";
import { hashString, stableStringify } from "../model.js";

export interface RawSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly startMs: number | null;
  readonly ok: boolean;
  readonly attributes: Readonly<Record<string, unknown>>;
}

type Json = Record<string, unknown>;

const GENERATION_INPUT_KEYS = ["gen_ai.usage.input_tokens", "gen_ai.usage.prompt_tokens", "llm.usage.prompt_tokens"];
const GENERATION_OUTPUT_KEYS = ["gen_ai.usage.output_tokens", "gen_ai.usage.completion_tokens", "llm.usage.completion_tokens"];
const MODEL_KEYS = ["gen_ai.response.model", "gen_ai.request.model", "llm.model_name"];
const TOOL_NAME_KEYS = ["gen_ai.tool.name", "llm.tool.name", "tool.name"];
const TOOL_ARGS_KEYS = ["gen_ai.tool.call.arguments", "gen_ai.tool.args", "tool.arguments", "input.value"];
const TOOL_OUTPUT_KEYS = ["gen_ai.tool.call.result", "gen_ai.tool.output", "tool.result", "output.value"];
const SESSION_KEYS = ["gen_ai.conversation.id", "session.id", "langfuse.session.id"];

/** Unwrap an OTLP attribute value ({ stringValue: "x" } → "x"); pass plain values through. */
function unwrapValue(value: unknown): unknown {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const v = value as Json;
    if ("stringValue" in v) return v.stringValue;
    if ("intValue" in v) return Number(v.intValue);
    if ("doubleValue" in v) return v.doubleValue;
    if ("boolValue" in v) return v.boolValue;
  }
  return value;
}

/** Attributes arrive as OTLP [{key, value}] arrays or plain object maps. */
function normaliseAttributes(raw: unknown): Record<string, unknown> {
  if (Array.isArray(raw)) {
    const out: Record<string, unknown> = {};
    for (const entry of raw) {
      if (entry && typeof entry === "object" && "key" in entry) {
        const e = entry as Json;
        out[String(e.key)] = unwrapValue(e.value);
      }
    }
    return out;
  }
  if (raw && typeof raw === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Json)) out[k] = unwrapValue(v);
    return out;
  }
  return {};
}

/** startTimeUnixNano ("1723800000000000000"), startTime (ms) — normalise to ms. */
function toMs(span: Json): number | null {
  const nano = span.startTimeUnixNano ?? span.start_time_unix_nano;
  if (nano !== undefined) {
    const n = Number(nano);
    return Number.isFinite(n) ? Math.round(n / 1e6) : null;
  }
  const ms = span.startTime ?? span.start_time;
  if (ms !== undefined) {
    const n = Number(ms);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** OTLP status: { code: 2 } (or "STATUS_CODE_ERROR") means error; absent/unset/OK is fine. */
function isOk(span: Json): boolean {
  const status = span.status;
  if (!status || typeof status !== "object") return true;
  const code = (status as Json).code;
  return !(code === 2 || code === "2" || code === "STATUS_CODE_ERROR" || code === "ERROR");
}

function toRawSpan(span: Json): RawSpan | null {
  const traceId = span.traceId ?? span.trace_id;
  const spanId = span.spanId ?? span.span_id;
  if (typeof traceId !== "string" || typeof spanId !== "string") return null;
  const parent = span.parentSpanId ?? span.parent_span_id;
  return {
    traceId,
    spanId,
    parentSpanId: typeof parent === "string" && parent.length > 0 ? parent : null,
    name: typeof span.name === "string" ? span.name : "",
    startMs: toMs(span),
    ok: isOk(span),
    attributes: normaliseAttributes(span.attributes),
  };
}

/** Pull every span out of one parsed JSON value, whatever its wrapping. */
function spansFromValue(value: unknown): RawSpan[] {
  if (value === null || typeof value !== "object") return [];
  const v = value as Json;

  if (Array.isArray(v.resourceSpans)) {
    const out: RawSpan[] = [];
    for (const rs of v.resourceSpans as Json[]) {
      const scopes = (rs.scopeSpans ?? rs.instrumentationLibrarySpans) as Json[] | undefined;
      for (const scope of scopes ?? []) {
        for (const span of (scope.spans as Json[]) ?? []) {
          const raw = toRawSpan(span);
          if (raw) out.push(raw);
        }
      }
    }
    return out;
  }

  const single = toRawSpan(v);
  return single ? [single] : [];
}

/** Parse JSONL text: each line is an OTLP envelope or a bare span. */
export function ingestOtelText(text: string): RawSpan[] {
  const spans: RawSpan[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue; // a torn line in a trace file must not kill the analysis
    }
    spans.push(...spansFromValue(parsed));
  }
  return spans;
}

export async function ingestOtelFile(path: string): Promise<RawSpan[]> {
  return ingestOtelText(await readFile(path, "utf8"));
}

/** For the OTLP/HTTP receiver: one POST body → spans. */
export function ingestOtlpRequest(body: unknown): RawSpan[] {
  return spansFromValue(body);
}

function firstString(attrs: Readonly<Record<string, unknown>>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = attrs[key];
    if (typeof value === "string" && value.length > 0) return value;
    if (value !== undefined && value !== null && typeof value !== "object") return String(value);
  }
  return null;
}

function firstNumber(attrs: Readonly<Record<string, unknown>>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = attrs[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value !== "" && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

/** The conversation a span belongs to, if the exporter recorded one. */
export function sessionOf(span: RawSpan): string | null {
  return firstString(span.attributes, SESSION_KEYS);
}

export function isGeneration(span: RawSpan): boolean {
  return firstNumber(span.attributes, GENERATION_INPUT_KEYS) !== null
    || firstNumber(span.attributes, GENERATION_OUTPUT_KEYS) !== null;
}

export function isToolCall(span: RawSpan): boolean {
  return firstString(span.attributes, TOOL_NAME_KEYS) !== null;
}

export function toGeneration(span: RawSpan): Generation {
  return {
    spanId: span.spanId,
    startMs: span.startMs,
    inputTokens: firstNumber(span.attributes, GENERATION_INPUT_KEYS),
    outputTokens: firstNumber(span.attributes, GENERATION_OUTPUT_KEYS),
    model: firstString(span.attributes, MODEL_KEYS),
  };
}

export function toToolCall(span: RawSpan): ToolCall {
  const args = firstString(span.attributes, TOOL_ARGS_KEYS);
  let argsObject: Record<string, unknown> | null = null;
  let argsHash: string | null = null;
  if (args !== null) {
    try {
      const parsed: unknown = JSON.parse(args);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        argsObject = parsed as Record<string, unknown>;
      }
      argsHash = hashString(stableStringify(parsed));
    } catch {
      argsHash = hashString(args);
    }
  }
  return {
    spanId: span.spanId,
    startMs: span.startMs,
    tool: firstString(span.attributes, TOOL_NAME_KEYS) ?? "unknown",
    args,
    argsHash,
    argsObject,
    output: firstString(span.attributes, TOOL_OUTPUT_KEYS),
    ok: span.ok,
  };
}
