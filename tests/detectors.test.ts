import { describe, expect, it } from "vitest";
import { ingestOtelText } from "../src/ingest/otel.js";
import { rebuildTurns } from "../src/rebuild.js";
import { DETECTORS } from "../src/detectors/index.js";
import { generation, root, toJsonl, toolCall, idOf } from "./fixtures.js";
import type { Turn } from "../src/model.js";

function turnsFrom(spans: Record<string, unknown>[]): Turn[] {
  return rebuildTurns(ingestOtelText(toJsonl(spans)));
}

/** A healthy little session: three modest turns, distinct tool calls. */
function healthySession(): Record<string, unknown>[] {
  const spans: Record<string, unknown>[] = [];
  for (let i = 0; i < 3; i++) {
    const r = root("t1", (i + 1) * 1000);
    spans.push(r, generation(idOf(r), { in: 4000, out: 300 }), toolCall(idOf(r), "search", { args: { q: `query ${i}` }, output: `result ${i}` }));
  }
  return spans;
}

describe("tool_loop", () => {
  it("fires on repeated identical calls in one turn", () => {
    const r = root("t1");
    const spans = [r, generation(idOf(r), { in: 8000, out: 100 })];
    for (let i = 0; i < 4; i++) spans.push(toolCall(idOf(r), "search_flights", { args: { from: "BOM", to: "AMS" } }));
    const findings = DETECTORS.tool_loop!(turnsFrom(spans));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.summary).toContain("search_flights called 4x");
    expect(findings[0]?.evidence).toHaveLength(4);
  });

  it("stays quiet when the same tool gets different arguments", () => {
    const r = root("t1");
    const spans = [r, generation(idOf(r), { in: 8000, out: 100 })];
    for (let i = 0; i < 4; i++) spans.push(toolCall(idOf(r), "search", { args: { q: `different ${i}` } }));
    expect(DETECTORS.tool_loop!(turnsFrom(spans))).toHaveLength(0);
  });

  it("argument key order does not defeat identity", () => {
    const r = root("t1");
    const spans = [
      r,
      toolCall(idOf(r), "search", { args: { a: 1, b: 2 } }),
      toolCall(idOf(r), "search", { args: { b: 2, a: 1 } }),
      toolCall(idOf(r), "search", { args: { a: 1, b: 2 } }),
    ];
    expect(DETECTORS.tool_loop!(turnsFrom(spans))).toHaveLength(1);
  });
});

describe("runaway_turn", () => {
  it("flags a turn that dwarfs the median", () => {
    const spans = healthySession();
    const r = root("t1", 9000);
    spans.push(r, generation(idOf(r), { in: 400_000, out: 2000 }));
    const findings = DETECTORS.runaway_turn!(turnsFrom(spans));
    expect(findings).toHaveLength(1);
    // the excess over a normal turn (median 4,300), not the whole turn
    expect(findings[0]?.tokensBurned).toBe(402_000 - 4_300);
  });

  it("needs enough peers to judge", () => {
    const r = root("t1");
    const spans = [r, generation(idOf(r), { in: 400_000, out: 2000 })];
    expect(DETECTORS.runaway_turn!(turnsFrom(spans))).toHaveLength(0);
  });
});

describe("silent_tool_failure", () => {
  it("fires when a tool keeps returning empty with status OK", () => {
    const r = root("t1");
    const spans = [
      r,
      generation(idOf(r), { in: 9000, out: 100 }),
      toolCall(idOf(r), "search", { args: { q: "x" }, output: "[]" }),
      toolCall(idOf(r), "search", { args: { q: "x" }, output: "[]" }),
    ];
    const findings = DETECTORS.silent_tool_failure!(turnsFrom(spans));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.summary).toContain("empty result 2/2");
  });

  it("does not judge calls whose output was not recorded", () => {
    const r = root("t1");
    const spans = [r, toolCall(idOf(r), "search", { args: { q: "x" } }), toolCall(idOf(r), "search", { args: { q: "x" } })];
    expect(DETECTORS.silent_tool_failure!(turnsFrom(spans))).toHaveLength(0);
  });

  it("catches double-encoded empty results — found on live Vercel AI SDK traffic", () => {
    const r = root("t1");
    // the exporter stringifies the tool's already-JSON return: [] arrives as "\"[]\""
    const spans = [
      r,
      toolCall(idOf(r), "search", { args: { q: "x" }, output: '"[]"' }),
      toolCall(idOf(r), "search", { args: { q: "x" }, output: '"[]"' }),
    ];
    expect(DETECTORS.silent_tool_failure!(turnsFrom(spans))).toHaveLength(1);
  });

  it("a genuinely useful result clears the tool", () => {
    const r = root("t1");
    const spans = [
      r,
      toolCall(idOf(r), "search", { output: "[]" }),
      toolCall(idOf(r), "search", { output: "{\"flights\": [1, 2]}" }),
    ];
    expect(DETECTORS.silent_tool_failure!(turnsFrom(spans))).toHaveLength(0);
  });
});

describe("argument_drift", () => {
  it("fires when one field changes while anchors hold", () => {
    const r1 = root("t1", 1000);
    const r2 = root("t1", 2000);
    const spans = [
      r1,
      toolCall(idOf(r1), "kundli", { args: { name: "Rupa", birth_date: "1998-02-17", birth_time: "18:17", city: "Sirsa" } }),
      r2,
      toolCall(idOf(r2), "kundli", { args: { name: "Rupa", birth_date: "1998-02-17", birth_time: "18:17", city: "Mumbai" } }),
    ];
    const findings = DETECTORS.argument_drift!(turnsFrom(spans));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.summary).toContain('"city" drifted');
  });

  it("a subject switch (everything changes) is not drift", () => {
    const r1 = root("t1", 1000);
    const r2 = root("t1", 2000);
    const spans = [
      r1,
      toolCall(idOf(r1), "kundli", { args: { name: "Rupa", birth_date: "1998-02-17", city: "Sirsa" } }),
      r2,
      toolCall(idOf(r2), "kundli", { args: { name: "Vedant", birth_date: "2003-07-03", city: "Pune" } }),
    ];
    expect(DETECTORS.argument_drift!(turnsFrom(spans))).toHaveLength(0);
  });
});

describe("dead_tool", () => {
  it("flags a tool that fails nearly every call", () => {
    const spans: Record<string, unknown>[] = [];
    for (let i = 0; i < 3; i++) {
      const r = root("t1", (i + 1) * 1000);
      spans.push(r, toolCall(idOf(r), "broken_api", { args: { attempt: i }, ok: false }));
    }
    const findings = DETECTORS.dead_tool!(turnsFrom(spans));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.summary).toContain("broken_api failed 3/3");
  });
});

describe("retry_storm", () => {
  it("flags the same failing call carried across turns", () => {
    const spans: Record<string, unknown>[] = [];
    for (let i = 0; i < 3; i++) {
      const r = root("t1", (i + 1) * 1000);
      spans.push(r, generation(idOf(r), { in: 5000, out: 100 }), toolCall(idOf(r), "pay", { args: { order: "o-1" }, ok: false }));
    }
    const findings = DETECTORS.retry_storm!(turnsFrom(spans));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.summary).toContain("3x across 3 turns");
  });

  it("failures inside a single turn belong to tool_loop, not retry_storm", () => {
    const r = root("t1");
    const spans = [r];
    for (let i = 0; i < 3; i++) spans.push(toolCall(idOf(r), "pay", { args: { order: "o-1" }, ok: false }));
    expect(DETECTORS.retry_storm!(turnsFrom(spans))).toHaveLength(0);
  });
});

describe("cost_anomaly", () => {
  it("flags a sudden jump against the trailing window", () => {
    const spans: Record<string, unknown>[] = [];
    for (let i = 0; i < 3; i++) {
      const r = root("t1", (i + 1) * 1000);
      spans.push(r, generation(idOf(r), { in: 3000, out: 200 }));
    }
    const spike = root("t1", 9000);
    spans.push(spike, generation(idOf(spike), { in: 30_000, out: 500 }));
    const findings = DETECTORS.cost_anomaly!(turnsFrom(spans));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.summary).toContain("spend jumped");
  });
});

describe("a healthy session", () => {
  it("produces zero findings across every detector", () => {
    const turns = turnsFrom(healthySession());
    for (const [name, detector] of Object.entries(DETECTORS)) {
      expect(detector(turns), `detector ${name} should stay quiet`).toHaveLength(0);
    }
  });
});
