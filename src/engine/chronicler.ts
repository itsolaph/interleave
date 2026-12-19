import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InterleaveLedger, RaceRow } from "./ledger.js";
import type { ObituaryEntry } from "./omega-crew.js";
import type { SonarGateResult } from "./sonar-radar.js";
import { renderMorningReportHtml } from "./chronicler-html.js";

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

  writeFileSync(join(reportsDir, "morning-report.html"), renderMorningReportHtml(data), "utf8");

  return data;
}
