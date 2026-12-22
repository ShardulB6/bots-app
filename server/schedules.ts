import {
  MIN_SCHEDULE_HOURS,
  SCHEDULE_CLOSES,
  SCHEDULE_OPENS,
  type Schedule,
} from "../shared/chat.ts";

const HOUR = 60 * 60_000;
const MAX_HOURS = 168;
const MAX_MESSAGE = 10_000;

export class InvalidSchedule extends Error {}

const quietHour = (hour: number) => hour < SCHEDULE_OPENS || hour >= SCHEDULE_CLOSES;
export const isQuiet = (time: number) => quietHour(new Date(time).getHours());

function nextOpening(time: number) {
  const next = new Date(time);
  if (next.getHours() >= SCHEDULE_OPENS) next.setDate(next.getDate() + 1);
  return next.setHours(SCHEDULE_OPENS, 0, 0, 0);
}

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
    if (quietHour(Number(dailyAt.slice(0, 2))))
      throw new InvalidSchedule(
        `Schedules are quiet overnight. Choose a time from 0${SCHEDULE_OPENS}:00 until ${SCHEDULE_CLOSES}:00.`,
      );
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
  if (schedule.everyHours) {
    const next = now + schedule.everyHours * HOUR;
    return isQuiet(next) ? nextOpening(next) : next;
  }
  const earliest = Math.max(now, lastRun === null ? 0 : lastRun + MIN_SCHEDULE_HOURS * HOUR);
  const [hour, minute] = schedule.dailyAt!.split(":").map(Number);
  const next = new Date(earliest);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= earliest) {
    next.setDate(next.getDate() + 1);
    next.setHours(hour, minute, 0, 0);
  }
  return next.getTime();
}

/** When a due run is blocked by quiet hours or the daily limit, wait for the next day it may run. */
export function postponed(schedule: Omit<Schedule, "nextRun">, now: number, lastRun: number | null) {
  return schedule.everyHours ? nextOpening(now) : nextRun(schedule, now, lastRun);
}
