import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { expectedAura, type CompletionAction } from "@/lib/aura";
import {
  addDaysToKey,
  dateKeyInTimeZone,
  dateKeyToDate,
  DAY_KEYS,
  getTodayDateKey,
  weekdayKeyOfDateKey,
} from "@/lib/date";
import { HABIT_TEMPLATES, createMonthlyForm, dayRate, getRandomCompletion } from "@/lib/demo-history";
import { lockHabitTitles } from "@/lib/habits";
import { prisma } from "@/lib/prisma";

const MINUTE = 60 * 1000;
const GUEST_LIFETIME = 10 * MINUTE;
const MAX_ACTIVE_GUESTS = 10;
// Start habits at different times so the workspace feels built up over time.
type DemoHabit = (typeof HABIT_TEMPLATES)[number] & {
  historyDays: number;
  streakDays: number;
};

const DEMO_HABITS: DemoHabit[] = [
  { ...HABIT_TEMPLATES[0], historyDays: 365, streakDays: 7 },
  { ...HABIT_TEMPLATES[1], historyDays: 365, streakDays: 10 },
  { ...HABIT_TEMPLATES[2], historyDays: 330, streakDays: 0 },
  { ...HABIT_TEMPLATES[3], historyDays: 300, streakDays: 0 },
  { ...HABIT_TEMPLATES[4], historyDays: 280, streakDays: 0 },
  { ...HABIT_TEMPLATES[5], historyDays: 240, streakDays: 5 },
  { title: "Stretch Before Work", days: HABIT_TEMPLATES[0].days, completionRate: 0.55, historyDays: 200, streakDays: 0 },
  { title: "Write in a Journal", days: DAY_KEYS, completionRate: 0.55, historyDays: 180, streakDays: 0 },
  { title: "Prep Lunches", days: ["SUN"], completionRate: 0.65, historyDays: 260, streakDays: 0 },
  { title: "Plan the Week", days: ["MON"], completionRate: 0.65, historyDays: 220, streakDays: 0 },
];

export const GUEST_BUSY = "GuestDemoBusy";

// A year of history is ~2,000 rows and the database is a network hop away.
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 20_000 };

function demoData(timeZone: string, now: Date) {
  const today = getTodayDateKey(timeZone, now);
  let completed = 0;
  let skipped = 0;
  const monthlyForm = createMonthlyForm();
  const habitRows: { id: string; title: string; days: (typeof DAY_KEYS)[number][]; createdAt: Date }[] = [];
  const completionRows: { habitId: string; dateKey: string; action: CompletionAction }[] = [];
  for (const { title, days, completionRate, historyDays, streakDays } of DEMO_HABITS) {
    const firstDay = addDaysToKey(today, -historyDays);
    const createdAt = dateKeyToDate(addDaysToKey(firstDay, -1));
    while (dateKeyInTimeZone(createdAt, timeZone) < firstDay) {
      createdAt.setUTCHours(createdAt.getUTCHours() + 1);
    }

    const habitId = randomUUID();
    habitRows.push({ id: habitId, title, days, createdAt });
    for (let offset = historyDays; offset > 0; offset--) {
      const dateKey = addDaysToKey(today, -offset);
      if (!days.includes(weekdayKeyOfDateKey(dateKey))) continue;

      const action = offset <= streakDays || offset === historyDays
        ? "COMPLETED"
        : getRandomCompletion(dayRate(completionRate, monthlyForm(dateKey)), 0.1);
      if (!action) continue;
      if (action === "COMPLETED") completed++;
      else skipped++;
      completionRows.push({ habitId, dateKey, action });
    }
  }
  return { auraPoints: expectedAura(completed, skipped), habitRows, completionRows };
}

type DemoData = ReturnType<typeof demoData>;

// Two bulk inserts instead of one query per habit: far fewer round trips.
async function writeDemoHabits(tx: Prisma.TransactionClient, userId: string, data: DemoData) {
  await tx.habit.createMany({ data: data.habitRows.map((habit) => ({ ...habit, userId })) });
  await tx.habitCompletion.createMany({ data: data.completionRows });
}

export async function createGuest(timeZone: string) {
  return prisma.$transaction(async (tx) => {
    // Keep the cap exact when requests land on different instances.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('guest-demo-creation', 0))`;
    const now = new Date();
    await removeExpiredGuests(tx, now);
    const active = await tx.user.count({ where: { isGuest: true, guestExpiresAt: { gt: now } } });
    if (active >= MAX_ACTIVE_GUESTS) throw new Error(GUEST_BUSY);

    const guestExpiresAt = new Date(now.getTime() + GUEST_LIFETIME);
    const data = demoData(timeZone, now);
    const user = await tx.user.create({
      data: { name: "Guest", isGuest: true, guestExpiresAt, auraPoints: data.auraPoints },
    });
    await writeDemoHabits(tx, user.id, data);
    return user;
  }, TRANSACTION_OPTIONS);
}

/** Deletes a guest and all of its data. Never touches regular accounts. */
export async function deleteGuest(userId: string) {
  await prisma.user.deleteMany({ where: { id: userId, isGuest: true } });
}

async function removeExpiredGuests(tx: Prisma.TransactionClient, now: Date) {
  const expired = await tx.user.findMany({
    where: { isGuest: true, guestExpiresAt: { lte: now } },
    orderBy: { guestExpiresAt: "asc" },
    take: 100,
    select: { id: true },
  });
  if (expired.length > 0) {
    await tx.user.deleteMany({ where: { id: { in: expired.map(({ id }) => id) } } });
  }
}

export async function resetGuest(userId: string, timeZone: string) {
  return prisma.$transaction(async (tx) => {
    await lockHabitTitles(tx, userId);
    const now = new Date();
    const guest = await tx.user.findFirst({
      where: { id: userId, isGuest: true, guestExpiresAt: { gt: now } },
      select: { id: true },
    });
    if (!guest) return false;

    await tx.habit.deleteMany({ where: { userId } });
    const data = demoData(timeZone, now);
    await tx.user.update({ where: { id: userId }, data: { auraPoints: data.auraPoints } });
    await writeDemoHabits(tx, userId, data);
    return true;
  }, TRANSACTION_OPTIONS);
}
