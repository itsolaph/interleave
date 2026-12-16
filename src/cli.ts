import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { InterleaveLedger } from "./engine/ledger.js";
import { exploreSeedChunk, writeDeterministicReproTest, type TargetHandler } from "./engine/weaver.js";
import { checkCommitQualityGate, rankHandlersWithSonarRadar } from "./engine/sonar-radar.js";
import { OmegaNightCrew } from "./engine/omega-crew.js";
import { formatAnsiHandover, generateMorningReports } from "./engine/chronicler.js";

async function main(): Promise<void> {
  const shiftStartedAt = Date.now();
  const repoRoot = resolve(process.cwd());
  const shiftScale = process.env.SHIFT_SCALE ?? "demo";
  const runSurgeon =
    process.env.RUN_SURGEON === "1" ||
    (shiftScale === "full" && process.env.RUN_SURGEON !== "0");
  const unseenCount = Number(process.env.UNSEEN_SCHEDULES ?? "1000");
  const delayMs = Number(process.env.CHUNK_DELAY_MS ?? (shiftScale === "demo" ? "150" : "25"));
  const chunksPerHandler = shiftScale === "full" ? 200 : 4;
  const seedsPerChunk = shiftScale === "full" ? 250 : 40;

  const ledger = new InterleaveLedger(resolve(repoRoot, ".omega", "runs.sqlite"));
  const crew = new OmegaNightCrew(repoRoot);

  // 1. Boot Reaper: clean up any crashed process leases & reset interrupted RUNNING chunks
  const reaped = ledger.reapStaleLeases(repoRoot);
  if (reaped.reapedLeases > 0) {
    ledger.incrementCounter("reaped_stale_leases", reaped.reapedLeases);
    console.log(
      `[interleave:reaper] Reaped ${reaped.reapedLeases} stale lease(s), reset ${reaped.resetRunningChunks} interrupted chunk(s)`
    );
  }

  const leaseId = `shift-${shiftScale}`;
  ledger.acquireLease(leaseId, `shift:${shiftScale}`);

  try {
    // 2. SonarQube Targeting Radar
    const ranked = await rankHandlersWithSonarRadar();
    const epochId = `shift-${shiftScale}-v1`;

    // 3. Enqueue deterministic seed chunks idempotently (never overwrite COMPLETED chunks)
    for (const item of ranked) {
      for (let i = 0; i < chunksPerHandler; i++) {
        const seedStart = 1000 + i * seedsPerChunk;
        const seedEnd = seedStart + seedsPerChunk - 1;
        const chunkId = `${item.handler}:${seedStart}-${seedEnd}`;
        if (!ledger.seedChunkExists(chunkId)) {
          ledger.upsertSeedChunk({
            id: chunkId,
            handler: item.handler,
            seedStart,
            seedEnd,
            status: "PENDING",
          });
        }
      }
    }

    // 4. Execute ONLY PENDING chunks; assert duplicated_work === 0 on COMPLETED chunks
    const pending = ledger.listSeedChunks("PENDING");
    console.log(
      `[interleave:shift] scale=${shiftScale} surgeon=${runSurgeon ? "live" : "off"} pending_chunks=${pending.length} completed_already=${ledger.listSeedChunks("COMPLETED").length}`
    );

    for (const chunk of pending) {
      // Idempotency guard against duplicate execution
      const journalKey = `chunk:${chunk.id}`;
      const prior = await crew.journal.get(journalKey);
      if (prior && prior.status === "succeeded") {
        ledger.incrementCounter("duplicated_work", 1);
        continue;
      }

      ledger.upsertSeedChunk({
        id: chunk.id,
        handler: chunk.handler,
        seedStart: chunk.seed_start,
        seedEnd: chunk.seed_end,
        status: "RUNNING",
        schedulesTested: chunk.schedules_tested,
      });

      const res = await exploreSeedChunk(
        chunk.handler as TargetHandler,
        chunk.seed_start,
        chunk.seed_end
      );

      let raceSig: string | null = null;
      if (res.discovery) {
        raceSig = res.discovery.violation.signature;
        const reproPath = writeDeterministicReproTest(repoRoot, res.discovery);
        const status = res.discovery.violation.policyAmbiguous ? "REFUSED_TO_GUESS" : "DISCOVERED";
        ledger.recordRace({
          signature: raceSig,
          handler: res.discovery.handler,
          invariant: res.discovery.violation.invariant,
          seed: res.discovery.seed,
          timeline: res.discovery.timeline,
          detail: res.discovery.violation.detail,
          policyAmbiguous: res.discovery.violation.policyAmbiguous,
          status,
          reproPath,
        });

        if (res.discovery.violation.policyAmbiguous) {
          await crew.quarantineNegativeLearning({
            timestamp: new Date().toISOString(),
            signature: raceSig,
            handler: res.discovery.handler,
            reason: res.discovery.violation.detail,
            kind: "REFUSED_TO_GUESS",
          });
        }
      }

      await crew.logDurableStep({
        taskId: `interleave-${chunk.handler}`,
        epochId,
        stepId: chunk.id,
        idempotencyKey: journalKey,
        status: "succeeded",
        result: { schedulesTested: res.schedulesTested, raceSignature: raceSig },
      });

      ledger.upsertSeedChunk({
        id: chunk.id,
        handler: chunk.handler,
        seedStart: chunk.seed_start,
        seedEnd: chunk.seed_end,
        status: "COMPLETED",
        schedulesTested: res.schedulesTested,
        raceSignature: raceSig,
      });

      const doneCount = ledger.listSeedChunks("COMPLETED").length;
      if (doneCount % 10 === 0 || doneCount === 1) {
        const elapsedSec = Math.round((Date.now() - shiftStartedAt) / 1000);
        console.log(
          `[${new Date().toISOString()}] [interleave:progress] completed=${doneCount}/${chunksPerHandler * ranked.length} handler=${chunk.handler} elapsed=${elapsedSec}s races=${ledger.listRaces().length} duplicated_work=${ledger.getMeta("duplicated_work") ?? "0"}`
        );
      }
      if (doneCount % 50 === 0) {
        const checkpointGate = await checkCommitQualityGate(ledger, crew.getHeadSha());
        generateMorningReports(repoRoot, ledger, crew.obituariesPath, checkpointGate, shiftScale);
      }

      if (delayMs > 0) await sleep(delayMs);
    }

    // 5. Live Tirion Concurrency Surgeon Loop (Recipe 52 + Recipe 59)
    if (runSurgeon) {
      const candidates = ledger
        .listRaces()
        .filter((r) => r.status === "DISCOVERED" && !r.policy_ambiguous);
      console.log(
        `[interleave:surgeon] Starting headless Tirion surgeon on ${candidates.length} non-ambiguous race(s) (unseen=${unseenCount})`
      );
      for (const race of candidates) {
        console.log(`[interleave:surgeon] -> Patching ${race.handler} (${race.signature})...`);
        const outcome = await crew.runConcurrencySurgeon(ledger, race, {
          unseenCount,
          epochId,
        });
        console.log(
          `[interleave:surgeon] <- ${race.handler}: ${outcome.status} (${(outcome.durationMs / 1000).toFixed(1)}s) ${outcome.detail}`
        );
      }
    }

    // 6. Commit-SHA-bound SonarQube Quality Gate check + Morning Report
    const headSha = crew.getHeadSha();
    const sonarGate = await checkCommitQualityGate(ledger, headSha);
    const report = generateMorningReports(repoRoot, ledger, crew.obituariesPath, sonarGate, shiftScale);

    console.log(formatAnsiHandover(report));
    console.log(
      `[interleave:done] chunks=${report.totalChunksCompleted} schedules=${report.totalSchedulesTested} races=${report.races.length} verified=${report.verifiedCount} patched_awaiting_sonar=${report.patchedUnverifiedCount} refused=${report.refusedCount} duplicated_work=${report.duplicatedWork} sonar=${sonarGate.status}`
    );
  } finally {
    ledger.releaseLease(leaseId);
    ledger.close();
  }
}

main().catch((err) => {
  console.error("[interleave:fatal]", err);
  process.exit(1);
});
