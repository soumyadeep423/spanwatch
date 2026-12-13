/**
 * The `dev` mode: spanwatch AS the OTLP endpoint. It listens on this machine
 * only (127.0.0.1) unless told otherwise: traces carry prompts and tool
 * arguments, and nothing else on the network has any business sending them
 * here or filling this process's memory. OTLP/HTTP-JSON only —
 * an HTTP POST with a JSON body, which node:http handles without a single
 * dependency. gRPC is deliberately out: locally every SDK can fall back to
 * HTTP, and a collector can forward for anyone who insists.
 *
 * Detection re-runs per batch; anything NEW prints immediately (and fires the
 * webhook, if configured), so a loop warns on its 4th call, not after its 9th.
 * Webhook posts are fire-and-forget: a dead URL must never break analysis.
 */

import { createServer, type Server } from "node:http";
import type { Finding, Severity, Turn } from "./model.js";
import { meetsSeverity } from "./model.js";
import { ingestOtlpRequest, type RawSpan } from "./ingest/otel.js";
import { rebuildTurns } from "./rebuild.js";
import { analyze } from "./analyze.js";

/** Large enough for any real batch; small enough that one request cannot exhaust memory. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface ReceiverOptions {
  readonly port?: number;
  /** Interface to listen on. Default 127.0.0.1: reachable from this machine only. */
  readonly host?: string;
  /** Largest request body accepted, in bytes. Default 16 MiB. */
  readonly maxBodyBytes?: number;
  readonly webhook?: string;
  readonly minSeverity?: Severity;
  /** Called once per NEW finding, as batches arrive. */
  readonly onFinding?: (finding: Finding) => void;
  readonly onBatch?: (spanCount: number, totalSpans: number) => void;
}

export interface Receiver {
  readonly server: Server;
  readonly port: number;
  /** Everything received so far, rebuilt. */
  turns(): Turn[];
  /** Full analysis over everything received so far. */
  findings(): Finding[];
  close(): Promise<void>;
}

/**
 * What makes a finding "the same one" between batches. The summary is left out
 * on purpose: it carries the running count ("called 4x", then "5x"), and keying
 * on it announced a growing loop again on every call. The first evidence span
 * identifies the failure; severity is included so an escalation is announced.
 */
function findingKey(finding: Finding): string {
  return `${finding.detector}|${finding.turnId ?? ""}|${finding.evidence[0] ?? ""}|${finding.severity}`;
}

export function startReceiver(options: ReceiverOptions = {}): Promise<Receiver> {
  const spans: RawSpan[] = [];
  const reported = new Set<string>();
  const host = options.host ?? "127.0.0.1";
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;

  const server = createServer((req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const contentType = req.headers["content-type"] ?? "";
    if (contentType.includes("protobuf") || contentType.includes("grpc")) {
      res.writeHead(415, { "content-type": "application/json" })
        .end(JSON.stringify({ error: "spanwatch accepts OTLP/HTTP JSON only — set OTEL_EXPORTER_OTLP_PROTOCOL=http/json" }));
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBodyBytes) {
        tooLarge = true;
        chunks.length = 0;
        res.writeHead(413, { "content-type": "application/json", connection: "close" })
          .end(JSON.stringify({ error: `batch larger than ${maxBodyBytes} bytes` }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) return;
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const received = ingestOtlpRequest(body);
        spans.push(...received);
        options.onBatch?.(received.length, spans.length);

        const fresh = analyze(rebuildTurns(spans)).filter((f) => !reported.has(findingKey(f)));
        for (const finding of fresh) {
          reported.add(findingKey(finding));
          options.onFinding?.(finding);
          if (options.webhook && meetsSeverity(finding, options.minSeverity ?? "low")) {
            postWebhook(options.webhook, finding);
          }
        }
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      } catch {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid JSON" }));
      }
    });
  });

  function postWebhook(url: string, finding: Finding): void {
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...finding, at: new Date().toISOString() }),
    }).catch(() => {
      // fire-and-forget: a dead webhook never breaks the analysis
    });
  }

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 4318, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : (options.port ?? 4318);
      resolve({
        server,
        port,
        turns: () => rebuildTurns(spans),
        findings: () => analyze(rebuildTurns(spans)),
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
