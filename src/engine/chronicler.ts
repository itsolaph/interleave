import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InterleaveLedger, RaceRow } from "./ledger.js";
import type { ObituaryEntry } from "./omega-crew.js";
import type { SonarGateResult } from "./sonar-radar.js";

export interface MorningReportData {
  readonly generatedAt: string;
  readonly shiftScale: string;
  readonly totalChunksCompleted: number;
  readonly totalSchedulesTested: number;
  readonly reapedStaleLeases: number;
  readonly duplicatedWork: number;
  readonly verifiedCount: number;
  readonly patchedUnverifiedCount: number;
  readonly discoveredCount: number;
  readonly refusedCount: number;
  readonly sonarGate: SonarGateResult;
  readonly races: readonly RaceRow[];
  readonly obituaries: readonly ObituaryEntry[];
}

function readObituaries(obituariesPath: string): ObituaryEntry[] {
  if (!existsSync(obituariesPath)) return [];
  const lines = readFileSync(obituariesPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: ObituaryEntry[] = [];
  for (const line of lines) {
    try {
      out.push(JSON.parse(line) as ObituaryEntry);
    } catch {
      // skip malformed line
    }
  }
  return out;
}

export function formatAnsiHandover(data: MorningReportData): string {
  const c = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    dim: "\x1b[2m",
    teal: "\x1b[36m",
    green: "\x1b[32m",
    amber: "\x1b[33m",
    red: "\x1b[31m",
  };
  const lines = [
    "",
    `${c.bold}${c.teal}================================================================${c.reset}`,
    `${c.bold}  INTERLEAVE — 07:00 SHIFT HANDOVER (${data.shiftScale})${c.reset}`,
    `${c.dim}  ${data.generatedAt}${c.reset}`,
    `${c.bold}${c.teal}================================================================${c.reset}`,
    `  Schedules explored : ${c.green}${data.totalSchedulesTested.toLocaleString()}${c.reset} (${data.totalChunksCompleted} chunks)`,
    `  Crash recovery     : reaped=${data.reapedStaleLeases}  duplicated_work=${c.green}${data.duplicatedWork}${c.reset}`,
    `  SonarQube gate     : ${data.sonarGate.status === "PASS" ? c.green : c.amber}${data.sonarGate.status}${c.reset} (${data.sonarGate.commitSha.slice(0, 8)})`,
    `  Races summary      : ${c.green}${data.verifiedCount} VERIFIED${c.reset} | ${c.amber}${data.patchedUnverifiedCount} PATCHED_AWAITING_SONAR${c.reset} | ${c.red}${data.refusedCount} REFUSED_TO_GUESS${c.reset} | ${data.discoveredCount} OPEN`,
    `${c.dim}----------------------------------------------------------------${c.reset}`,
  ];
  for (const r of data.races) {
    const color =
      r.status === "VERIFIED"
        ? c.green
        : r.status === "PATCHED_UNVERIFIED"
          ? c.amber
          : r.status === "REFUSED_TO_GUESS" || r.status === "OBITUARY"
            ? c.red
            : c.teal;
    const receipt = r.receipt_id ? ` [receipt:${r.receipt_id}]` : "";
    lines.push(`  ${color}[${r.status}]${c.reset} ${r.handler} (${r.signature})${c.dim}${receipt}${c.reset}`);
  }
  lines.push(`${c.bold}${c.teal}================================================================${c.reset}`);
  lines.push(`  Reports: reports/MORNING.md  |  reports/morning-report.html`);
  lines.push("");
  return lines.join("\n");
}

export function generateMorningReports(
  repoRoot: string,
  ledger: InterleaveLedger,
  obituariesPath: string,
  sonarGate: SonarGateResult,
  shiftScale: string
): MorningReportData {
  const chunks = ledger.listSeedChunks("COMPLETED");
  const totalSchedulesTested = chunks.reduce((acc, c) => acc + c.schedules_tested, 0);
  const races = ledger.listRaces();
  const obituaries = readObituaries(obituariesPath);

  const verified = races.filter((r) => r.status === "VERIFIED");
  const patchedUnverified = races.filter((r) => r.status === "PATCHED_UNVERIFIED");
  const discovered = races.filter((r) => r.status === "DISCOVERED");
  const refused = races.filter((r) => r.status === "REFUSED_TO_GUESS" || r.policy_ambiguous === 1);

  const data: MorningReportData = {
    generatedAt: new Date().toISOString(),
    shiftScale,
    totalChunksCompleted: chunks.length,
    totalSchedulesTested,
    reapedStaleLeases: Number(ledger.getMeta("reaped_stale_leases") ?? "0"),
    duplicatedWork: Number(ledger.getMeta("duplicated_work") ?? "0"),
    verifiedCount: verified.length,
    patchedUnverifiedCount: patchedUnverified.length,
    discoveredCount: discovered.length,
    refusedCount: refused.length,
    sonarGate,
    races,
    obituaries,
  };

  const reportsDir = join(repoRoot, "reports");
  mkdirSync(reportsDir, { recursive: true });

  const renderRaceMd = (r: RaceRow) =>
    [
      `### \`${r.signature}\` — \`${r.handler}\` (${r.status})`,
      `- **Broken invariant:** \`${r.invariant}\``,
      `- **Deterministic seed:** \`${r.seed}\``,
      `- **Repro test:** \`${r.repro_path ?? "n/a"}\``,
      ...(r.patch_path ? [`- **Patch diff:** \`${r.patch_path}\``] : []),
      ...(r.receipt_id ? [`- **Omega Proof Receipt:** \`${r.receipt_id}\` (\`.omega/proof-receipts.json\`)`] : []),
      `- **Detail:** ${r.detail}`,
      "```text",
      r.timeline,
      "```",
    ].join("\n");

  const md = [
    "# Interleave — 07:00 Shift Handover",
    "",
    `- **Generated:** ${data.generatedAt}`,
    `- **Shift scale:** \`${data.shiftScale}\``,
    `- **Completed seed chunks:** ${data.totalChunksCompleted}`,
    `- **Async interleaving schedules explored:** ${data.totalSchedulesTested.toLocaleString()}`,
    `- **Stale leases reaped after crash:** ${data.reapedStaleLeases}`,
    `- **Duplicated work across crashes:** ${data.duplicatedWork}`,
    `- **SonarQube Quality Gate (${sonarGate.commitSha.slice(0, 8)}):** \`${sonarGate.status}\` — ${sonarGate.detail}`,
    "",
    "## 1. Verified Fixes (1,000 Unseen Schedules + Omega Proof Receipt + SonarQube PASS)",
    verified.length === 0 ? "_None yet (requires live SonarQube Cloud Quality Gate PASS)._" : verified.map(renderRaceMd).join("\n\n"),
    "",
    "## 2. Patched Locally — Awaiting Live SonarQube Gate (1,000 Unseen Schedules + Omega Receipt)",
    patchedUnverified.length === 0
      ? "_None._"
      : patchedUnverified.map(renderRaceMd).join("\n\n"),
    "",
    "## 3. Captured Deterministic Races (Pending Patch)",
    discovered.length === 0 ? "_None pending._" : discovered.map(renderRaceMd).join("\n\n"),
    "",
    "## 4. Refused to Guess (Policy Ambiguities Escalated to Human)",
    refused.length === 0
      ? "_None._"
      : refused
          .map(
            (r) =>
              `- **${r.signature}** (\`${r.handler}\`): ${r.detail}\n  - **Decision needed (1 line):** Declare whether \`cancelOrder\` or \`captureOrder\` wins when both race on an \`AUTHORIZED\` order.\n  - **Failing repro preserved:** \`${r.repro_path}\``
          )
          .join("\n"),
    "",
    "## 5. Overnight Obituaries (Rejected Patches & Quarantined Attempts)",
    obituaries.length === 0
      ? "_No rejected patch attempts recorded._"
      : obituaries
          .map((o) => `- \`[${o.kind}]\` **${o.signature}** (${o.timestamp}): ${o.reason}`)
          .join("\n"),
    "",
    "## 6. Do Not Trust This (Known Uninstrumented Blind Spots)",
    "- External network I/O, OS filesystem race windows outside `AsyncLedgerStore.seam()`, and third-party webhook clock skew are NOT modeled in this harness.",
    "- Any run executed without `SONAR_TOKEN` stays at `AWAITING_LIVE_GATE` (`PATCHED_UNVERIFIED`) and is never promoted to a green SonarQube Quality Gate.",
    "",
  ].join("\n");

  writeFileSync(join(reportsDir, "MORNING.md"), md, "utf8");

  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const renderCard = (r: RaceRow, cls: string) =>
    `<div class="card ${cls}">
      <div class="card-head"><strong>${esc(r.signature)}</strong> <span class="badge">${esc(r.status)}</span></div>
      <div class="sub">${esc(r.handler)} · seed <code>${r.seed}</code>${r.receipt_id ? ` · receipt <code>${esc(r.receipt_id)}</code>` : ""}${r.patch_path ? ` · patch <code>${esc(r.patch_path)}</code>` : ""}</div>
      <div>${esc(r.detail)}</div>
      <pre>${esc(r.timeline)}</pre>
    </div>`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Interleave — 07:00 Shift Handover</title>
<style>
  :root { --bg:#0d1014; --panel:#141920; --rule:#27303c; --ink:#e8ecf2; --muted:#95a2b3; --amber:#e8a849; --teal:#3ec9a7; --red:#e05a47; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 ui-sans-serif,system-ui,-apple-system,sans-serif; padding:32px 20px; }
  main { max-width:980px; margin:0 auto; }
  header { border-bottom:1px solid var(--rule); padding-bottom:20px; margin-bottom:28px; }
  h1 { font:600 28px/1.2 Georgia,serif; margin:0 0 8px; letter-spacing:-0.01em; }
  .meta { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:12px; margin-top:16px; }
  .stat { background:var(--panel); border:1px solid var(--rule); padding:12px 14px; }
  .stat .k { font:600 11px/1 ui-monospace,monospace; text-transform:uppercase; letter-spacing:0.08em; color:var(--muted); }
  .stat .v { font:700 20px/1.3 ui-monospace,monospace; margin-top:6px; }
  .ok { color:var(--teal); } .warn { color:var(--amber); } .bad { color:var(--red); }
  section { margin-bottom:28px; }
  h2 { font:600 13px/1 ui-monospace,monospace; text-transform:uppercase; letter-spacing:0.1em; color:var(--muted); border-bottom:1px solid var(--rule); padding-bottom:8px; }
  .card { background:var(--panel); border-left:3px solid var(--amber); padding:14px 16px; margin:12px 0; }
  .card.refused { border-left-color:var(--red); }
  .card.verified { border-left-color:var(--teal); }
  .card-head { display:flex; align-items:center; justify-content:space-between; gap:12px; }
  .badge { font:600 11px/1 ui-monospace,monospace; padding:3px 7px; border:1px solid var(--rule); color:var(--muted); }
  .sub { font:12px/1.5 ui-monospace,monospace; color:var(--muted); margin:4px 0 8px; }
  code { font-family:ui-monospace,monospace; font-size:12px; color:#c8d3e0; }
  pre { background:#090c10; border:1px solid var(--rule); padding:12px; overflow-x:auto; font:12px/1.5 ui-monospace,monospace; color:#c8d3e0; margin:10px 0 0; }
</style>
</head>
<body>
<main>
  <header>
    <h1>Interleave — 07:00 Shift Handover</h1>
    <div style="color:var(--muted)">Overnight deterministic async schedule-fuzzer &amp; concurrency-patch crew · ${esc(data.generatedAt)}</div>
    <div class="meta">
      <div class="stat"><div class="k">Schedules Explored</div><div class="v ok">${data.totalSchedulesTested.toLocaleString()}</div></div>
      <div class="stat"><div class="k">Verified / Patched</div><div class="v ok">${verified.length} / ${patchedUnverified.length}</div></div>
      <div class="stat"><div class="k">Refused to Guess</div><div class="v bad">${refused.length}</div></div>
      <div class="stat"><div class="k">Duplicated Work</div><div class="v ok">${data.duplicatedWork}</div></div>
      <div class="stat"><div class="k">SonarQube Gate</div><div class="v ${sonarGate.status === "PASS" ? "ok" : "warn"}">${esc(sonarGate.status)}</div></div>
    </div>
  </header>
  ${verified.length > 0 ? `<section><h2>Verified Fixes (Proof Receipt + SonarQube PASS)</h2>${verified.map((r) => renderCard(r, "verified")).join("")}</section>` : ""}
  ${patchedUnverified.length > 0 ? `<section><h2>Patched Locally — Awaiting Live SonarQube Gate</h2>${patchedUnverified.map((r) => renderCard(r, "verified")).join("")}</section>` : ""}
  ${discovered.length > 0 ? `<section><h2>Captured Races (Pending Patch)</h2>${discovered.map((r) => renderCard(r, "")).join("")}</section>` : ""}
  <section>
    <h2>Refused to Guess (Human Policy Required)</h2>
    ${refused.map((r) => `<div class="card refused"><div class="card-head"><strong>${esc(r.signature)}</strong><span class="badge">REFUSED_TO_GUESS</span></div><div>${esc(r.detail)}</div><div style="margin-top:6px;color:var(--amber)">Decision needed: declare cancel-wins vs capture-wins policy.</div></div>`).join("") || "<p>None.</p>"}
  </section>
  <section>
    <h2>Overnight Obituaries</h2>
    ${obituaries.map((o) => `<div class="card refused"><strong>[${esc(o.kind)}] ${esc(o.signature)}</strong><div>${esc(o.reason)}</div></div>`).join("") || "<p>No rejected attempts.</p>"}
  </section>
</main>
</body>
</html>`;
  writeFileSync(join(reportsDir, "morning-report.html"), html, "utf8");

  return data;
}
