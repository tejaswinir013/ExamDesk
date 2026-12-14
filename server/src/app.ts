import express from "express";
import session from "express-session";
import path from "path";
import authRoutes from "./routes/auth.routes";
import courseRoutes from "./routes/course.routes";
import examRoutes from "./routes/exam.routes";
import attemptRoutes from "./routes/attempt.routes";

const app = express();
const isProd = process.env.NODE_ENV === "production";

// Render sits behind a proxy, so secure cookies need this
if (isProd) app.set("trust proxy", 1);

app.use(express.json());
app.use(express.static(path.join(__dirname, "../public")));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-secret",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
      maxAge: 1000 * 60 * 60 * 8,
    },
  })
);

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/auth", authRoutes);
app.use("/courses", courseRoutes);
app.use("/exams", examRoutes);
app.use("/attempts", attemptRoutes);

export default app;