import { MIN_SCHEDULE_HOURS, type Schedule } from "../shared/chat.ts";

const HOUR = 60 * 60_000;
const MAX_HOURS = 168;
const MAX_MESSAGE = 10_000;

export class InvalidSchedule extends Error {}

// Enforced here, not in the prompt, so no wording can turn a bot into a 24/7 checker.
export function parseSchedule(args: Record<string, unknown>): Omit<Schedule, "nextRun"> {
  const { message, everyHours, dailyAt } = args;
  if (typeof message !== "string" || !message.trim() || message.length > MAX_MESSAGE)
    throw new InvalidSchedule("Enter the message to send on each run, up to 10,000 characters.");
  if ((everyHours === undefined) === (dailyAt === undefined))
    throw new InvalidSchedule("Choose either everyHours or dailyAt.");
  if (dailyAt !== undefined) {
    if (typeof dailyAt !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyAt))
      throw new InvalidSchedule("dailyAt must be a local 24-hour time such as 09:00.");
    return { message: message.trim(), dailyAt };
  }
  if (typeof everyHours !== "number" || !Number.isInteger(everyHours) || everyHours > MAX_HOURS)
    throw new InvalidSchedule(`everyHours must be a whole number up to ${MAX_HOURS}.`);
  if (everyHours < MIN_SCHEDULE_HOURS)
    throw new InvalidSchedule(
      `Around-the-clock checking is not allowed. Schedules must be at least ${MIN_SCHEDULE_HOURS} hours apart.`,
    );
  return { message: message.trim(), everyHours };
}

/** Replacing a schedule never brings a run closer than the minimum gap to the last one. */
export function nextRun(schedule: Omit<Schedule, "nextRun">, now: number, lastRun: number | null) {
  const allowed = lastRun === null ? 0 : lastRun + MIN_SCHEDULE_HOURS * HOUR;
  if (schedule.everyHours) return Math.max(now + schedule.everyHours * HOUR, allowed);
  const [hour, minute] = schedule.dailyAt!.split(":").map(Number);
  const next = new Date(Math.max(now, allowed));
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now || next.getTime() < allowed) {
    next.setDate(next.getDate() + 1);
    next.setHours(hour, minute, 0, 0);
  }
  return next.getTime();
}
