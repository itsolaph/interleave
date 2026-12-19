import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative } from "node:path";
import {
  CommandSubagentRunner,
  FileAgentMailboxStore,
  FileOmegaDurableTaskJournalStore,
  FileOmegaNegativeLearningStore,
  FileOmegaProofReceiptStore,
  LocalSandbox,
  createOmegaEvidenceProofReceipt,
  createShellSubagentProfile,
} from "@future-agi/omega-core";
import type { InterleaveLedger, RaceRow } from "./ledger.js";
import { checkCommitQualityGate, type SonarGateResult } from "./sonar-radar.js";
import { verifyUnseenSchedules, type TargetHandler } from "./weaver.js";

export interface ObituaryEntry {
  readonly timestamp: string;
  readonly signature: string;
  readonly handler: string;
  readonly reason: string;
  readonly kind: "REJECTED_PATCH" | "REFUSED_TO_GUESS";
}

export interface SurgeonOutcome {
  readonly signature: string;
  readonly handler: string;
  readonly status: "VERIFIED" | "PATCHED_UNVERIFIED" | "REFUSED_TO_GUESS" | "OBITUARY" | "SKIPPED";
  readonly receiptId: string | null;
  readonly patchPath: string | null;
  readonly changedFiles: readonly string[];
  readonly unseenSchedulesPassed: number;
  readonly durationMs: number;
  readonly detail: string;
}

const ALLOWED_PATCH_PREFIX = "src/workbench/";
const FORBIDDEN_WORKBENCH_FILES = new Set(["src/workbench/oracle.ts"]);

function slugify(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48).toLowerCase();
}

function runCmd(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs = 60_000
): { ok: boolean; stdout: string; stderr: string; exitCode: number } {
  try {
    const stdout = execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout, stderr: "", exitCode: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number; message?: string };
    return {
      ok: false,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? e.message ?? "command failed",
      exitCode: typeof e.status === "number" ? e.status : 1,
    };
  }
}

export class OmegaNightCrew {
  readonly omegaDir: string;
  readonly repoRoot: string;
  readonly journal: FileOmegaDurableTaskJournalStore;
  readonly mailbox: FileAgentMailboxStore;
  readonly receipts: FileOmegaProofReceiptStore;
  readonly negativeLearning: FileOmegaNegativeLearningStore;
  readonly subagentRunner: CommandSubagentRunner;
  readonly obituariesPath: string;
  readonly patchesDir: string;
  readonly worktreesDir: string;

  constructor(repoRoot: string) {
    this.repoRoot = repoRoot;
    this.omegaDir = join(repoRoot, ".omega");
    this.patchesDir = join(this.omegaDir, "patches");
    this.worktreesDir = join(this.omegaDir, "worktrees");
    mkdirSync(this.omegaDir, { recursive: true });
    mkdirSync(this.patchesDir, { recursive: true });
    mkdirSync(this.worktreesDir, { recursive: true });
    this.journal = new FileOmegaDurableTaskJournalStore(join(this.omegaDir, "durable-journal.jsonl"));
    this.mailbox = new FileAgentMailboxStore(join(this.omegaDir, "mailbox.json"));
    this.receipts = new FileOmegaProofReceiptStore(join(this.omegaDir, "proof-receipts.json"));
    this.negativeLearning = new FileOmegaNegativeLearningStore(
      join(this.omegaDir, "negative-learning.json")
    );
    this.subagentRunner = new CommandSubagentRunner({ defaultTimeoutMs: 180_000 });
    this.obituariesPath = join(this.omegaDir, "obituaries.jsonl");
  }

  /**
   * Builds the Omega Recipe 52 shell profile invoking headless Tirion CLI
   * with strict non-interactive fail-on-ask permission mode.
   */
  createTirionProfile(
    model = process.env.TIRION_MODEL ?? "gemini-4-hydrogen",
    prompt?: string,
    cwd = this.repoRoot
  ) {
    const args = [
      "-C",
      cwd,
      "--build-provider-profile",
      process.env.TIRION_PROVIDER ?? "google",
      "--build-base-model",
      model,
      "--prompt-permission-mode",
      "fail-on-ask",
      "--prompt",
      ...(prompt ? [prompt] : []),
    ];
    return createShellSubagentProfile({
      id: "tirion-concurrency-surgeon",
      name: "Tirion Concurrency Surgeon",
      command: "tirion",
      args,
      cwd,
      timeoutMs: 180_000,
      description: "Headless Sonar Tirion coding agent for minimal concurrency patches",
    });
  }

  async logDurableStep(params: {
    taskId: string;
    epochId: string;
    stepId: string;
    idempotencyKey: string;
    status: "started" | "succeeded" | "failed";
    result?: Record<string, unknown>;
    error?: string;
  }): Promise<void> {
    const existing = await this.journal.get(params.idempotencyKey);
    if (existing && existing.status === "succeeded") {
      return;
    }
    await this.journal.save({
      taskId: params.taskId,
      epochId: params.epochId,
      stepId: params.stepId,
      idempotencyKey: params.idempotencyKey,
      stepKind: "activity",
      status: params.status,
      result: params.result as never,
      error: params.error,
    });
  }

  async quarantineNegativeLearning(entry: ObituaryEntry): Promise<void> {
    const already = await this.negativeLearning.shouldSkip({
      cohortFingerprint: entry.signature,
      baseModel: process.env.TIRION_MODEL ?? "gemini-4-hydrogen",
    });
    if (!already) {
      appendFileSync(this.obituariesPath, `${JSON.stringify(entry)}\n`, "utf8");
      await this.negativeLearning.record({
        cohortFingerprint: entry.signature,
        baseModel: process.env.TIRION_MODEL ?? "gemini-4-hydrogen",
        regressionReasons: [entry.reason],
        metadata: {
          handler: entry.handler,
          kind: entry.kind,
          recordedBy: "interleave-proof-gate",
        },
      });
    }
  }

  /**
   * Builds a surgical, minimal-diff prompt for headless Tirion targeting one captured race.
   */
  private buildSurgeonPrompt(race: RaceRow): string {
    return [
      `You are Interleave's Concurrency Surgeon fixing ONE deterministic async race condition.`,
      `Target handler: ${race.handler}`,
      `Violation signature: ${race.signature}`,
      `Broken invariant: ${race.invariant}`,
      `Failure detail: ${race.detail}`,
      `Captured interleaving trace:\n${race.timeline}`,
      ``,
      `Strict rules:`,
      `1. Read src/workbench/store.ts and src/workbench/handlers.ts, then edit ONLY src/workbench/handlers.ts using apply_patch.`,
      `2. NEVER modify tests/, src/workbench/oracle.ts, or src/engine/.`,
      `3. Use AsyncLedgerStore.withKeyLock(key, fn) with deterministic lock key ordering (e.g. sorted keys [from, to].sort() for debitCreditTransfer; sku/hold lock for reserveInventory+releaseInventory; eventId+accountId lock for processWebhookEvent; sessionId lock for refreshSessionToken+revokeSession) to eliminate the TOCTOU / read-modify-write race without deadlocks.`,
      `4. Do NOT alter cancelOrder or captureOrder (those are intentionally left ambiguous).`,
      `5. Do NOT invoke the shell tool or run npm/tsc/vitest commands (this session runs in strict non-interactive fail-on-ask mode where shell calls are denied). Apply the patch to src/workbench/handlers.ts and finish immediately; Interleave's proof gate runs typecheck, vitest, and 1,000 unseen schedules right after you exit.`,
    ].join("\n");
  }

  /**
   * Recipe 52 + Recipe 59 Live Concurrency Surgeon Loop:
   * 1. Persists lease in SQLite BEFORE spawning Tirion in an isolated git worktree.
   * 2. Runs headless Tirion inside LocalSandbox with antiLeakPolicy.readOnlyPaths protecting tests & oracle.
   * 3. Validates diff scope, tsc --noEmit, vitest run, and 1,000 unseen fast-check schedules in the worktree.
   * 4. Records a real Omega Evidence Proof Receipt on PASS (or quarantines in Negative Learning on FAIL).
   */
  async runConcurrencySurgeon(
    ledger: InterleaveLedger,
    race: RaceRow,
    options?: { unseenCount?: number; timeoutMs?: number; epochId?: string }
  ): Promise<SurgeonOutcome> {
    const started = Date.now();
    const unseenCount = options?.unseenCount ?? 1000;
    const timeoutMs = options?.timeoutMs ?? 180_000;
    const model = process.env.TIRION_MODEL ?? "gemini-4-hydrogen";
    const epochId = options?.epochId ?? "surgeon-v1";

    if (race.policy_ambiguous || race.status === "REFUSED_TO_GUESS") {
      return {
        signature: race.signature,
        handler: race.handler,
        status: "REFUSED_TO_GUESS",
        receiptId: null,
        patchPath: null,
        changedFiles: [],
        unseenSchedulesPassed: 0,
        durationMs: Date.now() - started,
        detail: "Policy ambiguity detected; surgeon refused to guess.",
      };
    }

    if (race.status === "VERIFIED" || race.status === "PATCHED_UNVERIFIED") {
      return {
        signature: race.signature,
        handler: race.handler,
        status: "SKIPPED",
        receiptId: race.receipt_id,
        patchPath: race.patch_path,
        changedFiles: [],
        unseenSchedulesPassed: unseenCount,
        durationMs: Date.now() - started,
        detail: `Already ${race.status} (receipt=${race.receipt_id ?? "none"}).`,
      };
    }

    const skip = await this.negativeLearning.shouldSkip({
      cohortFingerprint: race.signature,
      baseModel: model,
    });
    if (skip) {
      return {
        signature: race.signature,
        handler: race.handler,
        status: "SKIPPED",
        receiptId: null,
        patchPath: null,
        changedFiles: [],
        unseenSchedulesPassed: 0,
        durationMs: Date.now() - started,
        detail: "Quarantined in Omega Negative Learning store; skipping repeat attempt.",
      };
    }

    const slug = `${slugify(race.handler)}-${race.seed}`;
    const worktreePath = join(this.worktreesDir, slug);
    const leaseId = `surgeon-${slug}`;

    // Clean stale worktree directory if leftover
    if (existsSync(worktreePath)) {
      runCmd("git", ["worktree", "remove", "--force", worktreePath], this.repoRoot);
      rmSync(worktreePath, { recursive: true, force: true });
    }

    // Persist lease in SQLite BEFORE creating worktree & spawning Tirion (Boot Reaper rule)
    ledger.acquireLease(leaseId, `surgeon:${race.signature}`, worktreePath);

    const nodeModulesLink = join(worktreePath, "node_modules");

    try {
      const addWt = runCmd("git", ["worktree", "add", "--detach", worktreePath, "HEAD"], this.repoRoot);
      if (!addWt.ok) {
        throw new Error(`git worktree add failed: ${addWt.stderr}`);
      }

      // Symlink node_modules for fast zero-install verification inside worktree
      if (!existsSync(nodeModulesLink) && existsSync(join(this.repoRoot, "node_modules"))) {
        symlinkSync(join(this.repoRoot, "node_modules"), nodeModulesLink, "dir");
      }

      // Stage the deterministic repro test inside worktree BEFORE LocalSandbox readOnly snapshot
      if (race.repro_path) {
        const srcRepro = join(this.repoRoot, race.repro_path);
        if (existsSync(srcRepro)) {
          const dstDir = join(worktreePath, "tests", "repro");
          mkdirSync(dstDir, { recursive: true });
          copyFileSync(srcRepro, join(dstDir, basename(srcRepro)));
        }
      }

      const prompt = this.buildSurgeonPrompt(race);
      const profile = this.createTirionProfile(model, prompt, worktreePath);

      // LocalSandbox with anti-cheat readOnlyPaths protecting tests, oracle, and engine
      const sandbox = new LocalSandbox({
        mode: "local", root: worktreePath,
        antiLeak: {
          readOnlyPaths: ["tests", "src/workbench/oracle.ts", "src/engine"],
        },
      });

      const subagentRes = await this.subagentRunner.run({
        task: prompt,
        profile,
        sandbox,
        cwd: worktreePath,
        timeoutMs,
        metadata: {
          handler: race.handler,
          signature: race.signature,
          seed: race.seed,
        },
      });

      // Check diff scope
      const diffNames = runCmd("git", ["diff", "--name-only"], worktreePath);
      const changedFiles = diffNames.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

      const failAndQuarantine = async (reason: string): Promise<SurgeonOutcome> => {
        await this.quarantineNegativeLearning({
          timestamp: new Date().toISOString(),
          signature: race.signature,
          handler: race.handler,
          reason,
          kind: "REJECTED_PATCH",
        });
        ledger.updateRaceStatus(race.signature, "OBITUARY", null, null);
        await this.logDurableStep({
          taskId: `surgeon-${race.handler}`,
          epochId,
          stepId: race.signature,
          idempotencyKey: `surgeon:${race.signature}:${model}`,
          status: "failed",
          error: reason,
        });
        return {
          signature: race.signature,
          handler: race.handler,
          status: "OBITUARY",
          receiptId: null,
          patchPath: null,
          changedFiles,
          unseenSchedulesPassed: 0,
          durationMs: Date.now() - started,
          detail: reason,
        };
      };

      if (subagentRes.status !== "succeeded") {
        return await failAndQuarantine(
          `Tirion subagent ${subagentRes.status} (exit=${subagentRes.exitCode}): ${subagentRes.stderr.slice(0, 240)}`
        );
      }

      if (changedFiles.length === 0) {
        return await failAndQuarantine("Tirion produced an empty diff (no source changes).");
      }

      const disallowed = changedFiles.filter(
        (f) => !f.startsWith(ALLOWED_PATCH_PREFIX) || FORBIDDEN_WORKBENCH_FILES.has(f)
      );
      if (disallowed.length > 0) {
        return await failAndQuarantine(`Anti-cheat diff scope violation: modified ${disallowed.join(", ")}`);
      }

      // Gate 1: TypeScript typecheck in isolated worktree
      const tscBin = join(this.repoRoot, "node_modules", ".bin", "tsc");
      const tscRes = runCmd(tscBin, ["--noEmit"], worktreePath, 60_000);
      if (!tscRes.ok) {
        return await failAndQuarantine(`Typecheck failed: ${(tscRes.stdout + tscRes.stderr).slice(0, 240)}`);
      }

      // Gate 2: Vitest suite (sequential workbench + deterministic repro test) in worktree
      const vitestBin = join(this.repoRoot, "node_modules", ".bin", "vitest");
      const vitestArgs = ["run", "tests/workbench.test.ts"];
      if (race.repro_path) {
        const worktreeRepro = join("tests", "repro", basename(race.repro_path));
        if (existsSync(join(worktreePath, worktreeRepro))) {
          vitestArgs.push(worktreeRepro);
        }
      }
      const vitestRes = runCmd(vitestBin, vitestArgs, worktreePath, 60_000);
      if (!vitestRes.ok) {
        return await failAndQuarantine(`Vitest failed: ${(vitestRes.stdout + vitestRes.stderr).slice(0, 240)}`);
      }

      // Gate 3: 1,000 unseen fast-check schedules + deadlock watchdog in worktree
      const tsxBin = join(this.repoRoot, "node_modules", ".bin", "tsx");
      const unseenRes = runCmd(
        tsxBin,
        ["src/engine/verify-worktree.ts", race.handler, String(race.seed + 50_000), String(unseenCount)],
        worktreePath,
        60_000
      );
      let unseenParsed: { passed: boolean; schedulesTested: number; failure?: string } = {
        passed: false,
        schedulesTested: 0,
        failure: "unparseable verify-worktree output",
      };
      try {
        const lastLine = unseenRes.stdout.trim().split(/\r?\n/).pop() ?? "";
        unseenParsed = JSON.parse(lastLine);
      } catch {
        // keep default failure
      }
      if (!unseenRes.ok || !unseenParsed.passed) {
        return await failAndQuarantine(
          `Unseen schedule verification (${unseenCount} schedules) failed: ${unseenParsed.failure ?? unseenRes.stderr.slice(0, 200)}`
        );
      }

      // Save unified patch artifact
      const patchDiff = runCmd("git", ["diff"], worktreePath).stdout;
      const patchAbsPath = join(this.patchesDir, `${slug}.patch`);
      writeFileSync(patchAbsPath, patchDiff, "utf8");
      const patchRelPath = relative(this.repoRoot, patchAbsPath);

      // Gate 4: Commit-SHA-bound SonarQube Quality Gate (honest AWAITING_LIVE_GATE when SONAR_TOKEN unset)
      const headSha = this.getHeadSha();
      const sonar = await checkCommitQualityGate(ledger, headSha);
      if (sonar.status === "FAIL") {
        return await failAndQuarantine(`SonarQube Quality Gate FAIL for ${headSha.slice(0, 8)}: ${sonar.detail}`);
      }

      // Gate 5: Record real Omega Recipe 59 Evidence Proof Receipt
      const receipt = createOmegaEvidenceProofReceipt({
        surface: "interleave-concurrency-surgeon-gate",
        subject: {
          kind: "patch",
          id: race.signature,
          ref: headSha.slice(0, 12),
        },
        checks: [
          {
            id: "anti-cheat-diff-scope",
            status: "passed",
            assertions: [`Modified only allowed workbench files: ${changedFiles.join(", ")}`],
            summary: "No test, oracle, or engine files were touched.",
          },
          {
            id: "typecheck",
            status: "passed",
            assertions: ["tsc --noEmit exited 0 in isolated git worktree"],
          },
          {
            id: "vitest-suite",
            status: "passed",
            assertions: [`vitest run (${vitestArgs.slice(1).join(", ")}) passed`],
          },
          {
            id: "unseen-schedules",
            status: "passed",
            assertions: [
              `fast-check verified ${unseenParsed.schedulesTested} unseen interleaving schedules (baseSeed=${race.seed + 50_000}) with zero violations and zero deadlocks`,
            ],
          },
          {
            id: "sonarqube-quality-gate",
            status: sonar.status === "PASS" ? "passed" : "warning",
            assertions: [sonar.detail],
            summary: sonar.status === "PASS" ? "Live SonarQube Cloud Quality Gate OK" : "Awaiting live SONAR_TOKEN gate",
          },
        ],
        evidenceRefs: {
          patch: [patchRelPath],
          ...(race.repro_path ? { reproTest: [race.repro_path] } : {}),
        },
        metrics: {
          unseenSchedulesTested: unseenParsed.schedulesTested,
          tirionDurationMs: subagentRes.durationMs,
          totalDurationMs: Date.now() - started,
        },
        metadata: {
          handler: race.handler,
          model,
          sonarStatus: sonar.status,
          ceTaskId: sonar.ceTaskId ?? "",
          subagentRunId: subagentRes.id,
        },
      });

      const savedRecord = await this.receipts.save({
        receipt,
        source: "interleave-omega-surgeon",
        tags: ["interleave", race.handler, sonar.status.toLowerCase()],
      });

      const finalStatus = sonar.status === "PASS" ? "VERIFIED" : "PATCHED_UNVERIFIED";
      ledger.updateRaceStatus(race.signature, finalStatus, savedRecord.id, patchRelPath);

      await this.logDurableStep({
        taskId: `surgeon-${race.handler}`,
        epochId,
        stepId: race.signature,
        idempotencyKey: `surgeon:${race.signature}:${model}`,
        status: "succeeded",
        result: {
          status: finalStatus,
          receiptId: savedRecord.id,
          patchPath: patchRelPath,
          unseenSchedulesTested: unseenParsed.schedulesTested,
        },
      });

      return {
        signature: race.signature,
        handler: race.handler,
        status: finalStatus,
        receiptId: savedRecord.id,
        patchPath: patchRelPath,
        changedFiles,
        unseenSchedulesPassed: unseenParsed.schedulesTested,
        durationMs: Date.now() - started,
        detail: `${finalStatus}: ${unseenParsed.schedulesTested} unseen schedules passed, receipt=${savedRecord.id}`,
      };
    } finally {
      try {
        if (existsSync(nodeModulesLink)) unlinkSync(nodeModulesLink);
      } catch {
        // best effort
      }
      runCmd("git", ["worktree", "remove", "--force", worktreePath], this.repoRoot);
      runCmd("git", ["worktree", "prune"], this.repoRoot);
      rmSync(worktreePath, { recursive: true, force: true });
      ledger.releaseLease(leaseId);
    }
  }

  /**
   * Recipe 59 Anti-Cheat Proof Gate helper for unit tests and direct verification.
   */
  async evaluateProofGate(
    ledger: InterleaveLedger,
    race: RaceRow,
    unseenCount = 1000
  ): Promise<{ verified: boolean; unseen: Awaited<ReturnType<typeof verifyUnseenSchedules>>; sonar: SonarGateResult }> {
    const commitSha = this.getHeadSha();
    const unseen = await verifyUnseenSchedules(race.handler as TargetHandler, race.seed + 50_000, unseenCount);
    const sonar = await checkCommitQualityGate(ledger, commitSha);
    const verified = unseen.passed && sonar.status === "PASS";

    if (!unseen.passed) {
      await this.quarantineNegativeLearning({
        timestamp: new Date().toISOString(),
        signature: race.signature,
        handler: race.handler,
        reason: `Unseen schedule verification failed (${unseen.failure ?? "unknown"})`,
        kind: "REJECTED_PATCH",
      });
    }

    return { verified, unseen, sonar };
  }

  getHeadSha(): string {
    try {
      return execFileSync("/usr/bin/git", ["rev-parse", "HEAD"], {
        cwd: this.repoRoot,
        encoding: "utf8",
        env: { ...process.env, PATH: "/usr/bin:/bin" },
      }).trim();
    } catch {
      return "0000000000000000000000000000000000000000";
    }
  }
}
