/**
 * spanwatch — not another tracing platform. A failure detector that reads
 * the traces you already have.
 *
 *   import { ingestOtelFile, rebuildTurns, analyze } from "spanwatch";
 *
 *   const turns = rebuildTurns(await ingestOtelFile("traces.jsonl"));
 *   const findings = analyze(turns);
 */

export type { Detector, Finding, Generation, Severity, ToolCall, Turn } from "./model.js";
export { meetsSeverity } from "./model.js";
export { ingestOtelFile, ingestOtelText, ingestOtlpRequest, type RawSpan } from "./ingest/otel.js";
export { rebuildTurns } from "./rebuild.js";
export { analyze, type AnalyzeOptions } from "./analyze.js";
export { DETECTORS } from "./detectors/index.js";
export { renderTerminal } from "./report/terminal.js";
export { renderHtml } from "./report/html.js";
export { startReceiver, type Receiver, type ReceiverOptions } from "./receiver.js";
