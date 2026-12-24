export const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfLocalDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export function startOfLocalMonth(ts: number): number {
  const d = new Date(ts);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function startOfLocalPreviousMonth(ts: number): number {
  const d = new Date(ts);
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Reporting week starts Monday local time (Sunday belongs to previous Monday).
 */
export function startOfLocalMondayWeek(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d.getTime();
}

/**
 * Shift instant to IST (+5:30), take UTC midnight, step back to cycleStartDay (0=Sun..6=Sat),
 * then shift back by -5:30.
 */
export function startOfIstPersonalCycle(ts: number, cycleStartDay: number): number {
  const validDay = ((Math.trunc(cycleStartDay) % 7) + 7) % 7;
  const ist = new Date(ts + IST_OFFSET_MS);
  const istMidnightUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  const currentDay = new Date(istMidnightUtc).getUTCDay();
  const daysBack = (currentDay - validDay + 7) % 7;
  const cycleStartIst = istMidnightUtc - daysBack * MS_PER_DAY;
  return cycleStartIst - IST_OFFSET_MS;
}

export function getIsoWeekLabel(ts: number): string {
  const d = new Date(ts);
  const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / MS_PER_DAY + 1) / 7);
  return `${utc.getUTCFullYear()}-${String(weekNo).padStart(2, "0")}`;
}

export function toDateInputValue(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Strict YYYY-MM-DD parse that rejects rolled-over dates (e.g., 2025-02-30).
 */
export function parseStrictYmd(value: string): { year: number; month: number; day: number; startMs: number; endMs: number } | null {
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  const end = new Date(year, month - 1, day, 23, 59, 59, 999);
  return { year, month, day, startMs: d.getTime(), endMs: end.getTime() };
}

/**
 * Strict DD/MM/YYYY parse (used in History screen, PRD §13.8).
 */
export function parseStrictDmy(value: string): { startMs: number; endMs: number; ymd: string } | null {
  const trimmed = value.trim();
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  const end = new Date(year, month - 1, day, 23, 59, 59, 999);
  const ymd = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { startMs: d.getTime(), endMs: end.getTime(), ymd };
}

export function formatDmy(ts: number): string {
  const d = new Date(ts);
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}

export function formatPersonalCycleLabel(cycleStartMs: number): string {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });
  const endMs = cycleStartMs + 6 * MS_PER_DAY;
  return `${fmt.format(new Date(cycleStartMs))} – ${fmt.format(new Date(endMs))}`;
}

export function formatDateTime(ts: number): string {
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ts));
}

export function formatShortDate(ts: number): string {
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(ts));
}

export function isSameLocalDay(a: number, b: number): boolean {
  return startOfLocalDay(a) === startOfLocalDay(b);
}

export function getGreetingKey(date = new Date()): "morning" | "afternoon" | "evening" {
  const hour = date.getHours();
  if (hour < 12) return "morning";
  if (hour < 17) return "afternoon";
  return "evening";
}

export function getLocalWeekdayName(ts: number): string {
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return names[new Date(ts).getDay()];
}
