import { prisma } from "../db/prisma";
import { gradeAttempt } from "./grading.service";

// Safe to call many times: only the first call for an attempt does anything
export async function finalizeAttempt(
  attemptId: string,
  status: "SUBMITTED" | "AUTO_SUBMITTED"
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.attempt.updateMany({
      where: { id: attemptId, status: "IN_PROGRESS" },
      data: { status, submittedAt: new Date() },
    });
    if (claimed.count === 0) return false;

    const attempt = await tx.attempt.findUnique({ where: { id: attemptId } });
    const score = await gradeAttempt(tx, attempt!.id, attempt!.examId);
    await tx.attempt.update({ where: { id: attemptId }, data: { score } });
    return true;
  });
}