import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface SeedChunkRow {
  readonly id: string;
  readonly handler: string;
  readonly seed_start: number;
  readonly seed_end: number;
  readonly status: "PENDING" | "RUNNING" | "COMPLETED";
  readonly schedules_tested: number;
  readonly race_signature: string | null;
  readonly updated_at: string;
}

export interface RaceRow {
  readonly signature: string;
  readonly handler: string;
  readonly invariant: string;
  readonly seed: number;
  readonly timeline: string;
  readonly detail: string;
  readonly policy_ambiguous: number;
  readonly status: "DISCOVERED" | "REFUSED_TO_GUESS" | "PATCHED_UNVERIFIED" | "VERIFIED" | "OBITUARY";
  readonly repro_path: string | null;
  readonly receipt_id: string | null;
  readonly patch_path: string | null;
  readonly updated_at: string;
}

export interface LeaseRow {
  readonly lease_id: string;
  readonly pid: number;
  readonly pgid: number;
  readonly worktree_path: string | null;
  readonly task_key: string;
  readonly acquired_at: string;
}

export interface SonarTaskRow {
  readonly commit_sha: string;
  readonly ce_task_id: string;
  readonly status: string;
  readonly quality_gate: string;
  readonly checked_at: string;
}

/**
 * Zero-port, zero-Docker crash-safe SQLite ledger using Node's built-in node:sqlite.
 * Persists seed chunks, discovered races, process leases (for Boot Reaper), and
 * commit-SHA-bound SonarQube ceTaskId records.
 */
export class InterleaveLedger {
  private readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS seed_chunks (
        id TEXT PRIMARY KEY,
        handler TEXT NOT NULL,
        seed_start INTEGER NOT NULL,
        seed_end INTEGER NOT NULL,
        status TEXT NOT NULL,
        schedules_tested INTEGER NOT NULL DEFAULT 0,
        race_signature TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS races (
        signature TEXT PRIMARY KEY,
        handler TEXT NOT NULL,
        invariant TEXT NOT NULL,
        seed INTEGER NOT NULL,
        timeline TEXT NOT NULL,
        detail TEXT NOT NULL,
        policy_ambiguous INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        repro_path TEXT,
        receipt_id TEXT,
        patch_path TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS leases (
        lease_id TEXT PRIMARY KEY,
        pid INTEGER NOT NULL,
        pgid INTEGER NOT NULL,
        worktree_path TEXT,
        task_key TEXT NOT NULL,
        acquired_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sonar_tasks (
        commit_sha TEXT PRIMARY KEY,
        ce_task_id TEXT NOT NULL,
        status TEXT NOT NULL,
        quality_gate TEXT NOT NULL,
        checked_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    const raceCols = this.db.prepare("PRAGMA table_info(races)").all() as Array<{ name: string }>;
    if (!raceCols.some((c) => c.name === "patch_path")) {
      this.db.exec("ALTER TABLE races ADD COLUMN patch_path TEXT");
    }
  }

  close(): void {
    this.db.close();
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  incrementCounter(key: string, delta = 1): number {
    const cur = Number(this.getMeta(key) ?? "0");
    const next = cur + delta;
    this.setMeta(key, String(next));
    return next;
  }

  seedChunkExists(id: string): boolean {
    const row = this.db.prepare("SELECT id FROM seed_chunks WHERE id = ?").get(id);
    return Boolean(row);
  }

  upsertSeedChunk(chunk: {
    id: string;
    handler: string;
    seedStart: number;
    seedEnd: number;
    status: "PENDING" | "RUNNING" | "COMPLETED";
    schedulesTested?: number;
    raceSignature?: string | null;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO seed_chunks (id, handler, seed_start, seed_end, status, schedules_tested, race_signature, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           schedules_tested = excluded.schedules_tested,
           race_signature = COALESCE(excluded.race_signature, seed_chunks.race_signature),
           updated_at = excluded.updated_at`
      )
      .run(
        chunk.id,
        chunk.handler,
        chunk.seedStart,
        chunk.seedEnd,
        chunk.status,
        chunk.schedulesTested ?? 0,
        chunk.raceSignature ?? null,
        now
      );
  }

  listSeedChunks(status?: string): SeedChunkRow[] {
    if (status) {
      return this.db
        .prepare("SELECT * FROM seed_chunks WHERE status = ? ORDER BY handler, seed_start")
        .all(status) as unknown as SeedChunkRow[];
    }
    return this.db
      .prepare("SELECT * FROM seed_chunks ORDER BY handler, seed_start")
      .all() as unknown as SeedChunkRow[];
  }

  recordRace(race: {
    signature: string;
    handler: string;
    invariant: string;
    seed: number;
    timeline: string;
    detail: string;
    policyAmbiguous: boolean;
    status: RaceRow["status"];
    reproPath?: string | null;
    receiptId?: string | null;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO races (signature, handler, invariant, seed, timeline, detail, policy_ambiguous, status, repro_path, receipt_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(signature) DO UPDATE SET
           status = excluded.status,
           repro_path = COALESCE(excluded.repro_path, races.repro_path),
           receipt_id = COALESCE(excluded.receipt_id, races.receipt_id),
           updated_at = excluded.updated_at`
      )
      .run(
        race.signature,
        race.handler,
        race.invariant,
        race.seed,
        race.timeline,
        race.detail,
        race.policyAmbiguous ? 1 : 0,
        race.status,
        race.reproPath ?? null,
        race.receiptId ?? null,
        now
      );
  }

  listRaces(): RaceRow[] {
    return this.db.prepare("SELECT * FROM races ORDER BY handler, signature").all() as unknown as RaceRow[];
  }

  getRace(signature: string): RaceRow | undefined {
    return this.db.prepare("SELECT * FROM races WHERE signature = ?").get(signature) as unknown as RaceRow | undefined;
  }

  updateRaceStatus(
    signature: string,
    status: RaceRow["status"],
    receiptId: string | null = null,
    patchPath: string | null = null
  ): void {
    this.db
      .prepare(
        `UPDATE races
         SET status = ?,
             receipt_id = COALESCE(?, receipt_id),
             patch_path = COALESCE(?, patch_path),
             updated_at = ?
         WHERE signature = ?`
      )
      .run(status, receiptId, patchPath, new Date().toISOString(), signature);
  }

  acquireLease(leaseId: string, taskKey: string, worktreePath: string | null = null): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO leases (lease_id, pid, pgid, worktree_path, task_key, acquired_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(lease_id) DO UPDATE SET
           pid = excluded.pid,
           pgid = excluded.pgid,
           worktree_path = excluded.worktree_path,
           task_key = excluded.task_key,
           acquired_at = excluded.acquired_at`
      )
      .run(leaseId, process.pid, process.pid, worktreePath, taskKey, now);
  }

  releaseLease(leaseId: string): void {
    this.db.prepare("DELETE FROM leases WHERE lease_id = ?").run(leaseId);
  }

  /**
   * Boot Reaper: inspects persisted leases from prior crashed runs (e.g. kill -9),
   * reaps any orphaned process/worktree, resets interrupted RUNNING chunks to PENDING,
   * and guarantees zero duplicate execution of COMPLETED chunks.
   */
  reapStaleLeases(repoRoot: string): { reapedLeases: number; resetRunningChunks: number } {
    const leases = this.db.prepare("SELECT * FROM leases").all() as unknown as LeaseRow[];
    let reapedLeases = 0;
    for (const lease of leases) {
      if (lease.pid !== process.pid) {
        try {
          process.kill(lease.pid, 0);
          // Process still alive from a dead parent; terminate cleanly
          try {
            process.kill(lease.pid, "SIGTERM");
          } catch {
            // ignore race on exit
          }
        } catch {
          // Already dead (ESRCH)
        }
        this.db.prepare("DELETE FROM leases WHERE lease_id = ?").run(lease.lease_id);
        reapedLeases += 1;
      }
    }

    const running = this.listSeedChunks("RUNNING");
    for (const chunk of running) {
      this.upsertSeedChunk({
        id: chunk.id,
        handler: chunk.handler,
        seedStart: chunk.seed_start,
        seedEnd: chunk.seed_end,
        status: "PENDING",
        schedulesTested: chunk.schedules_tested,
        raceSignature: chunk.race_signature,
      });
    }

    if (reapedLeases > 0) {
      try {
        execFileSync("/usr/bin/git", ["worktree", "prune"], { cwd: repoRoot, stdio: "ignore", env: { ...process.env, PATH: "/usr/bin:/bin" } });
      } catch {
        // non-fatal if not in worktree state
      }
    }

    return { reapedLeases, resetRunningChunks: running.length };
  }

  getSonarTask(commitSha: string): SonarTaskRow | undefined {
    return this.db
      .prepare("SELECT * FROM sonar_tasks WHERE commit_sha = ?")
      .get(commitSha) as SonarTaskRow | undefined;
  }

  saveSonarTask(row: SonarTaskRow): void {
    this.db
      .prepare(
        `INSERT INTO sonar_tasks (commit_sha, ce_task_id, status, quality_gate, checked_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(commit_sha) DO UPDATE SET
           ce_task_id = excluded.ce_task_id,
           status = excluded.status,
           quality_gate = excluded.quality_gate,
           checked_at = excluded.checked_at`
      )
      .run(row.commit_sha, row.ce_task_id, row.status, row.quality_gate, row.checked_at);
  }
}
