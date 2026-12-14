import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireLogin, requireRole } from "../middleware/auth";

const router = Router();

const examSchema = z
  .object({
    courseId: z.string().min(1),
    title: z.string().min(1),
    durationMinutes: z.number().int().min(1).max(600),
    opensAt: z.coerce.date(),
    closesAt: z.coerce.date(),
    shuffle: z.boolean().default(false),
    showResults: z.boolean().default(false),
  })
  .refine((d) => d.closesAt > d.opensAt, {
    message: "closesAt must be after opensAt",
  });

const questionSchema = z
  .object({
    type: z.enum(["MCQ", "MULTI_SELECT", "TRUE_FALSE"]),
    text: z.string().min(1),
    marks: z.number().int().min(1).default(1),
    explanation: z.string().max(1000).optional(),
    options: z
      .array(z.object({ text: z.string().min(1), isCorrect: z.boolean() }))
      .min(2),
  })
  .refine(
    (q) => {
      const correct = q.options.filter((o) => o.isCorrect).length;
      if (q.type === "MULTI_SELECT") return correct >= 1;
      return correct === 1;
    },
    { message: "Wrong number of correct options for this question type" }
  )
  .refine((q) => q.type !== "TRUE_FALSE" || q.options.length === 2, {
    message: "True/False needs exactly 2 options",
  });

function getOwnedExam(examId: string, teacherId: string) {
  return prisma.exam.findFirst({
    where: { id: examId, course: { teacherId } },
  });
}

// Create an exam (starts as DRAFT)
router.post("/", requireRole("TEACHER"), async (req, res) => {
  const parsed = examSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid input", issues: parsed.error.issues });
  }
  const course = await prisma.course.findFirst({
    where: { id: parsed.data.courseId, teacherId: req.session.userId! },
  });
  if (!course) return res.status(404).json({ error: "Course not found" });

  const exam = await prisma.exam.create({ data: parsed.data });
  res.status(201).json(exam);
});

// Add a question (only while DRAFT)
router.post("/:examId/questions", requireRole("TEACHER"), async (req, res) => {
  const examId = String(req.params.examId);
  const exam = await getOwnedExam(examId, req.session.userId!);
  if (!exam) return res.status(404).json({ error: "Exam not found" });
  if (exam.status !== "DRAFT") {
    return res.status(409).json({ error: "Exam is published and locked" });
  }

  const parsed = questionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid input", issues: parsed.error.issues });
  }

  const position = (await prisma.question.count({ where: { examId } })) + 1;
  const { options, ...rest } = parsed.data;
  const question = await prisma.question.create({
    data: { ...rest, examId, position, options: { create: options } },
    include: { options: true },
  });
  res.status(201).json(question);
});

// Publish (locks the questions)
router.post("/:examId/publish", requireRole("TEACHER"), async (req, res) => {
  const examId = String(req.params.examId);
  const exam = await getOwnedExam(examId, req.session.userId!);
  if (!exam) return res.status(404).json({ error: "Exam not found" });

  const count = await prisma.question.count({ where: { examId } });
  if (count === 0) {
    return res.status(400).json({ error: "Add at least one question first" });
  }

  const updated = await prisma.exam.update({
    where: { id: examId },
    data: { status: "PUBLISHED" },
  });
  res.json(updated);
});

// Teacher: own exams. Student: published exams in enrolled courses.
router.get("/", requireLogin, async (req, res) => {
  const select = {
    id: true,
    title: true,
    durationMinutes: true,
    opensAt: true,
    closesAt: true,
    status: true,
    course: { select: { id: true, name: true } },
  };

  if (req.session.role === "TEACHER") {
    const exams = await prisma.exam.findMany({
      where: { course: { teacherId: req.session.userId! } },
      select,
    });
    return res.json(exams);
  }

  const exams = await prisma.exam.findMany({
    where: {
      status: "PUBLISHED",
      course: { enrollments: { some: { studentId: req.session.userId! } } },
    },
    select,
  });
  res.json(exams);
});

// Teacher: results table, summary stats, score distribution, per-question accuracy
router.get("/:examId/results", requireRole("TEACHER"), async (req, res) => {
  const examId = String(req.params.examId);
  const exam = await prisma.exam.findFirst({
    where: { id: examId, course: { teacherId: req.session.userId! } },
    include: {
      questions: {
        orderBy: { position: "asc" },
        include: { options: { select: { id: true, isCorrect: true } } },
      },
    },
  });
  if (!exam) return res.status(404).json({ error: "Exam not found" });

  const attempts = await prisma.attempt.findMany({
    where: { examId, status: { in: ["SUBMITTED", "AUTO_SUBMITTED"] } },
    include: {
      student: { select: { id: true, name: true, email: true } },
      answers: true,
      events: { select: { type: true } },
    },
    orderBy: { submittedAt: "asc" },
  });

  const totalMarks = exam.questions.reduce((sum, q) => sum + q.marks, 0);

  const rows = attempts.map((a) => {
    const suspicious = a.events.filter(
      (e) => e.type === "TAB_HIDDEN" || e.type === "WINDOW_BLUR"
    ).length;
    return {
      attemptId: a.id,
      student: a.student,
      status: a.status,
      score: a.score ?? 0,
      submittedAt: a.submittedAt,
      flagged: suspicious >= 3,
    };
  });

  const scores = rows.map((r) => r.score);
  const count = scores.length;
  const stats = {
    submissions: count,
    totalMarks,
    average: count ? scores.reduce((s, x) => s + x, 0) / count : null,
    highest: count ? Math.max(...scores) : null,
    lowest: count ? Math.min(...scores) : null,
  };

  // Score distribution in five 20% buckets
  const distribution = [0, 0, 0, 0, 0];
  for (const s of scores) {
    const pct = totalMarks ? (s / totalMarks) * 100 : 0;
    distribution[Math.min(4, Math.floor(pct / 20))]++;
  }

  // Per-question: what share of submissions got it fully right
  const questionStats = exam.questions.map((q) => {
    const correct = q.options.filter((o) => o.isCorrect).map((o) => o.id).sort();
    let right = 0;
    for (const a of attempts) {
      const ans = a.answers.find((x) => x.questionId === q.id);
      const chosen = ans && Array.isArray(ans.response)
        ? [...(ans.response as string[])].sort()
        : [];
      if (
        chosen.length === correct.length &&
        chosen.every((id, i) => id === correct[i])
      ) {
        right++;
      }
    }
    return {
      questionId: q.id,
      text: q.text,
      percentCorrect: count ? Math.round((right / count) * 100) : null,
    };
  });

  res.json({
    exam: { id: exam.id, title: exam.title },
    stats,
    distribution: {
      buckets: ["0-20%", "21-40%", "41-60%", "61-80%", "81-100%"],
      counts: distribution,
    },
    questionStats,
    rows,
  });
});
export default router;