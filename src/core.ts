import type { CalendarEvent, CalendarFormats } from "./types";

export const DAY_MS = 86_400_000;
export const HOURS = 24;
export const DAY_MINUTES = HOURS * 60;
export const MINUTE_MS = 60_000;
export const POINT_MINUTES = 15;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const INSTANT_RE =
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function civilDate(year: number, month: number, day: number): Date {
    const date = new Date(2000, 0, 1, 12);
    date.setFullYear(year, month, day);
    return date;
}

export function dateKey(date: Date): string {
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

export function todayKey(): string {
    return dateKey(new Date());
}

export function isoWeekNumber(date: Date): number {
    const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const day = (target.getUTCDay() + 6) % 7;
    target.setUTCDate(target.getUTCDate() - day + 3);

    const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
    const firstDay = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3);

    return 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * DAY_MS));
}

export function parseDay(value: string | null | undefined): Date | null {
    if (typeof value !== "string" || !DAY_RE.test(value)) return null;
    const [year, month, day] = value.split("-").map(Number);
    if (year === undefined || month === undefined || day === undefined) return null;
    const date = civilDate(year, month - 1, day);
    return year > 0 && dateKey(date) === value ? date : null;
}

export function addDays(date: Date, amount: number): Date {
    return civilDate(date.getFullYear(), date.getMonth(), date.getDate() + amount);
}

export function addMonths(date: Date, amount: number): Date {
    const year = date.getFullYear();
    const month = date.getMonth() + amount;
    const last = civilDate(year, month + 1, 0).getDate();
    return civilDate(year, month, Math.min(date.getDate(), last));
}

export function dayIndex(date: Date): number {
    const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.round((utc - Date.UTC(1970, 0, 1)) / DAY_MS);
}

export function midnight(date: Date): number {
    const copy = new Date(date);
    return copy.setHours(0, 0, 0, 0);
}

export function parseInstant(value: string): number {
    if (typeof value !== "string" || !INSTANT_RE.test(value)) {
        throw new TypeError("Укажите время в ISO 8601 с Z или смещением, например +03:00.");
    }

    const ms = Date.parse(value);
    const day = new Date(`${value.slice(0, 10)}T00:00:00Z`);

    if (
        !Number.isFinite(ms) ||
        !Number.isFinite(day.getTime()) ||
        day.toISOString().slice(0, 10) !== value.slice(0, 10)
    ) {
        throw new RangeError(`Некорректная дата события: ${value}`);
    }

    return ms;
}

export interface EventRecord {
    value: CalendarEvent;
    startMs: number;
    endMs: number | null;
}

export function normalizeEvent(value: Partial<CalendarEvent> | null | undefined): EventRecord {
    const { id, title, start, end = null, resourceId = null } = value ?? {};

    if (typeof id !== "string" || !id.trim() || typeof title !== "string" || !title.trim()) {
        throw new TypeError("У события должны быть непустые строковые id и title.");
    }

    if (resourceId !== null && (typeof resourceId !== "string" || !resourceId.trim())) {
        throw new TypeError("resourceId должен быть непустой строкой или null.");
    }

    const allDay = typeof start === "string" && DAY_RE.test(start);
    let startMs: number;
    let endMs: number | null;

    if (allDay) {
        const first = parseDay(start);
        const last = end === null && first ? addDays(first, 1) : parseDay(end);
        if (!first || !last) {
            throw new RangeError("Для события на весь день нужны даты YYYY-MM-DD.");
        }
        startMs = midnight(first);
        endMs = midnight(last);
    } else {
        if (typeof start !== "string") {
            throw new TypeError("У события должно быть начало: дата или ISO 8601.");
        }
        startMs = parseInstant(start);
        endMs = end === null ? null : parseInstant(end);
    }

    if (endMs !== null && endMs <= startMs) {
        throw new RangeError("Конец события должен быть позже начала.");
    }

    return {
        value: {
            id,
            title,
            start,
            end,
            allDay,
            ...(resourceId === null ? {} : { resourceId }),
        },
        startMs,
        endMs,
    };
}

export function wallMinute(ms: number): number {
    const time = new Date(ms);
    return (
        time.getHours() * 60 +
        time.getMinutes() +
        (time.getSeconds() * 1000 + time.getMilliseconds()) / MINUTE_MS
    );
}

export interface TimelineInterval {
    record: EventRecord;
    start: number;
    end: number;
}

export function timelineInterval(record: EventRecord, from: number, to: number): TimelineInterval {
    const start = wallMinute(Math.max(from, record.startMs));
    const end =
        record.endMs === null
            ? start + POINT_MINUTES
            : record.endMs >= to
              ? DAY_MINUTES
              : wallMinute(record.endMs);
    const fallback =
        record.endMs === null
            ? POINT_MINUTES
            : (Math.min(to, record.endMs) - Math.max(from, record.startMs)) / MINUTE_MS;
    return { record, start, end: Math.min(DAY_MINUTES, end > start ? end : start + fallback) };
}

export interface IntervalGroup {
    items: Array<TimelineInterval & { lane: number }>;
    ends: number[];
}

export function packIntervals(intervals: TimelineInterval[]): IntervalGroup[] {
    const groups: IntervalGroup[] = [];
    let group: IntervalGroup | undefined;
    let groupEnd = -1;
    for (const interval of intervals.sort((a, b) => a.start - b.start || b.end - a.end)) {
        if (!group || interval.start >= groupEnd) {
            group = { items: [], ends: [] };
            groups.push(group);
            groupEnd = -1;
        }
        let lane = group.ends.findIndex((end) => end <= interval.start);
        if (lane < 0) lane = group.ends.length;
        group.ends[lane] = interval.end;
        group.items.push({ ...interval, lane });
        groupEnd = Math.max(groupEnd, interval.end);
    }
    return groups;
}

export function eventTimeLabel(
    { value, startMs, endMs }: EventRecord,
    from: number,
    to: number,
    time: (ms: number) => string
): string {
    if (value.allDay || (startMs < from && endMs !== null && endMs >= to)) return "Весь день";
    if (endMs === null) return time(startMs);
    if (startMs < from) return `До ${time(endMs)}`;
    if (endMs >= to) return `С ${time(startMs)}`;
    return `${time(startMs)}–${time(endMs)}`;
}

export function createFormatters(locale: string): CalendarFormats {
    let name = locale || "ru-RU";
    try {
        Intl.getCanonicalLocales(name);
    } catch {
        name = "ru-RU";
    }

    const format = (options: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(name, { calendar: "gregory", ...options });

    return {
        full: format({ dateStyle: "full" }),
        short: format({ weekday: "short", day: "numeric", month: "short" }),
        weekday: format({ weekday: "short" }),
        month: format({ month: "long", year: "numeric" }),
        range: format({ day: "numeric", month: "short", year: "numeric" }),
        time: format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
        hour: format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" }),
    };
}
