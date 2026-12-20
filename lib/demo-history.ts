import type { DayKey } from "./date";

export const HABIT_TEMPLATES: { title: string; days: DayKey[]; completionRate: number }[] = [
  { title: "Morning Workout", days: ["MON", "TUE", "WED", "THU", "FRI"], completionRate: 0.8 },
  { title: "Read 30 mins", days: ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"], completionRate: 0.9 },
  { title: "Meditate", days: ["SAT", "SUN"], completionRate: 0.5 },
  { title: "Evening Walk", days: ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"], completionRate: 0.7 },
  { title: "No Screens Before Bed", days: ["MON", "WED", "FRI"], completionRate: 0.6 },
  { title: "Drink 2L Water", days: ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"], completionRate: 0.75 },
];

export function getRandomCompletion(
  rate: number,
  skipRate = 0.2,
): "COMPLETED" | "SKIPPED" | null {
  const rand = Math.random();
  if (rand < rate) {
    return "COMPLETED";
  } else if (rand < rate + skipRate) {
    return "SKIPPED";
  }
  return null;
}

const FORM_LEVELS = [0.2, 0.35, 0.5, 0.7, 0.9, 1.05, 1.15];

/**
 * One person's "form" over the year: every month gets its own multiplier, so
 * some months are very consistent and others patchy. Months tend to continue
 * the previous mood a little, like real life.
 */
export function createMonthlyForm() {
  const byMonth = new Map<string, number>();
  let previous = FORM_LEVELS[Math.floor(Math.random() * FORM_LEVELS.length)];
  return (dateKey: string): number => {
    const month = dateKey.slice(0, 7);
    let level = byMonth.get(month);
    if (level === undefined) {
      level = Math.random() < 0.35
        ? previous
        : FORM_LEVELS[Math.floor(Math.random() * FORM_LEVELS.length)];
      byMonth.set(month, level);
      previous = level;
    }
    return level;
  };
}

/** Rate for one day: the habit's base rate scaled by this month's form. */
export function dayRate(base: number, form: number): number {
  const noise = 0.85 + Math.random() * 0.3;
  return Math.min(0.97, Math.max(0.03, base * form * noise));
}
