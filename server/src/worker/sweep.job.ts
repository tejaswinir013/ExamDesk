import { prisma } from "../db/prisma";
import { finalizeAttempt } from "../services/attempt.service";

const GRACE_MS = 5000; // matches the grace period for late saves

export async function sweepOnce(): Promise<number> {
  const cutoff = new Date(Date.now() - GRACE_MS);
  const due = await prisma.attempt.findMany({
    where: { status: "IN_PROGRESS", deadlineAt: { lte: cutoff } },
    select: { id: true },
  });
  let count = 0;
  for (const a of due) {
    if (await finalizeAttempt(a.id, "AUTO_SUBMITTED")) {
      count++;
      console.log(`Auto-submitted attempt ${a.id}`);
    }
  }
  return count;
}

export function startSweep() {
  const run = async () => {
    try {
      await sweepOnce();
    } catch (err) {
      console.error("Sweep failed:", err);
    }
  };
  setInterval(run, 5000);
  run();
}