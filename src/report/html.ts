/**
 * The single-file HTML report — the "dashboard" with no server. Inline CSS,
 * inline SVG for the cost-per-turn chart, light and dark via
 * prefers-color-scheme, nothing fetched from anywhere.
 */

import type { Finding, Turn } from "../model.js";

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const SEVERITY_COLOR: Record<string, string> = {
  high: "var(--bad)",
  medium: "var(--warn)",
  low: "var(--muted)",
};

function costChart(turns: readonly Turn[]): string {
  const measured = turns.filter((t) => t.totalTokens > 0);
  if (measured.length === 0) return "";
  const max = Math.max(...measured.map((t) => t.totalTokens));
  const barWidth = Math.max(8, Math.min(40, Math.floor(720 / measured.length) - 4));
  const width = measured.length * (barWidth + 4) + 50;
  const bars = measured
    .map((turn, i) => {
      const height = Math.max(2, Math.round((turn.totalTokens / max) * 150));
      const x = 45 + i * (barWidth + 4);
      return `<rect x="${x}" y="${170 - height}" width="${barWidth}" height="${height}" rx="2" fill="currentColor" opacity="0.55"><title>turn ${esc(turn.id)}: ${turn.totalTokens.toLocaleString("en-US")} tokens</title></rect>`;
    })
    .join("");
  return `
  <section>
    <h2>tokens per turn</h2>
    <div style="overflow-x:auto"><svg viewBox="0 0 ${width} 190" role="img" aria-label="Tokens spent per turn" style="max-width:100%;height:auto;min-width:${Math.min(width, 400)}px">
      <text x="4" y="24" font-size="11" fill="currentColor" opacity="0.6">${max.toLocaleString("en-US")}</text>
      <line x1="42" y1="170" x2="${width - 4}" y2="170" stroke="currentColor" opacity="0.3"/>
      ${bars}
    </svg></div>
  </section>`;
}

export function renderHtml(turns: readonly Turn[], findings: readonly Finding[]): string {
  const traces = new Set(turns.map((t) => t.traceId)).size;
  const tokens = turns.reduce((sum, t) => sum + t.totalTokens, 0);

  const cards = findings.length === 0
    ? `<p class="clean">No findings — every detector came back clean.</p>`
    : findings
        .map(
          (f, i) => `
    <article class="finding">
      <header>
        <span class="rank">${i + 1}</span>
        <code class="detector">${esc(f.detector)}</code>
        <span class="severity" style="color:${SEVERITY_COLOR[f.severity] ?? "var(--muted)"}">${f.severity}</span>
        ${f.tokensBurned > 0 ? `<span class="cost">~${f.tokensBurned.toLocaleString("en-US")} tokens</span>` : ""}
      </header>
      <p>${esc(f.summary)}</p>
      <details><summary>evidence (${f.evidence.length} span${f.evidence.length === 1 ? "" : "s"})${f.turnId ? ` · turn ${esc(f.turnId)}` : ""}</summary>
        <code class="evidence">${f.evidence.map(esc).join(" · ")}</code>
      </details>
    </article>`,
        )
        .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>spanwatch report</title>
<style>
  :root { --bg:#f7f7f5; --surface:#ffffff; --ink:#22262b; --muted:#69727c; --line:#dcdfd9; --bad:#b3403a; --warn:#a86414; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#15181c; --surface:#1d2126; --ink:#e5e8ea; --muted:#9aa4ad; --line:#333a41; --bad:#e07a72; --warn:#d99a4e; }
  }
  * { box-sizing: border-box; }
  body { background:var(--bg); color:var(--ink); font: 15px/1.6 -apple-system, "Segoe UI", Roboto, sans-serif; margin:0; padding:2.5rem 1.25rem 4rem; }
  main { max-width: 780px; margin: 0 auto; }
  h1 { font-size:1.7rem; margin:0 0 0.25rem; } h2 { font-size:1.05rem; margin:2.5rem 0 0.75rem; }
  .meta { color:var(--muted); margin:0 0 2rem; }
  .finding { background:var(--surface); border:1px solid var(--line); border-radius:10px; padding:1rem 1.25rem; margin:0.9rem 0; }
  .finding header { display:flex; align-items:baseline; gap:0.75rem; flex-wrap:wrap; }
  .rank { font-family:ui-monospace,monospace; color:var(--muted); }
  .detector { font-family:ui-monospace,monospace; font-weight:600; }
  .severity { font-size:0.8rem; text-transform:uppercase; letter-spacing:0.08em; }
  .cost { margin-left:auto; font-family:ui-monospace,monospace; font-size:0.85rem; color:var(--muted); }
  .finding p { margin:0.5rem 0; }
  details summary { cursor:pointer; color:var(--muted); font-size:0.85rem; }
  .evidence { display:block; margin-top:0.5rem; font-size:0.78rem; color:var(--muted); word-break:break-all; }
  .clean { color:var(--muted); }
  code { font-family: ui-monospace, "SF Mono", Menlo, monospace; }
</style></head><body><main>
  <h1>spanwatch report</h1>
  <p class="meta">${traces} trace${traces === 1 ? "" : "s"} · ${turns.length} turn${turns.length === 1 ? "" : "s"} · ${tokens.toLocaleString("en-US")} tokens analysed · findings ranked by tokens burned</p>
  ${cards}
  ${costChart(turns)}
</main></body></html>`;
}
