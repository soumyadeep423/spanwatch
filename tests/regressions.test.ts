/**
 * Each test here is a fault that was found in review and reproduced before it
 * was fixed. They all share one cause: a rule that was right for a single
 * hand-made trace and wrong for real traffic.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { DETECTORS } from "../src/detectors/index.js";
import { ingestOtelText } from "../src/ingest/otel.js";
import type { Turn } from "../src/model.js";
import { startReceiver, type Receiver } from "../src/receiver.js";
import { rebuildTurns } from "../src/rebuild.js";
import { renderTerminal } from "../src/report/terminal.js";
import { generation, idOf, root, span, toJsonl, toOtlpEnvelope, toolCall } from "./fixtures.js";

function turnsFrom(spans: Record<string, unknown>[]): Turn[] {
  return rebuildTurns(ingestOtelText(toJsonl(spans)));
}

describe("argument_drift is judged inside one conversation", () => {
  const weather = (city: string) => ({ city, units: "c", lang: "en" });

  it("two users asking about two cities is not one user whose city drifted", () => {
    const a = root("user-a", 1000);
    const b = root("user-b", 2000);
    const spans = [
      a, toolCall(idOf(a), "get_weather", { args: weather("Mumbai"), traceId: "user-a" }),
      b, toolCall(idOf(b), "get_weather", { args: weather("Pune"), traceId: "user-b" }),
    ];
    expect(DETECTORS.argument_drift!(turnsFrom(spans))).toHaveLength(0);
  });

  it("the same change inside one session, across traces, is still drift", () => {
    const session = { "session.id": "chat-42" };
    const a = span({ traceId: "trace-1", startMs: 1000, attributes: session });
    const b = span({ traceId: "trace-2", startMs: 2000, attributes: session });
    const spans = [
      a, toolCall(idOf(a), "get_weather", { args: weather("Mumbai"), traceId: "trace-1" }),
      b, toolCall(idOf(b), "get_weather", { args: weather("Pune"), traceId: "trace-2" }),
    ];
    const findings = DETECTORS.argument_drift!(turnsFrom(spans));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.summary).toContain('"city" drifted');
  });
});

describe("tool_loop needs arguments to call something a loop", () => {
  const calls = (count: number) => {
    const r = root("t1");
    const spans = [r, generation(idOf(r), { in: 8000, out: 100 })];
    for (let i = 0; i < count; i++) spans.push(toolCall(idOf(r), "search_docs")); // no args recorded
    return turnsFrom(spans);
  };

  it("three calls with no recorded arguments may be three different searches", () => {
    expect(DETECTORS.tool_loop!(calls(3))).toHaveLength(0);
  });

  it("a long run is still reported, as low severity, and says why it is unsure", () => {
    const findings = DETECTORS.tool_loop!(calls(8));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("low");
    expect(findings[0]?.summary).toContain("arguments were not recorded");
  });
});

describe("a token is only wasted once", () => {
  function badSession(): Turn[] {
    const spans: Record<string, unknown>[] = [];
    for (let i = 0; i < 3; i++) {
      const r = root("t1", (i + 1) * 1000);
      spans.push(r, generation(idOf(r), { in: 4000, out: 0 }));
    }
    const bad = root("t1", 9000);
    spans.push(bad, generation(idOf(bad), { in: 400_000, out: 0 }));
    for (let i = 0; i < 6; i++) spans.push(toolCall(idOf(bad), "search", { args: { q: 1 }, output: "[]", startMs: 9100 + i }));
    return turnsFrom(spans);
  }

  it("a loop wastes its repeats, not the whole turn", () => {
    const [finding] = DETECTORS.tool_loop!(badSession());
    expect(finding?.tokensBurned).toBe(Math.round((400_000 * 5) / 6)); // 5 of 6 calls
  });

  it("findings on one turn never add up to more than the turn spent", () => {
    const turns = badSession();
    const findings = analyze(turns);
    expect(findings.length).toBeGreaterThanOrEqual(3); // loop, silent failure, runaway, ...

    const charged = findings.reduce((sum, f) => sum + f.tokensBurned, 0);
    expect(charged).toBeLessThanOrEqual(400_000);
    // The overlap is not hidden: it is carried, and the report says so.
    expect(findings.some((f) => (f.tokensShared ?? 0) > 0)).toBe(true);
    expect(renderTerminal(turns, findings)).toContain("already counted above");
  });
});

describe("the dev receiver", () => {
  let receiver: Receiver | null = null;
  afterEach(async () => {
    await receiver?.close();
    receiver = null;
  });

  const send = (port: number, body: string) =>
    fetch(`http://127.0.0.1:${port}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body });

  it("listens on this machine only, by default", async () => {
    receiver = await startReceiver({ port: 0 });
    expect((receiver.server.address() as AddressInfo).address).toBe("127.0.0.1");
  });

  it("refuses a body larger than the limit", async () => {
    receiver = await startReceiver({ port: 0, maxBodyBytes: 1024 });
    const res = await send(receiver.port, JSON.stringify({ padding: "x".repeat(5000) }));
    expect(res.status).toBe(413);
    expect(receiver.turns()).toHaveLength(0);
  });

  it("announces a growing loop once, and again only when it gets worse", async () => {
    const alerts: { summary: string; severity: string }[] = [];
    const hook = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        alerts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((done) => hook.listen(0, "127.0.0.1", () => done()));
    const hookPort = (hook.address() as AddressInfo).port;
    receiver = await startReceiver({ port: 0, webhook: `http://127.0.0.1:${hookPort}/alert` });

    const r = root("tloop");
    const call = () => toolCall(idOf(r), "search", { args: { q: "loop" }, traceId: "tloop" });
    const post = (spans: Record<string, unknown>[]) => send(receiver!.port, JSON.stringify(toOtlpEnvelope(spans)));
    const settle = () => new Promise((wait) => setTimeout(wait, 120));

    await post([r, call(), call(), call(), call()]); // 4x: a loop, medium
    await settle();
    expect(alerts).toHaveLength(1);

    await post([call()]); // 5x: the same loop, still medium
    await settle();
    expect(alerts).toHaveLength(1);

    await post([call()]); // 6x: now high
    await settle();
    expect(alerts).toHaveLength(2);
    expect(alerts[1]?.severity).toBe("high");

    await new Promise<void>((done) => hook.close(() => done()));
  });
});
