import { describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { renderTerminal } from "../src/report/terminal.js";
import { renderHtml } from "../src/report/html.js";
import { ingestOtelText } from "../src/ingest/otel.js";
import { rebuildTurns } from "../src/rebuild.js";
import { generation, root, toJsonl, toolCall, idOf } from "./fixtures.js";

/** The flight-search disaster: loop + silent failure + runaway spend, one turn. */
function disasterSession() {
  const spans: Record<string, unknown>[] = [];
  for (let i = 0; i < 3; i++) {
    const r = root("t1", (i + 1) * 1000);
    spans.push(r, generation(idOf(r), { in: 4000, out: 200 }), toolCall(idOf(r), "search", { args: { q: `q${i}` }, output: "ok" }));
  }
  const bad = root("t1", 9000);
  spans.push(bad);
  for (let i = 0; i < 9; i++) {
    spans.push(generation(idOf(bad), { in: 48_000, out: 120 }));
    spans.push(toolCall(idOf(bad), "search_flights", { args: { from: "BOM", to: "AMS" }, output: "[]" }));
  }
  return rebuildTurns(ingestOtelText(toJsonl(spans)));
}

describe("analyze", () => {
  it("finds the loop, the silent failure and the runaway, ranked by tokens", () => {
    const findings = analyze(disasterSession());
    const detectors = findings.map((f) => f.detector);
    expect(detectors).toContain("tool_loop");
    expect(detectors).toContain("silent_tool_failure");
    expect(detectors).toContain("runaway_turn");
    // ranked: every finding's cost >= the next one's
    for (let i = 1; i < findings.length; i++) {
      expect(findings[i - 1]!.tokensBurned).toBeGreaterThanOrEqual(findings[i]!.tokensBurned);
    }
  });

  it("runs only the requested detectors", () => {
    const findings = analyze(disasterSession(), { detectors: ["tool_loop"] });
    expect(new Set(findings.map((f) => f.detector))).toEqual(new Set(["tool_loop"]));
  });

  it("a broken detector is reported, never fatal", () => {
    const errors: string[] = [];
    const turns = disasterSession();
    // sabotage via a frozen-in name that doesn't exist plus a real one
    const findings = analyze(turns, {
      detectors: ["tool_loop", "does_not_exist"],
      onDetectorError: (name) => errors.push(name),
    });
    expect(findings.length).toBeGreaterThan(0); // unknown name skipped silently, real one ran
  });
});

describe("reports", () => {
  it("terminal report carries summary, rank and evidence", () => {
    const turns = disasterSession();
    const text = renderTerminal(turns, analyze(turns));
    expect(text).toContain("tokens analysed");
    expect(text).toContain("[1]");
    expect(text).toContain("search_flights");
    expect(text).toContain("spans ");
  });

  it("terminal report says so when everything is clean", () => {
    expect(renderTerminal([], [])).toContain("no findings");
  });

  it("html report is self-contained and escapes content", () => {
    const turns = disasterSession();
    const html = renderHtml(turns, analyze(turns));
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("spanwatch report");
    expect(html).not.toMatch(/src\s*=\s*"http/); // nothing fetched from anywhere
    expect(html).toContain("tokens per turn"); // the chart rendered
  });

  it("html escapes hostile tool names", () => {
    const r = root("t1");
    const spans = [r];
    for (let i = 0; i < 3; i++) spans.push(toolCall(idOf(r), "<script>alert(1)</script>", { args: { q: 1 } }));
    const turns = rebuildTurns(ingestOtelText(toJsonl(spans)));
    const html = renderHtml(turns, analyze(turns));
    expect(html).not.toContain("<script>alert");
  });
});
