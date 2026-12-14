import "dotenv/config";
import app from "./app";
import { startSweep } from "./worker/sweep.job";

const port = Number(process.env.PORT) || 4000;

app.listen(port, () => {
  console.log(`ExamDesk API running on http://localhost:${port}`);
  app.listen(port, () => {
  console.log(`ExamDesk API running on http://localhost:${port}`);
  startSweep();
});
});