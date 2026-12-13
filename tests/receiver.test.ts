import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { startReceiver, type Receiver } from "../src/receiver.js";
import type { Finding } from "../src/model.js";
import { generation, root, toOtlpEnvelope, toolCall, idOf } from "./fixtures.js";

let receiver: Receiver | null = null;
afterEach(async () => {
  await receiver?.close();
  receiver = null;
});

async function post(port: number, body: unknown): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/v1/traces`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.status;
}

describe("otlp receiver", () => {
  it("accepts OTLP/HTTP JSON batches and finds failures live", async () => {
    const live: Finding[] = [];
    receiver = await startReceiver({ port: 0, onFinding: (f) => live.push(f) });

    const r = root("tlive");
    const batch: Record<string, unknown>[] = [r, generation(idOf(r), { in: 20_000, out: 100 })];
    for (let i = 0; i < 4; i++) batch.push(toolCall(idOf(r), "search_flights", { args: { from: "BOM", to: "AMS" }, traceId: "tlive" }));

    expect(await post(receiver.port, toOtlpEnvelope(batch))).toBe(200);

    expect(live.map((f) => f.detector)).toContain("tool_loop");
    expect(receiver.findings().map((f) => f.detector)).toContain("tool_loop");
  });

  it("never reports the same finding twice across batches", async () => {
    const live: Finding[] = [];
    receiver = await startReceiver({ port: 0, onFinding: (f) => live.push(f) });

    const r = root("tdup");
    const batch: Record<string, unknown>[] = [r];
    for (let i = 0; i < 4; i++) batch.push(toolCall(idOf(r), "search", { args: { q: "same" }, traceId: "tdup" }));

    await post(receiver.port, toOtlpEnvelope(batch));
    const afterFirst = live.length;
    await post(receiver.port, toOtlpEnvelope([])); // an empty follow-up batch
    expect(live.length).toBe(afterFirst);
  });

  it("posts new findings to the webhook, fire-and-forget", async () => {
    const received: unknown[] = [];
    const hook = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((done) => hook.listen(0, "127.0.0.1", () => done()));
    const hookPort = (hook.address() as { port: number }).port;

    receiver = await startReceiver({ port: 0, webhook: `http://127.0.0.1:${hookPort}/alert`, minSeverity: "medium" });

    const r = root("thook");
    const batch: Record<string, unknown>[] = [r];
    for (let i = 0; i < 4; i++) batch.push(toolCall(idOf(r), "search", { args: { q: "loop" }, traceId: "thook" }));
    await post(receiver.port, toOtlpEnvelope(batch));

    await new Promise((wait) => setTimeout(wait, 150)); // webhook is async by design
    expect(received.length).toBeGreaterThan(0);
    expect((received[0] as { detector: string }).detector).toBe("tool_loop");
    await new Promise<void>((done) => hook.close(() => done()));
  });

  it("a dead webhook never breaks the analysis", async () => {
    receiver = await startReceiver({ port: 0, webhook: "http://127.0.0.1:1/nowhere" });
    const r = root("tdead");
    const batch: Record<string, unknown>[] = [r];
    for (let i = 0; i < 4; i++) batch.push(toolCall(idOf(r), "search", { args: { q: "x" }, traceId: "tdead" }));
    expect(await post(receiver.port, toOtlpEnvelope(batch))).toBe(200);
    expect(receiver.findings().length).toBeGreaterThan(0);
  });

  it("tells protobuf senders how to switch to JSON", async () => {
    receiver = await startReceiver({ port: 0 });
    const res = await fetch(`http://127.0.0.1:${receiver.port}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/x-protobuf" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(res.status).toBe(415);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("http/json");
  });

  it("rejects malformed JSON with 400, not a crash", async () => {
    receiver = await startReceiver({ port: 0 });
    const res = await fetch(`http://127.0.0.1:${receiver.port}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
  });
});
