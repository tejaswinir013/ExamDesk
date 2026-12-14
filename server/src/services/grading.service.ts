import type { Prisma } from "@prisma/client";

// Full marks only if the selected options exactly match the correct options.
export async function gradeAttempt(
  tx: Prisma.TransactionClient,
  attemptId: string,
  examId: string
): Promise<number> {
  const questions = await tx.question.findMany({
    where: { examId },
    include: { options: { select: { id: true, isCorrect: true } } },
  });
  const answers = await tx.answer.findMany({ where: { attemptId } });
  const saved = new Map(answers.map((a) => [a.questionId, a.response]));

  let score = 0;
  for (const q of questions) {
    const correct = q.options.filter((o) => o.isCorrect).map((o) => o.id).sort();
    const raw = saved.get(q.id);
    const chosen = Array.isArray(raw) ? [...(raw as string[])].sort() : [];
    if (
      chosen.length === correct.length &&
      chosen.every((id, i) => id === correct[i])
    ) {
      score += q.marks;
    }
  }
  return score;
}