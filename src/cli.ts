#!/usr/bin/env node
/**
 * Two commands, both thin wrappers over the library:
 *
 *   spanwatch analyze <traces.jsonl> [--html report.html]
 *   spanwatch dev [--port 4318] [--host 127.0.0.1] [--webhook <url>] [--min-severity high] [--html report.html]
 */

import { writeFile } from "node:fs/promises";
import process from "node:process";
import type { Severity } from "./model.js";
import { ingestOtelFile } from "./ingest/otel.js";
import { rebuildTurns } from "./rebuild.js";
import { analyze } from "./analyze.js";
import { renderTerminal } from "./report/terminal.js";
import { renderHtml } from "./report/html.js";
import { startReceiver } from "./receiver.js";

const USAGE = `spanwatch — a failure detector for AI agent traces

  spanwatch analyze <traces.jsonl> [--html report.html]
  spanwatch dev [--port 4318] [--host 127.0.0.1] [--webhook <url>] [--min-severity low|medium|high] [--html report.html]
`;

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function runAnalyze(args: string[]): Promise<void> {
  const path = args.find((a) => !a.startsWith("--") && a !== flag(args, "--html"));
  if (!path) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const turns = rebuildTurns(await ingestOtelFile(path));
  const findings = analyze(turns, {
    onDetectorError: (name, error) => process.stderr.write(`warning: detector ${name} failed: ${String(error)}\n`),
  });
  process.stdout.write(`${renderTerminal(turns, findings)}\n`);
  const htmlPath = flag(args, "--html");
  if (htmlPath) {
    await writeFile(htmlPath, renderHtml(turns, findings), "utf8");
    process.stdout.write(`\nhtml report written to ${htmlPath}\n`);
  }
  if (findings.some((f) => f.severity === "high")) process.exitCode = 1; // CI-friendly
}

async function runDev(args: string[]): Promise<void> {
  const minSeverity = (flag(args, "--min-severity") ?? "low") as Severity;
  const host = flag(args, "--host") ?? "127.0.0.1";
  const receiver = await startReceiver({
    port: Number(flag(args, "--port") ?? 4318),
    host,
    webhook: flag(args, "--webhook"),
    minSeverity,
    onBatch: (received, total) => {
      process.stderr.write(`● received ${received} spans (${total} total)\n`);
    },
    onFinding: (finding) => {
      process.stderr.write(`⚠ ${finding.detector}: ${finding.summary}\n`);
    },
  });

  process.stderr.write(
    `spanwatch listening on http://${host}:${receiver.port}\n` +
      `point your app:  OTEL_EXPORTER_OTLP_ENDPOINT=http://${host}:${receiver.port}\n` +
      `Ctrl-C for the report\n\n`,
  );

  process.on("SIGINT", () => {
    void (async () => {
      const turns = receiver.turns();
      const findings = receiver.findings();
      process.stdout.write(`\n\n${renderTerminal(turns, findings)}\n`);
      const htmlPath = flag(args, "--html");
      if (htmlPath) {
        await writeFile(htmlPath, renderHtml(turns, findings), "utf8");
        process.stdout.write(`\nhtml report written to ${htmlPath}\n`);
      }
      await receiver.close();
      process.exit(findings.some((f) => f.severity === "high") ? 1 : 0);
    })();
  });
}

const [, , command, ...rest] = process.argv;
if (command === "analyze") {
  void runAnalyze(rest);
} else if (command === "dev") {
  void runDev(rest);
} else {
  process.stderr.write(USAGE);
  process.exitCode = command ? 2 : 0;
}
