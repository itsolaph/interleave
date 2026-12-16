import { verifyUnseenSchedules, type TargetHandler } from "./weaver.js";

async function main(): Promise<void> {
  const handler = process.argv[2] as TargetHandler | undefined;
  const baseSeed = Number(process.argv[3] ?? "51000");
  const count = Number(process.argv[4] ?? "1000");

  if (!handler) {
    console.error("Usage: tsx src/engine/verify-worktree.ts <handler> <baseSeed> <count>");
    process.exit(2);
  }

  const result = await verifyUnseenSchedules(handler, baseSeed, count);
  console.log(JSON.stringify(result));
  process.exit(result.passed ? 0 : 1);
}

main().catch((err) => {
  console.log(JSON.stringify({ passed: false, schedulesTested: 0, failure: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
