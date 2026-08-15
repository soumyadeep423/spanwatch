import { describe, expect, it } from "vitest";
import { ingestOtelText, ingestOtlpRequest } from "../src/ingest/otel.js";
import { rebuildTurns } from "../src/rebuild.js";
import { generation, root, toJsonl, toOtlpEnvelope, toolCall, idOf } from "./fixtures.js";

describe("ingest", () => {
  it("reads bare-span jsonl lines", () => {
    const r = root("t1");
    const spans = ingestOtelText(toJsonl([r, generation(idOf(r), { in: 100, out: 20 })]));
    expect(spans).toHaveLength(2);
    expect(spans[1]?.attributes["gen_ai.usage.input_tokens"]).toBe(100);
  });

  it("reads OTLP envelopes with attribute arrays — the wire shape", () => {
    const r = root("t1");
    const g = generation(idOf(r), { in: 100, out: 20 });
    const spans = ingestOtlpRequest(toOtlpEnvelope([r, g]));
    expect(spans).toHaveLength(2);
    // intValue arrives as a string in OTLP JSON and must come back a number
    expect(spans[1]?.attributes["gen_ai.usage.input_tokens"]).toBe(100);
  });

  it("survives torn lines instead of dying on them", () => {
    const r = root("t1");
    const text = `${JSON.stringify(r)}\n{"truncated": tru\n`;
    expect(ingestOtelText(text)).toHaveLength(1);
  });

  it("reports null, never zero, for missing usage", () => {
    const r = root("t1");
    const t = toolCall(idOf(r), "search");
    const turns = rebuildTurns(ingestOtelText(toJsonl([r, t])));
    expect(turns[0]?.toolCalls[0]?.args).toBeNull();
    expect(turns[0]?.toolCalls[0]?.output).toBeNull();
  });
});

describe("rebuild", () => {
  it("groups spans under their root into one turn", () => {
    const r = root("t1");
    const spans = [r, generation(idOf(r), { in: 50, out: 10 }), toolCall(idOf(r), "search", { args: { q: "x" } })];
    const turns = rebuildTurns(ingestOtelText(toJsonl(spans)));
    expect(turns).toHaveLength(1);
    expect(turns[0]?.generations).toHaveLength(1);
    expect(turns[0]?.toolCalls).toHaveLength(1);
    expect(turns[0]?.totalTokens).toBe(60);
  });

  it("keeps separate roots as separate turns", () => {
    const r1 = root("t1", 1000);
    const r2 = root("t1", 2000);
    const spans = [r1, generation(idOf(r1), { in: 10, out: 5 }), r2, generation(idOf(r2), { in: 20, out: 5 })];
    const turns = rebuildTurns(ingestOtelText(toJsonl(spans)));
    expect(turns).toHaveLength(2);
    expect(turns.map((t) => t.totalTokens)).toEqual([15, 25]);
  });

  it("drops subtrees with no AI content", () => {
    const r = root("t1");
    const noise = { ...root("t1"), attributes: {} };
    const turns = rebuildTurns(ingestOtelText(toJsonl([r, generation(idOf(r), { in: 5, out: 5 }), noise])));
    expect(turns).toHaveLength(1);
  });
});
