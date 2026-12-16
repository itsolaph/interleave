import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  CommandSubagentRunner,
  FileAgentMailboxStore,
  FileOmegaDurableTaskJournalStore,
  FileOmegaNegativeLearningStore,
  FileOmegaProofReceiptStore,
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

export class OmegaNightCrew {
  readonly omegaDir: string;
  readonly repoRoot: string;
  readonly journal: FileOmegaDurableTaskJournalStore;
  readonly mailbox: FileAgentMailboxStore;
  readonly receipts: FileOmegaProofReceiptStore;
  readonly negativeLearning: FileOmegaNegativeLearningStore;
  readonly subagentRunner: CommandSubagentRunner;
  readonly obituariesPath: string;

  constructor(repoRoot: string) {
    this.repoRoot = repoRoot;
    this.omegaDir = join(repoRoot, ".omega");
    mkdirSync(this.omegaDir, { recursive: true });
    this.journal = new FileOmegaDurableTaskJournalStore(join(this.omegaDir, "durable-journal.jsonl"));
    this.mailbox = new FileAgentMailboxStore(join(this.omegaDir, "mailbox.json"));
    this.receipts = new FileOmegaProofReceiptStore(join(this.omegaDir, "proof-receipts.json"));
    this.negativeLearning = new FileOmegaNegativeLearningStore(
      join(this.omegaDir, "negative-learning.json")
    );
    this.subagentRunner = new CommandSubagentRunner({ defaultTimeoutMs: 120_000 });
    this.obituariesPath = join(this.omegaDir, "obituaries.jsonl");
  }

  /**
   * Builds the Omega Recipe 52 shell profile invoking headless Tirion CLI
   * with strict non-interactive fail-on-ask permission mode.
   */
  createTirionProfile(model = process.env.TIRION_MODEL ?? "gemini-4-hydrogen") {
    return createShellSubagentProfile({
      id: "tirion-concurrency-surgeon",
      name: "Tirion Concurrency Surgeon",
      command: "tirion",
      args: [
        "--build-provider-profile",
        process.env.TIRION_PROVIDER ?? "google",
        "--build-base-model",
        model,
        "--prompt-permission-mode",
        "fail-on-ask",
        "--prompt",
      ],
      cwd: this.repoRoot,
      timeoutMs: 120_000,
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
    appendFileSync(this.obituariesPath, `${JSON.stringify(entry)}\n`, "utf8");
    const already = await this.negativeLearning.shouldSkip({
      cohortFingerprint: entry.signature,
      baseModel: process.env.TIRION_MODEL ?? "gemini-4-hydrogen",
    });
    if (!already) {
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
   * Recipe 59 Anti-Cheat Proof Gate: verifies a candidate fix across 1,000 unseen
   * schedules + deadlock watchdog + commit-SHA-bound SonarQube Quality Gate.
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
      return execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: this.repoRoot,
        encoding: "utf8",
      }).trim();
    } catch {
      return "0000000000000000000000000000000000000000";
    }
  }
}
