import { Recurring } from "../models/operations.js";
import { generateRecurring } from "../modules/operations/service.js";
export function startRecurringJobs() {
  if (process.env.RECURRING_JOBS_ENABLED !== "true") return () => {};
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await runRecurringOnce();
    } finally {
      running = false;
    }
  };
  const timer = setInterval(
    () =>
      run().catch((error) =>
        console.error(
          JSON.stringify({
            event: "recurring_job_failed",
            message: error.message,
          }),
        ),
      ),
    60000,
  );
  timer.unref();
  return () => clearInterval(timer);
}

export async function runRecurringOnce(){
      const due = await Recurring.find({
        status: "active",
        archived: false,
        nextDate: { $lte: new Date() },
      }).limit(100);
      for (const item of due) {
        try {
          await generateRecurring(
            {
              tenant: item.organization,
              user: { name: "Recurring scheduler" },
              get: () => `job:${item._id}:${item.nextDate.toISOString()}`,
            },
            String(item._id),
          );
        } catch (error) {
          console.error(
            JSON.stringify({
              event: "recurring_generation_failed",
              schedule: String(item._id),
              message: error.message,
            }),
          );
        }
      }
}
