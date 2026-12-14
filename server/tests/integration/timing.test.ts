import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { prisma } from "../../src/db/prisma";
import { sweepOnce } from "../../src/worker/sweep.job";

const run = Date.now();
const emails = {
  teacher: `tt${run}@test.com`,
  s1: `s1${run}@test.com`,
  s2: `s2${run}@test.com`,
};
const password = "password123";

const teacher = request.agent(app);
const student1 = request.agent(app);
const student2 = request.agent(app);

let courseId = "";
let examId = "";
let questionId = "";
let correctOptionId = "";
let attempt1 = "";
let attempt2 = "";

beforeAll(async () => {
  await teacher
    .post("/auth/register")
    .send({ name: "T", email: emails.teacher, password, role: "TEACHER" });
  await student1
    .post("/auth/register")
    .send({ name: "S1", email: emails.s1, password, role: "STUDENT" });
  await student2
    .post("/auth/register")
    .send({ name: "S2", email: emails.s2, password, role: "STUDENT" });

  const course = await teacher.post("/courses").send({ name: "Timing course" });
  courseId = course.body.id;
  await student1.post("/courses/join").send({ joinCode: course.body.joinCode });
  await student2.post("/courses/join").send({ joinCode: course.body.joinCode });

  const exam = await teacher.post("/exams").send({
    courseId,
    title: "Timing exam",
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

  await teacher.post(`/exams/${examId}/publish`);
});

afterAll(async () => {
  await prisma.attempt.deleteMany({ where: { examId } });
  await prisma.exam.deleteMany({ where: { id: examId } });
  await prisma.enrollment.deleteMany({ where: { courseId } });
  await prisma.course.deleteMany({ where: { id: courseId } });
  await prisma.user.deleteMany({
    where: { email: { in: [emails.teacher, emails.s1, emails.s2] } },
  });
  await prisma.$disconnect();
});

describe("client clock and input are untrusted", () => {
  it("ignores a deadline or duration sent by the client", async () => {
    const res = await student1
      .post(`/attempts/start/${examId}`)
      .send({ deadlineAt: "2099-01-01T00:00:00Z", durationMinutes: 9999 });
    attempt1 = res.body.attemptId;

    const read = await student1.get(`/attempts/${attempt1}`);
    expect(read.body.remainingSeconds).toBeLessThanOrEqual(30 * 60);
  });

  it("stores the server receive time, not the client's claimed time", async () => {
    const res = await student1
      .post(`/attempts/${attempt1}/events`)
      .send({ type: "TAB_HIDDEN", occurredAt: "2020-01-01T00:00:00Z" });
    expect(res.status).toBe(201);

    const ev = await prisma.proctorEvent.findFirst({
      where: { attemptId: attempt1 },
    });
    const diff = Math.abs(Date.now() - ev!.receivedAt.getTime());
    expect(diff).toBeLessThan(60000);
  });

  it("does not let another student read someone else's attempt", async () => {
    const res = await student2.get(`/attempts/${attempt1}`);
    expect(res.status).toBe(404);
  });
});

describe("expiry", () => {
  it("rejects a save that arrives after the deadline", async () => {
    const start = await student2.post(`/attempts/start/${examId}`);
    attempt2 = start.body.attemptId;

    const url = `/attempts/${attempt2}/answers/${questionId}`;
    const ok = await student2.put(url).send({ seq: 1, optionIds: [correctOptionId] });
    expect(ok.body.saved).toBe(true);

    // Move the deadline 10 seconds into the past (beyond the 5s grace period)
    await prisma.attempt.update({
      where: { id: attempt2 },
      data: { deadlineAt: new Date(Date.now() - 10000) },
    });

    const late = await student2.put(url).send({ seq: 2, optionIds: [correctOptionId] });
    expect(late.status).toBe(409);
  });

  it("auto-submits and grades an expired attempt with no student action", async () => {
    await sweepOnce();
    const a = await prisma.attempt.findUnique({ where: { id: attempt2 } });
    expect(a?.status).toBe("AUTO_SUBMITTED");
    expect(a?.score).toBe(2);
  });

  it("does not grade the same attempt twice", async () => {
    const before = await prisma.attempt.findUnique({ where: { id: attempt2 } });
    await sweepOnce();
    const after = await prisma.attempt.findUnique({ where: { id: attempt2 } });
    expect(after?.submittedAt?.getTime()).toBe(before?.submittedAt?.getTime());
  });
});
