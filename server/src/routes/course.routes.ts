import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireLogin, requireRole } from "../middleware/auth";
import { generateCode } from "../utils/generateCode";

const router = Router();

const createSchema = z.object({ name: z.string().min(1) });
const joinSchema = z.object({ joinCode: z.string().min(1) });

// Teacher creates a course
router.post("/", requireRole("TEACHER"), async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  for (let i = 0; i < 5; i++) {
    try {
      const course = await prisma.course.create({
        data: {
          name: parsed.data.name,
          teacherId: req.session.userId!,
          joinCode: generateCode(),
        },
      });
      return res.status(201).json(course);
    } catch (err: any) {
      if (err.code !== "P2002") throw err; // retry only on duplicate code
    }
  }
  res.status(500).json({ error: "Could not generate a join code" });
});

// Student joins a course with its code
router.post("/join", requireRole("STUDENT"), async (req, res) => {
  const parsed = joinSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const course = await prisma.course.findUnique({
    where: { joinCode: parsed.data.joinCode.toUpperCase() },
  });
  if (!course) return res.status(404).json({ error: "Invalid join code" });

  await prisma.enrollment.upsert({
    where: {
      courseId_studentId: { courseId: course.id, studentId: req.session.userId! },
    },
    update: {},
    create: { courseId: course.id, studentId: req.session.userId! },
  });
  res.json({ id: course.id, name: course.name });
});

// Teacher sees own courses, student sees enrolled courses
router.get("/", requireLogin, async (req, res) => {
  if (req.session.role === "TEACHER") {
    const courses = await prisma.course.findMany({
      where: { teacherId: req.session.userId! },
    });
    return res.json(courses);
  }
  const enrollments = await prisma.enrollment.findMany({
    where: { studentId: req.session.userId! },
    include: { course: { select: { id: true, name: true } } },
  });
  res.json(enrollments.map((e) => e.course));
});

export default router;