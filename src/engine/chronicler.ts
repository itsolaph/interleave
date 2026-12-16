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
  readonly races: RaceRow[];
  readonly obituaries: ObituaryEntry[];
  readonly sonarGate: SonarGateResult;
}

function readObituaries(obituariesPath: string): ObituaryEntry[] {
  if (!existsSync(obituariesPath)) return [];
  return readFileSync(obituariesPath, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as ObituaryEntry);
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
  const reapedStaleLeases = Number(ledger.getMeta("reaped_stale_leases") ?? "0");
  const duplicatedWork = Number(ledger.getMeta("duplicated_work") ?? "0");

  const data: MorningReportData = {
    generatedAt: new Date().toISOString(),
    shiftScale,
    totalChunksCompleted: chunks.length,
    totalSchedulesTested,
    reapedStaleLeases,
    duplicatedWork,
    races,
    obituaries,
    sonarGate,
  };

  const reportsDir = join(repoRoot, "reports");
  mkdirSync(reportsDir, { recursive: true });

  const verified = races.filter((r) => r.status === "VERIFIED");
  const refused = races.filter((r) => r.policy_ambiguous === 1 || r.status === "REFUSED_TO_GUESS");
  const discovered = races.filter((r) => r.status === "DISCOVERED" && r.policy_ambiguous === 0);

  const md = [
    "# Interleave — 07:00 Shift Handover & Overnight Obituaries",
    "",
    `- **Generated:** ${data.generatedAt}`,
    `- **Shift Scale:** \`${data.shiftScale}\``,
    `- **Schedules Explored:** **${data.totalSchedulesTested.toLocaleString()}** across ${data.totalChunksCompleted} committed SQLite seed chunks`,
    `- **Crash Recovery:** \`duplicated_work: ${data.duplicatedWork}\` · stale leases reaped: \`${data.reapedStaleLeases}\``,
    `- **SonarQube Quality Gate (${sonarGate.commitSha.slice(0, 8)}):** \`${sonarGate.status}\` — ${sonarGate.detail}`,
    "",
    "## 1. Verified Concurrency Fixes (Recipe 59 Proof Receipts)",
    verified.length === 0
      ? "_No commits promoted yet (either awaiting live SonarQube Quality Gate or Tirion patch cycle)._"
      : verified
          .map(
            (r) =>
              `- **${r.signature}** (\`${r.handler}\`, seed \`${r.seed}\`): ${r.detail}\n  - Repro: \`${r.repro_path}\` · Receipt: \`${r.receipt_id}\``
          )
          .join("\n"),
    "",
    "## 2. Deterministic Race Conditions Captured (Reproducible Replay Tests)",
    discovered.length === 0
      ? "_All non-ambiguous races resolved._"
      : discovered
          .map(
            (r) =>
              `### \`${r.signature}\` (${r.handler})\n- **Invariant violated:** \`${r.invariant}\`\n- **Detail:** ${r.detail}\n- **Deterministic repro:** \`${r.repro_path}\`\n\`\`\`text\n${r.timeline}\n\`\`\``
          )
          .join("\n\n"),
    "",
    "## 3. Refused to Guess (Policy Ambiguities Escalated to Human)",
    refused.length === 0
      ? "_None._"
      : refused
          .map(
            (r) =>
              `- **${r.signature}** (\`${r.handler}\`): ${r.detail}\n  - **Decision needed (1 line):** Declare whether \`cancelOrder\` or \`captureOrder\` wins when both race on an \`AUTHORIZED\` order.\n  - **Failing repro preserved:** \`${r.repro_path}\``
          )
          .join("\n"),
    "",
    "## 4. Overnight Obituaries (Rejected Patches & Quarantined Attempts)",
    obituaries.length === 0
      ? "_No rejected patch attempts recorded yet._"
      : obituaries
          .map((o) => `- \`[${o.kind}]\` **${o.signature}** (${o.timestamp}): ${o.reason}`)
          .join("\n"),
    "",
    "## 5. Do Not Trust This (Known Uninstrumented Blind Spots)",
    "- External network I/O, OS filesystem race windows outside `AsyncLedgerStore.seam()`, and third-party webhook clock skew are NOT modeled in this harness.",
    "- Any run executed without `SONAR_TOKEN` stays at `AWAITING_LIVE_GATE` and is never promoted to a green Quality Gate.",
    "",
  ].join("\n");

  writeFileSync(join(reportsDir, "MORNING.md"), md, "utf8");

  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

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
  main { max-width:960px; margin:0 auto; }
  header { border-bottom:1px solid var(--rule); padding-bottom:20px; margin-bottom:28px; }
  h1 { font:600 28px/1.2 Georgia,serif; margin:0 0 8px; letter-spacing:-0.01em; }
  .meta { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:12px; margin-top:16px; }
  .stat { background:var(--panel); border:1px solid var(--rule); padding:12px 14px; }
  .stat .k { font:600 11px/1 ui-monospace,monospace; text-transform:uppercase; letter-spacing:0.08em; color:var(--muted); }
  .stat .v { font:700 20px/1.3 ui-monospace,monospace; margin-top:6px; }
  .ok { color:var(--teal); } .warn { color:var(--amber); } .bad { color:var(--red); }
  section { margin-bottom:28px; }
  h2 { font:600 13px/1 ui-monospace,monospace; text-transform:uppercase; letter-spacing:0.1em; color:var(--muted); border-bottom:1px solid var(--rule); padding-bottom:8px; }
  .card { background:var(--panel); border-left:3px solid var(--amber); padding:14px 16px; margin:12px 0; }
  .card.refused { border-left-color:var(--red); }
  .card.verified { border-left-color:var(--teal); }
  pre { background:#090c10; border:1px solid var(--rule); padding:12px; overflow-x:auto; font:12px/1.5 ui-monospace,monospace; color:#c8d3e0; }
</style>
</head>
<body>
<main>
  <header>
    <h1>Interleave — 07:00 Shift Handover</h1>
    <div style="color:var(--muted)">Overnight deterministic async schedule-fuzzer &amp; concurrency-patch crew · ${esc(data.generatedAt)}</div>
    <div class="meta">
      <div class="stat"><div class="k">Schedules Explored</div><div class="v ok">${data.totalSchedulesTested.toLocaleString()}</div></div>
      <div class="stat"><div class="k">Races Captured</div><div class="v warn">${races.length}</div></div>
      <div class="stat"><div class="k">Duplicated Work</div><div class="v ok">${data.duplicatedWork}</div></div>
      <div class="stat"><div class="k">SonarQube Gate</div><div class="v ${sonarGate.status === "PASS" ? "ok" : "warn"}">${esc(sonarGate.status)}</div></div>
    </div>
  </header>
  <section>
    <h2>Captured Deterministic Races</h2>
    ${discovered.map((r) => `<div class="card"><strong>${esc(r.signature)}</strong> (${esc(r.handler)})<div>${esc(r.detail)}</div><pre>${esc(r.timeline)}</pre></div>`).join("") || "<p>None pending.</p>"}
  </section>
  <section>
    <h2>Refused to Guess (Human Policy Required)</h2>
    ${refused.map((r) => `<div class="card refused"><strong>${esc(r.signature)}</strong><div>${esc(r.detail)}</div><div style="margin-top:6px;color:var(--amber)">Decision needed: declare cancel-wins vs capture-wins policy.</div></div>`).join("") || "<p>None.</p>"}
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
