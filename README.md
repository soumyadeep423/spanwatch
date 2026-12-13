<div align="center">

# spanwatch

**Not another tracing platform. A failure detector that reads the traces you already have.**

[![npm](https://img.shields.io/npm/v/spanwatch.svg)](https://www.npmjs.com/package/spanwatch)
[![Tests](https://img.shields.io/badge/tests-45%20passing-brightgreen.svg)](tests/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Dependencies](https://img.shields.io/badge/dependencies-zero-lightgrey.svg)](package.json)

</div>

---

Your tracing platform shows you ten thousand spans. It does not tell you that `search_flights` returned an empty array nine times with status OK, that the model kept retrying it, and that the turn burned 433,080 tokens before anyone noticed. spanwatch does:

```text
spanwatch — 4 traces, 4 turns, 445,680 tokens analysed

[1] silent_tool_failure  (high)  ~433,080 tokens
    search_flights returned an empty result 9/9 times (status OK); the model
    kept going instead of surfacing it
    turn s7 · spans s9, s11, s13, s15, s17, s19, +3 more

[2] runaway_turn  (high)  (~428,880 already counted above)
    turn spent 433,080 tokens — 103x the median turn (4,200)

[3] tool_loop  (high)  (~384,960 already counted above)
    search_flights called 9x with identical args {"from":"BOM","to":"AMS"} in one turn
```

The loop, the empty results behind it and the runaway turn they produced are three views of the same tokens. A token is charged to one finding only, so the numbers add up to what was really spent, and the cause comes first.

It reads standard **OpenTelemetry GenAI** spans, so it works with whatever produced them — Vercel AI SDK, LangChain.js, Mastra, or hand-instrumented calls — and it never phones home: analysis is local, nothing is uploaded, no account exists.

## Three ways in

**Files** — post-mortems and CI artifacts:

```bash
npx spanwatch analyze traces.jsonl --html report.html
```

Exits non-zero when a high-severity failure is found, so it doubles as a CI gate.

**Live** — the debug loop. spanwatch *is* an OTLP endpoint:

```bash
npx spanwatch dev
# point your app:  OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
# reproduce the bug; warnings fire as spans stream in; Ctrl-C → full report
```

```text
● received 6 spans (6 total)
⚠ tool_loop: lookup called 4x with identical args {"id":7} in one turn
```

Add `--webhook <url> --min-severity high` to get one POST per new finding — silence when healthy — which turns a staging box into a monitored one with a single env var.

**Code** — agent regression tests:

```ts
import { ingestOtelFile, rebuildTurns, analyze } from "spanwatch";

const findings = analyze(rebuildTurns(await ingestOtelFile("e2e/traces.jsonl")));
expect(findings.filter(f => f.severity === "high")).toEqual([]);
// a new prompt that introduces a tool loop now fails the build
```

## What it detects

| Detector | Fires when |
|---|---|
| `tool_loop` | the same tool is called with identical arguments again and again in one turn. If the trace did not record arguments, only a long run is reported, at low severity |
| `runaway_turn` | one turn spends a large multiple of the median turn |
| `silent_tool_failure` | a tool keeps returning empty results with status OK, and the model keeps going |
| `argument_drift` | a user-supplied fact changes between calls in one conversation while its sibling fields hold constant |
| `dead_tool` | a tool fails nearly every call across the window |
| `retry_storm` | the same failing call is carried across turns and retried at full price |
| `cost_anomaly` | spend jumps sharply against the immediately preceding turns |

Every finding carries the same shape: what happened, how many tokens it burned, and the span ids to look up in your tracing UI. Findings are ranked by tokens burned — cost is the severity currency, not vibes.

## How it works

```text
traces (file or live OTLP POST)
   │  ingest: normalise OTel GenAI spans — the only OTel-aware code
   ▼
rebuild: flat spans → Turns (generations + tool calls, in order)
   ▼
detect: 7 pure functions, turns in → findings out
   ▼
rank by tokens burned → terminal report · single-file HTML · webhook
```

The HTML report is one self-contained file — inline styles, inline SVG chart, light/dark aware, nothing fetched from anywhere. That's the dashboard; there is no server.

## Design rules

1. **Reads standards, not SDKs.** OTel GenAI semantic conventions in; no per-framework capture code.
2. **Local only.** Your prompts and tool arguments never leave your machine, and the live receiver listens on `127.0.0.1` only unless you pass `--host`.
3. **Zero runtime dependencies.** `node:http` is the whole server.
4. **Evidence or it didn't happen.** Every finding names its spans.
5. **A broken detector never breaks the analysis.**

## Layout

```text
src/
├── ingest/otel.ts      the one OTel-aware file (JSONL + OTLP/HTTP JSON)
├── rebuild.ts          flat spans → Turns
├── detectors/          one module per failure mode + registry
├── analyze.ts          the engine: turns in, ranked findings out
├── report/             terminal.ts + html.ts (self-contained)
├── receiver.ts         `dev` mode: spanwatch as the OTLP endpoint
└── cli.ts              thin wrapper over the library
```

Adding a detector is one module and one registry line.

## Status

Working: OTel GenAI ingest (JSONL files and live OTLP/HTTP JSON), all seven detectors, terminal + HTML reports, webhook notifications, CI-friendly exit codes.

Live-verified against a real agent: a Vercel AI SDK agent on Gemini, instrumented with the official `@ai-sdk/otel` integration, streamed spans into `spanwatch dev` — which flagged `tool_loop` while the agent was still running and `silent_tool_failure` as its root cause (the flight-search tool returned empty with status OK, three times, and the model kept going). That run also caught a real ingest bug: exporters JSON-stringify tool results that are often already JSON, so an empty array arrives as `"[]"` — quotes included; the degeneracy check now unwraps encoding layers, with a regression test.

Not yet: gRPC and protobuf ingest. Most exporters send protobuf by default, so set `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, or forward through a collector.

Know before you rely on it:

- Thresholds are fixed in code for now (a loop is 3 identical calls, a runaway turn is 5x the median).
- `runaway_turn` and `cost_anomaly` compare turns across the whole file or session you give it. Feed it one agent's traffic at a time for a fair baseline.
- A conversation is the session id the trace carries (`gen_ai.conversation.id`, `session.id`), or else the trace.
- The live receiver keeps every span in memory until you stop it. It is a debugging tool, not a service.

## Development

```bash
npm install
npm test          # vitest, 45 tests, fake traces only: no network, no keys
npm run build     # tsup → dist/
```

## Licence

[MIT](LICENSE)
