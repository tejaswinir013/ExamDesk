import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { prisma } from "../../src/db/prisma";

const run = Date.now();
const teacherEmail = `t${run}@test.com`;
const studentEmail = `s${run}@test.com`;
const password = "password123";

const teacher = request.agent(app);
const student = request.agent(app);

let courseId = "";
let examId = "";
let questionId = "";
let correctOptionId = "";
let wrongOptionId = "";
let attemptId = "";

beforeAll(async () => {
  await teacher
    .post("/auth/register")
    .send({ name: "T", email: teacherEmail, password, role: "TEACHER" });
  await student
    .post("/auth/register")
    .send({ name: "S", email: studentEmail, password, role: "STUDENT" });

  const course = await teacher.post("/courses").send({ name: "Test course" });
  courseId = course.body.id;
  await student.post("/courses/join").send({ joinCode: course.body.joinCode });

  const exam = await teacher.post("/exams").send({
    courseId,
    title: "Test exam",
    durationMinutes: 30,
    opensAt: new Date(Date.now() - 60000).toISOString(),
    closesAt: new Date(Date.now() + 86400000).toISOString(),
  });
  examId = exam.body.id;

  const q = await teacher.post(`/exams/${examId}/questions`).send({
    type: "MCQ",
    text: "Pick the right one",
    marks: 2,
    options: [
      { text: "Right", isCorrect: true },
      { text: "Wrong", isCorrect: false },
    ],
  });
  questionId = q.body.id;
  correctOptionId = q.body.options.find((o: any) => o.isCorrect).id;
  wrongOptionId = q.body.options.find((o: any) => !o.isCorrect).id;

  await teacher.post(`/exams/${examId}/publish`);
});

afterAll(async () => {
  await prisma.attempt.deleteMany({ where: { examId } });
  await prisma.exam.deleteMany({ where: { id: examId } });
  await prisma.enrollment.deleteMany({ where: { courseId } });
  await prisma.course.deleteMany({ where: { id: courseId } });
  await prisma.user.deleteMany({
    where: { email: { in: [teacherEmail, studentEmail] } },
  });
  await prisma.$disconnect();
});

describe("authorisation", () => {
  it("blocks a student from creating a course", async () => {
    const res = await student.post("/courses").send({ name: "Nope" });
    expect(res.status).toBe(403);
  });

  it("blocks a student from the results page", async () => {
    const res = await student.get(`/exams/${examId}/results`);
    expect(res.status).toBe(403);
  });

  it("locks questions after publishing", async () => {
    const res = await teacher.post(`/exams/${examId}/questions`).send({
      type: "TRUE_FALSE",
      text: "Late question",
      options: [
        { text: "True", isCorrect: true },
        { text: "False", isCorrect: false },
      ],
    });
    expect(res.status).toBe(409);
  });
});

describe("concurrency", () => {
  it("two simultaneous starts create exactly one attempt", async () => {
    const [a, b] = await Promise.all([
      student.post(`/attempts/start/${examId}`),
      student.post(`/attempts/start/${examId}`),
    ]);
    expect(a.body.attemptId).toBe(b.body.attemptId);
    attemptId = a.body.attemptId;
    const count = await prisma.attempt.count({ where: { examId } });
    expect(count).toBe(1);
  });
});

describe("answer integrity", () => {
  it("never sends the answer key to a student", async () => {
    const res = await student.get(`/attempts/${attemptId}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("isCorrect");
  });

  it("rejects an older save that arrives late", async () => {
    const url = `/attempts/${attemptId}/answers/${questionId}`;
    const first = await student.put(url).send({ seq: 3, optionIds: [correctOptionId] });
    expect(first.body.saved).toBe(true);

    const late = await student.put(url).send({ seq: 2, optionIds: [wrongOptionId] });
    expect(late.body.saved).toBe(false);

    const read = await student.get(`/attempts/${attemptId}`);
    expect(read.body.answers[0].response).toEqual([correctOptionId]);
  });
});

describe("submission", () => {
  it("grades once and rejects saves after submit", async () => {
    const first = await student.post(`/attempts/${attemptId}/submit`);
    const second = await student.post(`/attempts/${attemptId}/submit`);
    expect(first.body.status).toBe("SUBMITTED");
    expect(second.body.submittedAt).toBe(first.body.submittedAt);

    const saved = await prisma.attempt.findUnique({ where: { id: attemptId } });
    expect(saved?.score).toBe(2);

    const late = await student
      .put(`/attempts/${attemptId}/answers/${questionId}`)
      .send({ seq: 9, optionIds: [wrongOptionId] });
    expect(late.status).toBe(409);
  });
});