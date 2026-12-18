import "server-only";
import { createSupabaseAdmin } from "@/lib/supabase/server";
import { ABSENCE_HOURS, ABSENCE_TYPES, DAILY_LIMIT, WEEKLY_LIMIT, entryHours, type Absence, type AbsenceType, type TimeEntry } from "@/lib/hours";
import { addDays, dateRange, isSunday, mondayOf, zagrebDate } from "@/lib/time";

export type Employee = {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  active: boolean;
};

/** Djelatnici (bez admina), abecedno po prezimenu. */
export async function loadEmployees({ includeInactive = false } = {}): Promise<Employee[]> {
  let query = createSupabaseAdmin()
    .from("profiles")
    .select("id, first_name, last_name, email, active")
    .eq("role", "employee")
    .order("last_name")
    .order("first_name");
  if (!includeInactive) query = query.eq("active", true);
  const { data } = await query;
  return (data ?? []) as Employee[];
}

export async function loadEmployee(id: string): Promise<Employee | null> {
  const { data } = await createSupabaseAdmin()
    .from("profiles")
    .select("id, first_name, last_name, email, active")
    .eq("id", id)
    .eq("role", "employee")
    .maybeSingle();
  return data as Employee | null;
}

export function fullName(e: Pick<Employee, "first_name" | "last_name">) {
  return `${e.first_name} ${e.last_name}`;
}

export type DaySummary = {
  date: string;
  /** Nedjelja — subota je radni dan. */
  sunday: boolean;
  holiday: string | null;
  absence: Absence["type"] | null;
  entries: TimeEntry[];
  workedHours: number;
  absenceHours: number;
  totalHours: number;
  notes: string[];
  /** Postoji dolazak bez odlaska. */
  unclosed: boolean;
  /** Više od DAILY_LIMIT sati (rad + oznaka) — Jura provjerava. */
  overLimit: boolean;
};

export type PeriodSummary = {
  days: DaySummary[];
  workedHours: number;
  absenceDays: Record<AbsenceType, number>;
  absenceHours: number;
  totalHours: number;
  /** Broj dana s više od DAILY_LIMIT sati. */
  overLimitDays: number;
};

/** Supabase (PostgREST) vraća najviše 1000 redova po upitu — dohvaćamo u stranicama. */
const PAGE_SIZE = 1000;

async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await page(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/**
 * Dani [from, to] za više djelatnika odjednom — tri upita ukupno, bez obzira na broj djelatnika.
 * Koristi admin klijent — pozivatelj mora prethodno provjeriti ovlasti.
 */
export async function loadDays(userIds: string[], from: string, to: string, now = new Date()): Promise<Map<string, DaySummary[]>> {
  const result = new Map<string, DaySummary[]>();
  if (userIds.length === 0) return result;

  const db = createSupabaseAdmin();
  const [entryRows, absenceRows, holidayRows] = await Promise.all([
    fetchAll<TimeEntry>((a, b) =>
      db.from("time_entries").select("*").in("user_id", userIds).gte("work_date", from).lte("work_date", to)
        .order("start_at").order("id").range(a, b),
    ),
    fetchAll<Absence>((a, b) =>
      db.from("absences").select("*").in("user_id", userIds).gte("date", from).lte("date", to)
        .order("user_id").order("date").range(a, b),
    ),
    fetchAll<{ date: string; name: string }>((a, b) =>
      db.from("holidays").select("*").gte("date", from).lte("date", to).order("date").range(a, b),
    ),
  ]);

  const holidays = new Map(holidayRows.map((h) => [h.date, h.name]));
  const entriesByUser = new Map<string, Map<string, TimeEntry[]>>();
  for (const e of entryRows) {
    const byDate = entriesByUser.get(e.user_id) ?? new Map<string, TimeEntry[]>();
    entriesByUser.set(e.user_id, byDate);
    byDate.set(e.work_date, [...(byDate.get(e.work_date) ?? []), e]);
  }
  const absencesByUser = new Map<string, Map<string, Absence>>();
  for (const a of absenceRows) {
    const byDate = absencesByUser.get(a.user_id) ?? new Map<string, Absence>();
    absencesByUser.set(a.user_id, byDate);
    byDate.set(a.date, a);
  }

  const dates = dateRange(from, to);
  for (const userId of userIds) {
    const entries = entriesByUser.get(userId);
    const absences = absencesByUser.get(userId);
    result.set(
      userId,
      dates.map((date): DaySummary => {
        const dayEntries = entries?.get(date) ?? [];
        const absence = absences?.get(date) ?? null;
        const workedHours = dayEntries.reduce((t, e) => t + (e.end_at ? entryHours(e, now) : 0), 0);
        const absenceHours = absence ? ABSENCE_HOURS : 0;
        const notes = [
          ...(absence?.note ? [absence.note] : []),
          ...dayEntries.flatMap((e) => (e.note ? [e.note] : [])),
        ];
        return {
          date,
          sunday: isSunday(date),
          holiday: holidays.get(date) ?? null,
          absence: absence?.type ?? null,
          entries: dayEntries,
          workedHours,
          absenceHours,
          totalHours: workedHours + absenceHours,
          notes,
          unclosed: dayEntries.some((e) => !e.end_at),
          overLimit: workedHours + absenceHours > DAILY_LIMIT + 1e-9,
        };
      }),
    );
  }
  return result;
}

/** Zbrojevi za već učitane dane (samo dani unutar [from, to]). */
export function summarize(allDays: DaySummary[], from: string, to: string): PeriodSummary {
  const days = allDays.filter((d) => d.date >= from && d.date <= to);
  const sum = (f: (d: DaySummary) => number) => days.reduce((t, d) => t + f(d), 0);
  return {
    days,
    workedHours: sum((d) => d.workedHours),
    absenceDays: Object.fromEntries(
      ABSENCE_TYPES.map((type) => [type, days.filter((d) => d.absence === type).length]),
    ) as Record<AbsenceType, number>,
    absenceHours: sum((d) => d.absenceHours),
    totalHours: sum((d) => d.totalHours),
    overLimitDays: days.filter((d) => d.overLimit).length,
  };
}

/**
 * Dnevni pregled jednog djelatnika za razdoblje [from, to].
 * Koristi admin klijent — pozivatelj mora prethodno provjeriti ovlasti.
 */
export async function loadPeriod(userId: string, from: string, to: string, now = new Date()): Promise<PeriodSummary> {
  const days = await loadDays([userId], from, to, now);
  return summarize(days.get(userId)!, from, to);
}

export type WeekSummary = {
  /** Ponedjeljak. */
  start: string;
  /** Nedjelja. */
  end: string;
  hours: number;
  overLimit: boolean;
};

/** Tjedni zbrojevi (pon–ned) od ponedjeljka tjedna `from` do tjedna `to`, iz već učitanih dana. */
export function groupWeeks(days: DaySummary[], from: string, to: string): WeekSummary[] {
  const weeks: WeekSummary[] = [];
  for (let monday = mondayOf(from); monday <= to; monday = addDays(monday, 7)) {
    const end = addDays(monday, 6);
    const hours = days.filter((d) => d.date >= monday && d.date <= end).reduce((t, d) => t + d.totalHours, 0);
    weeks.push({ start: monday, end, hours, overLimit: hours > WEEKLY_LIMIT + 1e-9 });
  }
  return weeks;
}

/** Kraj raspona za tjedne zbrojeve: nedjelja tjedna `to`, ali ne poslije danas. */
function weeksEnd(to: string, now: Date): string {
  const today = zagrebDate(now);
  const sunday = addDays(mondayOf(to), 6);
  return sunday < today ? sunday : today;
}

/**
 * Pregled razdoblja [from, to] i tjedni zbrojevi (pon–ned) za sve tjedne koji ga dodiruju,
 * za više djelatnika odjednom — tri upita ukupno.
 * Tjedni se uvijek računaju cijeli, i kad razdoblje počinje usred tjedna.
 */
export async function loadPeriodsWithWeeks(
  userIds: string[],
  from: string,
  to: string,
  now = new Date(),
): Promise<Map<string, { summary: PeriodSummary; weeks: WeekSummary[] }>> {
  const wStart = mondayOf(from);
  const wEnd = weeksEnd(to, now);
  const rangeEnd = to > wEnd ? to : wEnd;
  const days = await loadDays(userIds, wStart, rangeEnd, now);
  return new Map(
    userIds.map((id) => {
      const all = days.get(id)!;
      return [id, { summary: summarize(all, from, to), weeks: groupWeeks(summarize(all, wStart, wEnd).days, from, to) }];
    }),
  );
}

/** Jedan djelatnik — vidi `loadPeriodsWithWeeks`. */
export async function loadPeriodWithWeeks(userId: string, from: string, to: string, now = new Date()) {
  return (await loadPeriodsWithWeeks([userId], from, to, now)).get(userId)!;
}
