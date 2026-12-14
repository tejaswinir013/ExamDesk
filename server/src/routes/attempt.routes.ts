import { Router } from "express";
import { randomInt } from "crypto";
import { prisma } from "../db/prisma";
import { requireRole } from "../middleware/auth";
import { seededShuffle } from "../utils/shuffle";
import { z } from "zod";
import { gradeAttempt } from "../services/grading.service";

const router = Router();

// Student: my attempts. The score is only included if the teacher allows it.
router.get("/mine", requireRole("STUDENT"), async (req, res) => {
  const attempts = await prisma.attempt.findMany({
    where: { studentId: req.session.userId! },
    include: {
      exam: {
        select: {
          id: true,
          title: true,
          showResults: true,
          course: { select: { name: true } },
          questions: { select: { marks: true } },
        },
      },
    },
    orderBy: { startedAt: "desc" },
  });

  res.json(
    attempts.map((a) => {
      const finished = a.status !== "IN_PROGRESS";
      const visible = finished && a.exam.showResults;
      return {
        attemptId: a.id,
        examId: a.exam.id,
        title: a.exam.title,
        course: a.exam.course.name,
        status: a.status,
        submittedAt: a.submittedAt,
        scoreVisible: visible,
        score: visible ? a.score : null,
        totalMarks: visible ? a.exam.questions.reduce((s, q) => s + q.marks, 0) : null,
      };
    })
  );
});

// Start an attempt (safe to call twice: you always get the same attempt)
router.post("/start/:examId", requireRole("STUDENT"), async (req, res) => {
  const examId = String(req.params.examId);
  const studentId = req.session.userId!;

  const exam = await prisma.exam.findFirst({
    where: {
      id: examId,
      status: "PUBLISHED",
      course: { enrollments: { some: { studentId } } },
    },
  });
  if (!exam) return res.status(404).json({ error: "Exam not found" });

  const existing = await prisma.attempt.findUnique({
    where: { examId_studentId: { examId, studentId } },
  });
  if (existing) {
    return res.json({ attemptId: existing.id, status: existing.status });
  }

  const now = new Date();
  if (now < exam.opensAt) {
    return res.status(403).json({ error: "Exam has not opened yet" });
  }
  if (now >= exam.closesAt) {
    return res.status(403).json({ error: "Exam is closed" });
  }

  // Deadline = start + duration, but never later than the exam closing time
  const byDuration = new Date(now.getTime() + exam.durationMinutes * 60000);
  const deadlineAt = byDuration < exam.closesAt ? byDuration : exam.closesAt;

  try {
    const attempt = await prisma.attempt.create({
      data: { examId, studentId, deadlineAt, shuffleSeed: randomInt(1, 2147483647) },
    });
    return res.status(201).json({ attemptId: attempt.id, status: attempt.status });
  } catch (err: any) {
    if (err.code !== "P2002") throw err;
    // Two simultaneous starts: the database allowed only one, so return it
    const again = await prisma.attempt.findUnique({
      where: { examId_studentId: { examId, studentId } },
    });
    return res.json({ attemptId: again!.id, status: again!.status });
  }
});

// Read an attempt: questions (no answers key), saved answers, time left
router.get("/:id", requireRole("STUDENT"), async (req, res) => {
  const attempt = await prisma.attempt.findFirst({
    where: { id: String(req.params.id), studentId: req.session.userId! },
    include: {
      answers: true,
      exam: {
        include: {
          questions: {
            orderBy: { position: "asc" },
            include: {
              options: { select: { id: true, text: true }, orderBy: { id: "asc" } },
            },
          },
        },
      },
    },
  });
  if (!attempt) return res.status(404).json({ error: "Attempt not found" });

  const now = new Date();
  const remainingSeconds = Math.max(
    0,
    Math.ceil((attempt.deadlineAt.getTime() - now.getTime()) / 1000)
  );

  let questions = attempt.exam.questions.map((q) => ({
    id: q.id,
    type: q.type,
    text: q.text,
    marks: q.marks,
    options: q.options,
  }));
  if (attempt.exam.shuffle) {
    questions = seededShuffle(questions, attempt.shuffleSeed).map((q) => ({
      ...q,
      options: seededShuffle(q.options, attempt.shuffleSeed),
    }));
  }

  res.json({
    id: attempt.id,
    status: attempt.status,
    serverTime: now.toISOString(),
    deadlineAt: attempt.deadlineAt.toISOString(),
    remainingSeconds,
    questions,
    answers: attempt.answers.map((a) => ({
      questionId: a.questionId,
      response: a.response,
      seq: a.seq,
    })),
  });
});


const GRACE_MS = 5000; // allow saves that arrive just after the deadline

const saveSchema = z.object({
  seq: z.number().int().min(1),
  optionIds: z.array(z.string()),
});

// Save one answer. Older saves (lower seq) never overwrite newer ones.
router.put("/:id/answers/:questionId", requireRole("STUDENT"), async (req, res) => {
  const parsed = saveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  const { seq, optionIds } = parsed.data;

  const attemptId = String(req.params.id);
  const questionId = String(req.params.questionId);

  const attempt = await prisma.attempt.findFirst({
    where: { id: attemptId, studentId: req.session.userId! },
  });
  if (!attempt) return res.status(404).json({ error: "Attempt not found" });
  if (attempt.status !== "IN_PROGRESS") {
    return res.status(409).json({ error: "Attempt already submitted" });
  }
  if (Date.now() > attempt.deadlineAt.getTime() + GRACE_MS) {
    return res.status(409).json({ error: "Time is up" });
  }

  const question = await prisma.question.findFirst({
    where: { id: questionId, examId: attempt.examId },
    include: { options: { select: { id: true } } },
  });
  if (!question) return res.status(404).json({ error: "Question not found" });

  const validIds = new Set(question.options.map((o) => o.id));
  if (!optionIds.every((id) => validIds.has(id))) {
    return res.status(400).json({ error: "Unknown option" });
  }
  if (question.type !== "MULTI_SELECT" && optionIds.length > 1) {
    return res.status(400).json({ error: "Only one option allowed" });
  }

  // One atomic statement: it writes only if the new seq is higher than the stored one
  const affected = await prisma.$executeRaw`
    INSERT INTO answers (attempt_id, question_id, response, seq, saved_at)
    VALUES (${attemptId}, ${questionId}, ${JSON.stringify(optionIds)}::jsonb, ${seq}::int, now())
    ON CONFLICT (attempt_id, question_id)
    DO UPDATE SET response = EXCLUDED.response, seq = EXCLUDED.seq, saved_at = now()
    WHERE answers.seq < EXCLUDED.seq`;

  if (affected === 0) return res.json({ saved: false, reason: "stale" });
  res.json({ saved: true, seq });
});

// Submit: only the first submit counts; repeats just return the stored result
router.post("/:id/submit", requireRole("STUDENT"), async (req, res) => {
  const attemptId = String(req.params.id);
  const studentId = req.session.userId!;

  const result = await prisma.$transaction(async (tx) => {
    // Guarded update: succeeds only if the attempt is still IN_PROGRESS
    const claimed = await tx.attempt.updateMany({
      where: { id: attemptId, studentId, status: "IN_PROGRESS" },
      data: { status: "SUBMITTED", submittedAt: new Date() },
    });

    const attempt = await tx.attempt.findFirst({
      where: { id: attemptId, studentId },
      include: { exam: { select: { showResults: true } } },
    });
    if (!attempt) return null;

    if (claimed.count === 1) {
      const score = await gradeAttempt(tx, attempt.id, attempt.examId);
      const updated = await tx.attempt.update({
        where: { id: attempt.id },
        data: { score },
      });
      return { attempt: updated, showResults: attempt.exam.showResults };
    }
    return { attempt, showResults: attempt.exam.showResults };
  });

  if (!result) return res.status(404).json({ error: "Attempt not found" });

  const { attempt, showResults } = result;
  res.json({
    status: attempt.status,
    submittedAt: attempt.submittedAt,
    ...(showResults ? { score: attempt.score } : {}),
  });
});

const EVENT_TYPES = [
  "TAB_HIDDEN",
  "TAB_VISIBLE",
  "WINDOW_BLUR",
  "WINDOW_FOCUS",
  "COPY",
  "PASTE",
  "FULLSCREEN_EXIT",
] as const;

const eventSchema = z.object({
  type: z.enum(EVENT_TYPES),
  occurredAt: z.coerce.date(),
  meta: z.record(z.string(), z.string()).optional(),
});

// Student's browser reports an event (stored with the server's receive time)
router.post("/:id/events", requireRole("STUDENT"), async (req, res) => {
  const parsed = eventSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const attempt = await prisma.attempt.findFirst({
    where: { id: String(req.params.id), studentId: req.session.userId! },
  });
  if (!attempt) return res.status(404).json({ error: "Attempt not found" });
  if (attempt.status !== "IN_PROGRESS") {
    return res.status(409).json({ error: "Attempt already submitted" });
  }

  await prisma.proctorEvent.create({
    data: {
      attemptId: attempt.id,
      type: parsed.data.type,
      occurredAt: parsed.data.occurredAt,
      meta: parsed.data.meta,
    },
  });
  res.status(201).json({ logged: true });
});

// Teacher views the event timeline and the flag for one attempt
router.get("/:id/events", requireRole("TEACHER"), async (req, res) => {
  const attempt = await prisma.attempt.findFirst({
    where: {
      id: String(req.params.id),
      exam: { course: { teacherId: req.session.userId! } },
    },
  });
  if (!attempt) return res.status(404).json({ error: "Attempt not found" });

  const events = await prisma.proctorEvent.findMany({
    where: { attemptId: attempt.id },
    orderBy: { receivedAt: "asc" },
  });
  const suspicious = events.filter(
    (e) => e.type === "TAB_HIDDEN" || e.type === "WINDOW_BLUR"
  ).length;

  res.json({ flagged: suspicious >= 3, suspiciousCount: suspicious, events });
});
// Student: review a finished attempt (which answers were right or wrong)
router.get("/:id/review", requireRole("STUDENT"), async (req, res) => {
  const attempt = await prisma.attempt.findFirst({
    where: { id: String(req.params.id), studentId: req.session.userId! },
    include: {
      answers: true,
      exam: {
        include: {
          questions: {
            orderBy: { position: "asc" },
            include: { options: { orderBy: { id: "asc" } } },
          },
        },
      },
    },
  });
  if (!attempt) return res.status(404).json({ error: "Attempt not found" });
  if (attempt.status === "IN_PROGRESS") {
    return res.status(409).json({ error: "Finish the exam first" });
  }
  if (!attempt.exam.showResults) {
    return res.status(403).json({ error: "Your teacher hasn't released results for this exam" });
  }

  // The answer key is only shown once the exam has closed, so nobody can pass it to classmates
  const revealKey = new Date() >= attempt.exam.closesAt;
  const saved = new Map(
    attempt.answers.map((a) => [a.questionId, Array.isArray(a.response) ? (a.response as string[]) : []])
  );

  let totalMarks = 0;
  const questions = attempt.exam.questions.map((q) => {
    const chosen = saved.get(q.id) ?? [];
    const correctIds = q.options.filter((o) => o.isCorrect).map((o) => o.id);
    const isCorrect =
      chosen.length === correctIds.length && chosen.every((id) => correctIds.includes(id));
    totalMarks += q.marks;
    return {
      id: q.id,
      text: q.text,
      type: q.type,
      marks: q.marks,
      earned: isCorrect ? q.marks : 0,
      isCorrect,
      answered: chosen.length > 0,
      ...(revealKey && q.explanation ? { explanation: q.explanation } : {}),
      options: q.options.map((o) => ({
        id: o.id,
        text: o.text,
        chosen: chosen.includes(o.id),
        ...(revealKey ? { isCorrect: o.isCorrect } : {}),
      })),
    };
  });

  res.json({
    title: attempt.exam.title,
    score: attempt.score ?? 0,
    totalMarks,
    revealKey,
    closesAt: attempt.exam.closesAt,
    questions,
  });
});


export default router;