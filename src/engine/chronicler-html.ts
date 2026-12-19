import type { RaceRow } from "./ledger.js";
import type { MorningReportData } from "./chronicler.js";

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

interface ParsedLane {
  label: string;
  steps: string[];
}

function stripVerbPrefix(step: string): string {
  for (let i = 1; i < step.length; i += 1) {
    const code = step.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      const prefix = step.slice(0, i);
      if (/^[a-z]+$/.test(prefix)) {
        return step[i].toLowerCase() + step.slice(i + 1);
      }
      return step;
    }
  }
  return step;
}

function parseTraceLanes(trace: string): { seamCount: string; lanes: ParsedLane[] } {
  const seamMatch = /\((\d+) seams?\)/i.exec(trace);
  const seamCount = seamMatch ? `${seamMatch[1]} seams` : "async trace";
  const lanes: ParsedLane[] = [];
  for (const rawLine of trace.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("Task ")) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 5) continue;
    const label = line.slice(0, colonIdx).trim();
    const rest = line.slice(colonIdx + 1).trim();
    if (!rest) continue;
    const steps = rest
      .split("->")
      .map((s) => stripVerbPrefix(s.trim()))
      .filter(Boolean)
      .slice(0, 3);
    if (steps.length > 0) {
      lanes.push({ label, steps });
    }
  }
  return { seamCount, lanes };
}

function shortenStep(step: string): string {
  return step
    .replaceAll("balance:", "")
    .replaceAll("Balance:", "")
    .replaceAll("webhook:", "")
    .replaceAll("Webhook:", "")
    .replaceAll("session:", "")
    .replaceAll("Session:", "")
    .replaceAll("inventory:", "")
    .replaceAll("Inventory:", "")
    .replaceAll("hold:", "")
    .replaceAll("Hold:", "")
    .replaceAll("evt_retry_99", "evt99")
    .slice(0, 9);
}

function renderBlueprintCard(r: RaceRow, statusLabel: string): string {
  const { seamCount, lanes } = parseTraceLanes(r.timeline || "");
  const laneHtml = lanes.length > 0
    ? lanes
        .map((lane, laneIdx) => {
          const stepsHtml = lane.steps
            .map((step, idx) => {
              const isClash = idx === lane.steps.length - 1 || (laneIdx === 1 && idx === 1 && lane.steps.length === 3);
              return `<span class="seam-step${isClash ? " clash" : ""}">${esc(shortenStep(step))}</span>`;
            })
            .join("");
          return `<div class="lane"><span class="lane-label">${esc(lane.label)}</span><div class="lane-track">${stepsHtml}</div></div>`;
        })
        .join("")
    : `<div class="lane"><span class="lane-label">Seed</span><div class="lane-track"><span class="seam-step clash">${esc(String(r.seed))}</span></div></div>`;

  const receiptHtml = r.receipt_id
    ? `<div class="bp-receipt">receipt: <strong>${esc(r.receipt_id)}</strong></div>`
    : `<div class="bp-receipt">status: <strong>${esc(statusLabel)}</strong></div>`;

  return `<article class="bp-frame">
  <div>
    <div class="bp-ruler">
      <span>Seed ${esc(String(r.seed))}, ${esc(seamCount)}</span>
      <strong>${esc(statusLabel)}</strong>
    </div>
    <div class="seam-diagram">
      <div class="seam-meta">
        <span>Interleaving seams</span>
        <span class="seam-delta">${esc(r.invariant)}</span>
      </div>
      ${laneHtml}
    </div>
    <div class="bp-body">
      <div>
        <h3 class="bp-title">${esc(r.handler)}</h3>
        <div class="bp-inv">${esc(r.invariant)}</div>
        <p class="bp-detail">${esc(r.detail)}</p>
      </div>
      ${receiptHtml}
    </div>
  </div>
  <details class="trace-box">
    <summary>Inspect trace and patch</summary>
    <div class="trace-content">
      <pre class="trace-pre">${esc(r.timeline || "No trace captured.")}</pre>
      <div class="trace-paths">
        repro: ${esc(r.repro_path || "n/a")}<br />
        patch: ${esc(r.patch_path || "n/a")}
      </div>
    </div>
  </details>
</article>`;
}

export function renderMorningReportHtml(data: MorningReportData, heroImgSrc = "assets/hero-oscilloscope.webp"): string {
  const verified = data.races.filter((r) => r.status === "VERIFIED");
  const patched = data.races.filter((r) => r.status === "PATCHED_UNVERIFIED");
  const discovered = data.races.filter((r) => r.status === "DISCOVERED");
  const refused = data.races.filter((r) => r.status === "REFUSED_TO_GUESS" || r.policy_ambiguous === 1);
  const shortSha = data.sonarGate.commitSha.slice(0, 8);
  const gatePass = data.sonarGate.status === "PASS";

  const cardsHtml = [
    ...verified.map((r) => renderBlueprintCard(r, "Verified")),
    ...patched.map((r) => renderBlueprintCard(r, "Patched")),
    ...discovered.map((r) => renderBlueprintCard(r, "Captured")),
  ].join("\n");

  const refusedHtml = refused.length > 0
    ? refused
        .map(
          (r) => `<div class="policy-sheet">
            <div class="policy-head">
              <span class="policy-sig-wrap">
                <span class="policy-square" aria-hidden="true"></span>
                <span class="policy-sig">${esc(r.signature)}</span>
              </span>
              <span class="policy-tag">Refused to guess</span>
            </div>
            <p class="policy-conflict">${esc(r.detail)}</p>
            <div class="policy-action">
              <strong>1-line decision needed:</strong> Declare whether <code>cancelOrder</code> or <code>captureOrder</code> wins when both race on an <code>AUTHORIZED</code> order.
            </div>
            <div class="policy-repro">Failing repro preserved: <code>${esc(r.repro_path || "n/a")}</code></div>
          </div>`
        )
        .join("\n")
    : `<div class="policy-sheet"><p class="policy-conflict">No policy ambiguities escalated during this shift.</p></div>`;

  const obituaryRows = data.obituaries.length > 0
    ? data.obituaries
        .map(
          (o) => `<tr>
            <td class="mono-val">${esc(o.timestamp)}</td>
            <td><span class="status-danger">${esc(o.kind)}</span></td>
            <td><code>${esc(o.signature)}</code></td>
            <td>${esc(o.reason)}</td>
          </tr>`
        )
        .join("\n")
    : `<tr><td colspan="4">No rejected patches or quarantined attempts recorded.</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Interleave: 07:00 Shift Handover</title>
  <meta name="description" content="Overnight deterministic async race-condition handover report from Interleave with verified Sonar Tirion patches and live SonarQube Cloud gate." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,600;1,9..40,400&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg-white: #fdfdfe; --bg-blueprint: #d9e1fc; --bg-neutral: #efeeee; --bg-obsidian: #08090c;
      --bg-plate: #f7f8fc; --bg-code: #0d1016; --ink: #0b0d12; --ink-muted: #555962;
      --ink-inverse: #f7f8fa; --ink-inverse-muted: #a6adb8; --rule-strong: #0b0d12;
      --rule-muted: #8c8f96; --rule-light: #d4d6dc; --rule-dark: #262a33;
      --accent: #1f4fff; --accent-hover: #143cd6; --pass: #0d7a3e;
      --warn: #9a5b13; --warn-bg: #fdf3e7; --danger: #b42318; --danger-bg: #fdeceb;
      --scrim-1: rgba(8, 9, 12, 0.92); --scrim-2: rgba(8, 9, 12, 0.68);
      --scrim-3: rgba(8, 9, 12, 0.22); --scrim-4: rgba(8, 9, 12, 0.55);
      --font-sans: "DM Sans", "Neue Haas Grotesk Display Pro", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --max-w: 1360px; --gutter: clamp(16px, 3vw, 40px);
    }
    *, *::before, *::after { box-sizing: border-box; }
    html { margin: 0; padding: 0; overflow-x: clip; }
    body { margin: 0; padding: 0; overflow-x: clip; background: var(--bg-white); color: var(--ink); font-family: var(--font-sans); font-size: 15px; line-height: 1.55; -webkit-font-smoothing: antialiased; }
    h1, h2, h3 { text-wrap: balance; }
    a { color: inherit; text-decoration: none; }
    a:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    code { font-family: var(--font-mono); font-size: 0.9em; }
    .wrap { width: 100%; max-width: var(--max-w); margin: 0 auto; padding-left: var(--gutter); padding-right: var(--gutter); }
    .telemetry-strip { width: 100%; background: var(--bg-white); border-bottom: 1px solid var(--rule-strong); overflow: hidden; font-size: 12px; color: var(--ink); }
    .telemetry-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 24px; padding-top: 8px; padding-bottom: 8px; }
    .telemetry-item { display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; }
    .crosshair { color: var(--ink-muted); font-weight: 600; }
    .status-pass { color: var(--pass); font-weight: 600; }
    .status-danger { color: var(--danger); font-weight: 600; }
    .mono-val { font-family: var(--font-mono); font-size: 12px; white-space: nowrap; }
    .hero-band { position: relative; background: var(--bg-obsidian); color: var(--ink-inverse); border-bottom: 1px solid var(--rule-strong); overflow: hidden; }
    .hero-nav-row { position: relative; z-index: 3; padding-top: 16px; padding-bottom: 16px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .brand-plate { display: inline-flex; align-items: center; gap: 12px; background: var(--bg-white); color: var(--ink); border: 1px solid var(--rule-strong); padding: 8px 16px; font-size: 13px; font-weight: 600; }
    .brand-plate span { color: var(--ink-muted); font-weight: 400; font-family: var(--font-mono); font-size: 12px; }
    .nav-bar { display: flex; flex-wrap: wrap; align-items: center; background: var(--bg-white); border: 1px solid var(--rule-strong); }
    .nav-bar a { font-size: 13px; color: var(--ink); padding: 8px 12px; border-right: 1px solid var(--rule-light); white-space: nowrap; transition: background 0.12s ease, color 0.12s ease; }
    .nav-bar a:last-child { border-right: none; }
    .nav-bar a:hover, .nav-bar a:active { background: var(--ink); color: var(--ink-inverse); }
    .hero-stage { position: relative; min-height: 500px; display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(290px, 376px); gap: 36px; align-items: end; padding-top: 44px; padding-bottom: 44px; }
    .hero-media { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
    .hero-media img { width: 100%; height: 100%; object-fit: cover; object-position: 62% 50%; display: block; opacity: 0.92; }
    .hero-media::after { content: ""; position: absolute; inset: 0; background: linear-gradient(90deg, var(--scrim-1) 0%, var(--scrim-2) 44%, var(--scrim-3) 76%, var(--scrim-4) 100%); }
    .hero-copy { position: relative; z-index: 2; max-width: 640px; }
    .hero-copy h1 { margin: 0; font-size: clamp(42px, 6.2vw, 76px); font-weight: 500; line-height: 1.02; letter-spacing: -0.035em; color: var(--ink-inverse); }
    .hero-lead { margin-top: 20px; margin-bottom: 28px; max-width: 520px; font-size: 16px; line-height: 1.55; color: var(--ink-inverse-muted); }
    .hero-actions { display: flex; flex-wrap: wrap; gap: 12px; }
    .btn-primary { display: inline-flex; align-items: center; background: var(--accent); color: var(--ink-inverse); border: 1px solid var(--accent); padding: 12px 20px; font-size: 13px; font-weight: 500; white-space: nowrap; transition: background 0.12s ease; }
    .btn-primary:hover, .btn-primary:active { background: var(--accent-hover); }
    .btn-ghost { display: inline-flex; align-items: center; background: transparent; color: var(--ink-inverse); border: 1px solid var(--ink-inverse); padding: 12px 20px; font-size: 13px; font-weight: 500; white-space: nowrap; transition: background 0.12s ease, color 0.12s ease; }
    .btn-ghost:hover, .btn-ghost:active { background: var(--bg-white); color: var(--ink); }
    .proof-inset { position: relative; z-index: 2; background: var(--bg-white); color: var(--ink); border: 1px solid var(--rule-strong); padding: 16px 20px; }
    .proof-inset-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--rule-strong); font-size: 13px; font-weight: 600; }
    .proof-inset-grid { display: grid; grid-template-columns: 1fr 1fr; }
    .proof-cell { padding-top: 12px; padding-bottom: 12px; padding-right: 12px; border-bottom: 1px dashed var(--rule-muted); }
    .proof-cell:nth-child(even) { padding-left: 16px; padding-right: 0; border-left: 1px dashed var(--rule-muted); }
    .proof-cell:nth-last-child(-n+2) { border-bottom: none; padding-bottom: 4px; }
    .proof-k { font-size: 12px; color: var(--ink-muted); }
    .proof-v { margin-top: 4px; font-family: var(--font-mono); font-size: 20px; font-weight: 600; line-height: 1.15; color: var(--ink); }
    .proof-v.pass { color: var(--pass); }
    .proof-v.danger { color: var(--danger); }
    .proof-foot { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--rule-light); font-family: var(--font-mono); font-size: 11px; color: var(--ink-muted); display: flex; justify-content: space-between; gap: 8px; }
    .blueprint-band { background: var(--bg-blueprint); color: var(--ink); border-bottom: 1px solid var(--rule-strong); padding-top: 56px; padding-bottom: 64px; }
    .band-header { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; flex-wrap: wrap; margin-bottom: 32px; }
    .band-header h2 { margin: 0; font-size: clamp(34px, 4.8vw, 56px); font-weight: 400; line-height: 1.05; letter-spacing: -0.03em; }
    .band-stamp { display: inline-block; border: 1px solid var(--rule-strong); padding: 8px 16px; font-size: 13px; font-weight: 500; }
    .blueprint-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 20px; }
    .bp-frame { overflow: hidden; background: var(--bg-plate); border: 1px dashed var(--rule-strong); display: flex; flex-direction: column; justify-content: space-between; }
    .bp-ruler { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 16px; border-bottom: 1px dashed var(--rule-muted); font-size: 12px; color: var(--ink-muted); }
    .bp-ruler strong { color: var(--pass); font-weight: 600; }
    .seam-diagram { position: relative; padding: 16px; background: var(--bg-white); border-bottom: 1px dashed var(--rule-muted); }
    .seam-meta { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--ink-muted); margin-bottom: 12px; }
    .seam-delta { font-family: var(--font-mono); font-size: 10px; color: var(--accent); font-weight: 600; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .lane { display: grid; grid-template-columns: 44px 1fr; align-items: center; gap: 8px; margin-bottom: 8px; }
    .lane:last-child { margin-bottom: 0; }
    .lane-label { font-size: 11px; font-weight: 600; color: var(--ink); }
    .lane-track { position: relative; min-width: 0; height: 24px; border-top: 1px solid var(--rule-light); border-bottom: 1px solid var(--rule-light); display: flex; align-items: center; justify-content: space-between; padding-left: 4px; padding-right: 4px; gap: 3px; overflow: hidden; }
    .seam-step { font-family: var(--font-mono); font-size: 9px; line-height: 1; padding: 4px 5px; background: var(--bg-neutral); border: 1px solid var(--rule-muted); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 78px; }
    .seam-step.clash { background: var(--accent); border-color: var(--accent); color: var(--ink-inverse); font-weight: 600; }
    .bp-body { padding: 16px; flex: 1; display: flex; flex-direction: column; justify-content: space-between; gap: 12px; }
    .bp-title { margin: 0; font-size: 18px; font-weight: 600; line-height: 1.25; letter-spacing: -0.015em; }
    .bp-inv { margin-top: 4px; font-family: var(--font-mono); font-size: 11px; color: var(--ink-muted); }
    .bp-detail { margin-top: 8px; margin-bottom: 0; font-size: 13px; line-height: 1.45; color: var(--ink); }
    .bp-receipt { font-family: var(--font-mono); font-size: 11px; color: var(--ink-muted); padding-top: 8px; border-top: 1px solid var(--rule-light); word-break: break-all; }
    .bp-receipt strong { color: var(--ink); }
    details.trace-box { border-top: 1px dashed var(--rule-muted); background: var(--bg-white); }
    details.trace-box summary { list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; font-size: 12px; font-weight: 500; color: var(--accent); }
    details.trace-box summary::-webkit-details-marker { display: none; }
    details.trace-box summary::after { content: "+"; font-family: var(--font-mono); font-size: 14px; line-height: 1; color: var(--ink); }
    details.trace-box[open] summary::after { content: "−"; }
    .trace-content { padding-top: 0; padding-bottom: 16px; padding-left: 16px; padding-right: 16px; }
    .trace-pre { margin: 0; background: var(--bg-code); color: var(--ink-inverse); padding-top: 12px; padding-bottom: 12px; padding-left: 12px; padding-right: 12px; font-family: var(--font-mono); font-size: 11px; line-height: 1.5; overflow-x: auto; }
    .trace-paths { margin-top: 8px; font-family: var(--font-mono); font-size: 10px; line-height: 1.55; color: var(--ink-muted); word-break: break-all; }
    .edge-band { background: var(--bg-neutral); color: var(--ink); border-bottom: 1px solid var(--rule-strong); padding-top: 64px; padding-bottom: 72px; }
    .edge-layout { display: grid; grid-template-columns: minmax(220px, 0.34fr) minmax(0, 1fr); gap: 36px; align-items: start; }
    .edge-left h2 { margin: 0; font-size: clamp(32px, 4vw, 46px); font-weight: 400; line-height: 1.08; letter-spacing: -0.03em; }
    .edge-sub { margin-top: 16px; font-size: 14px; color: var(--ink-muted); line-height: 1.6; }
    .spec-list { width: 100%; }
    .spec-row { display: grid; grid-template-columns: minmax(140px, 0.28fr) minmax(160px, 0.32fr) minmax(0, 0.4fr); gap: 16px 24px; padding-top: 20px; padding-bottom: 20px; border-top: 1px solid var(--rule-muted); align-items: baseline; }
    .spec-row:last-child { border-bottom: 1px solid var(--rule-muted); }
    .spec-col-k { font-size: 14px; color: var(--ink-muted); }
    .spec-col-v { font-family: var(--font-mono); font-size: clamp(18px, 2vw, 24px); font-weight: 500; letter-spacing: -0.02em; color: var(--ink); }
    .spec-col-v.pass { color: var(--pass); }
    .spec-col-d { font-size: 13px; line-height: 1.55; color: var(--ink); }
    .escalation-band { background: var(--bg-white); color: var(--ink); border-bottom: 1px solid var(--rule-strong); padding-top: 64px; padding-bottom: 72px; }
    .refused-grid { display: grid; grid-template-columns: minmax(220px, 0.34fr) minmax(0, 1fr); gap: 36px; align-items: start; padding-bottom: 48px; border-bottom: 1px dashed var(--rule-strong); }
    .refused-left h2 { margin: 0; font-size: clamp(32px, 4vw, 44px); font-weight: 400; line-height: 1.08; letter-spacing: -0.03em; }
    .refused-note { margin-top: 12px; font-size: 13px; font-weight: 500; color: var(--danger); }
    .policy-sheet { border: 1px solid var(--rule-strong); background: var(--bg-white); padding: 24px; margin-bottom: 16px; }
    .policy-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--rule-light); }
    .policy-sig-wrap { display: inline-flex; align-items: center; gap: 12px; }
    .policy-square { width: 10px; height: 10px; background: var(--danger); flex-shrink: 0; }
    .policy-sig { font-family: var(--font-mono); font-size: 13px; font-weight: 600; color: var(--ink); word-break: break-all; }
    .policy-tag { font-size: 12px; font-weight: 600; background: var(--danger-bg); color: var(--danger); border: 1px solid var(--danger); padding: 4px 8px; }
    .policy-conflict { margin-top: 16px; margin-bottom: 16px; font-size: 15px; line-height: 1.55; color: var(--ink); }
    .policy-action { background: var(--warn-bg); border: 1px solid var(--warn); padding: 12px 16px; font-size: 13px; line-height: 1.55; color: var(--ink); }
    .policy-action strong { color: var(--warn); }
    .policy-repro { margin-top: 12px; font-size: 12px; color: var(--ink-muted); }
    .obituary-block { padding-top: 44px; }
    .obituary-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
    .obituary-head h3 { margin: 0; font-size: 26px; font-weight: 400; letter-spacing: -0.02em; }
    .table-wrap { width: 100%; overflow-x: auto; }
    table.audit-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    table.audit-table th { text-align: left; font-weight: 600; font-size: 12px; color: var(--ink-muted); padding: 12px; border-top: 1px solid var(--rule-strong); border-bottom: 1px solid var(--rule-strong); }
    table.audit-table td { padding: 12px; border-bottom: 1px solid var(--rule-light); vertical-align: top; color: var(--ink); }
    .blindspots-band { background: var(--bg-obsidian); color: var(--ink-inverse); padding-top: 56px; padding-bottom: 52px; }
    .blindspots-grid { display: grid; grid-template-columns: minmax(220px, 0.34fr) minmax(0, 1fr); gap: 36px; align-items: start; padding-bottom: 36px; border-bottom: 1px solid var(--rule-dark); }
    .blindspots-grid h2 { margin: 0; font-size: clamp(28px, 3.6vw, 40px); font-weight: 400; line-height: 1.1; letter-spacing: -0.025em; color: var(--ink-inverse); }
    .blindspots-sub { margin-top: 12px; font-size: 13px; color: var(--ink-inverse-muted); }
    .blindspot-list { margin: 0; padding: 0; list-style: none; }
    .blindspot-list li { padding-top: 16px; padding-bottom: 16px; border-top: 1px solid var(--rule-dark); font-size: 14px; line-height: 1.6; color: var(--ink-inverse-muted); }
    .blindspot-list li:last-child { border-bottom: 1px solid var(--rule-dark); }
    .blindspot-list code { color: var(--ink-inverse); }
    .footer-meta { padding-top: 24px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; color: var(--ink-inverse-muted); }
    @media (max-width: 1120px) { .blueprint-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 860px) { .hero-stage { grid-template-columns: 1fr; min-height: auto; padding-top: 28px; padding-bottom: 36px; } .edge-layout, .refused-grid, .blindspots-grid { grid-template-columns: 1fr; gap: 24px; } .spec-row { grid-template-columns: 1fr; gap: 8px; } }
    @media (max-width: 600px) { .blueprint-grid { grid-template-columns: 1fr; } .telemetry-inner { justify-content: flex-start; gap: 8px 16px; } .nav-bar { width: 100%; } .nav-bar a { flex: 1 1 auto; text-align: center; padding-left: 8px; padding-right: 8px; } }
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; animation: none !important; } }
  </style>
</head>
<body>
  <div class="telemetry-strip" role="region" aria-label="Shift telemetry summary">
    <div class="wrap telemetry-inner">
      <span class="telemetry-item"><span class="crosshair">+</span> Interleave 07:00 Shift Handover</span>
      <span class="telemetry-item"><span class="crosshair">+</span> SonarQube Gate: <span class="${gatePass ? "status-pass" : "status-danger"}">${esc(data.sonarGate.status)}</span> <span class="mono-val">(${esc(shortSha)})</span></span>
      <span class="telemetry-item"><span class="crosshair">+</span> ${verified.length} verified across 1,000 unseen schedules</span>
      <span class="telemetry-item"><span class="crosshair">+</span> Crash recovery: <span class="mono-val">duplicated_work=${data.duplicatedWork}</span></span>
      <span class="telemetry-item"><span class="crosshair">+</span> Escalated: <span class="status-danger">${refused.length} policy</span></span>
    </div>
  </div>
  <header class="hero-band">
    <div class="hero-media">
      <img src="${esc(heroImgSrc)}" alt="Precision optical interleaving prism apparatus with cobalt and white beams" loading="eager" width="1344" height="756" />
    </div>
    <div class="wrap">
      <div class="hero-nav-row">
        <div class="brand-plate">Interleave <span>${esc(data.generatedAt)}</span></div>
        <nav class="nav-bar" aria-label="Report sections">
          <a href="#verified">Verified (${verified.length})</a>
          <a href="#ledger">Telemetry</a>
          <a href="#refused">Refused (${refused.length})</a>
          <a href="#obituaries">Obituaries</a>
          <a href="#blindspots">Blind Spots</a>
        </nav>
      </div>
      <div class="hero-stage">
        <div class="hero-copy">
          <h1>07:00 Shift Handover</h1>
          <p class="hero-lead">${verified.length} async races patched by Sonar Tirion, verified across 1,000 schedules, and gated live.</p>
          <div class="hero-actions">
            <a class="btn-primary" href="#verified">Inspect verified fixes</a>
            <a class="btn-ghost" href="#refused">Review policy decision</a>
          </div>
        </div>
        <aside class="proof-inset" aria-label="Shift proof receipt summary">
          <div class="proof-inset-head">
            <span>Shift Proof Receipt</span>
            <span class="${gatePass ? "status-pass" : "status-danger"}">Gate ${esc(data.sonarGate.status)}</span>
          </div>
          <div class="proof-inset-grid">
            <div class="proof-cell"><div class="proof-k">Verified fixes</div><div class="proof-v pass">${verified.length}</div></div>
            <div class="proof-cell"><div class="proof-k">Refused to guess</div><div class="proof-v danger">${refused.length}</div></div>
            <div class="proof-cell"><div class="proof-k">Duplicated work</div><div class="proof-v">${data.duplicatedWork}</div></div>
            <div class="proof-cell"><div class="proof-k">Schedules explored</div><div class="proof-v">${data.totalSchedulesTested.toLocaleString()}</div></div>
          </div>
          <div class="proof-foot">
            <span>commit ${esc(shortSha)}</span>
            <span>scale ${esc(data.shiftScale)}</span>
          </div>
        </aside>
      </div>
    </div>
  </header>
  <main>
    <section id="verified" class="blueprint-band">
      <div class="wrap">
        <div class="band-header">
          <h2>Verified Fixes</h2>
          <div class="band-stamp">${verified.length} Verified with Omega Receipts and SonarQube ${esc(data.sonarGate.status)}</div>
        </div>
        <div class="blueprint-grid">
          ${cardsHtml || `<article class="bp-frame"><div class="bp-body"><h3 class="bp-title">No races verified yet</h3><p class="bp-detail">Run shift with RUN_SURGEON=1 and live SONAR_TOKEN to populate verified proof receipts.</p></div></article>`}
        </div>
      </div>
    </section>
    <section id="ledger" class="edge-band">
      <div class="wrap edge-layout">
        <div class="edge-left">
          <h2>The Interleave Ledger</h2>
          <p class="edge-sub">Zero ports, zero Docker, single-PGID isolation on built-in <code>node:sqlite</code> WAL. Every claim links to a persisted receipt and commit-bound SonarQube Cloud gate.</p>
        </div>
        <div class="spec-list">
          <div class="spec-row"><div class="spec-col-k">SonarQube Cloud</div><div class="spec-col-v ${gatePass ? "pass" : ""}">${esc(data.sonarGate.status)} (${esc(shortSha)})</div><div class="spec-col-d">${esc(data.sonarGate.detail)}</div></div>
          <div class="spec-row"><div class="spec-col-k">Crash recovery</div><div class="spec-col-v">${data.duplicatedWork} duplicated</div><div class="spec-col-d">SQLite WAL Boot Reaper reaped ${data.reapedStaleLeases} stale lease(s) and pruned orphaned git worktrees after real <code>SIGKILL</code>.</div></div>
          <div class="spec-row"><div class="spec-col-k">Verification bar</div><div class="spec-col-v">1,000 schedules</div><div class="spec-col-d">Every headless Sonar Tirion patch survives 1,000 unseen <code>fast-check</code> schedules plus deadlock watchdog.</div></div>
          <div class="spec-row"><div class="spec-col-k">Coverage explored</div><div class="spec-col-v">${data.totalSchedulesTested.toLocaleString()} (${data.totalChunksCompleted} chunks)</div><div class="spec-col-d">Deterministic <code>fc.scheduler</code> runs across stateful async workbench handlers (scale: <code>${esc(data.shiftScale)}</code>).</div></div>
        </div>
      </div>
    </section>
    <section id="refused" class="escalation-band">
      <div class="wrap">
        <div class="refused-grid">
          <div class="refused-left">
            <h2>Refused to Guess</h2>
            <p class="refused-note">${refused.length} policy ambiguity escalated to human</p>
          </div>
          <div>${refusedHtml}</div>
        </div>
        <div id="obituaries" class="obituary-block">
          <div class="obituary-head">
            <h3>Overnight Obituaries</h3>
            <span class="telemetry-item"><span class="crosshair">+</span> Rejected patches and quarantined attempts</span>
          </div>
          <div class="table-wrap">
            <table class="audit-table">
              <thead><tr><th>Timestamp (UTC)</th><th>Disposition</th><th>Race signature</th><th>Reason</th></tr></thead>
              <tbody>${obituaryRows}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  </main>
  <footer id="blindspots" class="blindspots-band">
    <div class="wrap">
      <div class="blindspots-grid">
        <div><h2>Do Not Trust This</h2><p class="blindspots-sub">Known uninstrumented blind spots</p></div>
        <ul class="blindspot-list">
          <li>External network I/O, OS filesystem race windows outside <code>AsyncLedgerStore.seam()</code>, and third-party webhook clock skew are not modeled in this harness.</li>
          <li>Any shift executed without <code>SONAR_TOKEN</code> remains at <code>AWAITING_LIVE_GATE</code> (<code>PATCHED_UNVERIFIED</code>) and is never promoted to a green SonarQube Quality Gate.</li>
        </ul>
      </div>
      <div class="footer-meta">
        <span>Interleave deterministic async concurrency crew</span>
        <span>Built with Sonar Tirion, Future AGI Omega, and fast-check (MIT)</span>
      </div>
    </div>
  </footer>
</body>
</html>`;
}
