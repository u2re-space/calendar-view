// <schedule-calendar> — a dependency-free calendar web component.
//
// The component renders inside its own shadow root and ships its stylesheet
// with the bundle, so it can be dropped into any page with a single tag:
//
//   <schedule-calendar view="month" locale="ru-RU"></schedule-calendar>
//
// Events are set through the `events` property:
//
//   calendar.resources = [{ id, title }]; // optional staff rows for day view
//   calendar.events = [{ id, title, start, end, resourceId }];
//
// `start`/`end` are either a calendar date (YYYY-MM-DD, all-day event) or an
// ISO 8601 instant with Z or a numeric offset. The component renders a day,
// week or month view.
//
// The grid of the views is built by hand: the cells are placed in a grid
// with explicit rows and columns, so the drawing follows the measurements of
// the container. The state of the calendar is reactive, so a change of the
// date or of the mode redraws the grid, and the toolbar follows the state.

import { createRenderEffect, onCleanup } from 'solid-js';
import sheet from './calendar.scss?inline';
import { sharedStyles } from '../../core/styles.js';
import { signal } from '../../core/state.js';
import { todayKey } from '../../core/clock.js';
import { AppointmentList } from '../appointments/appointment-list.js';
import { SolidElement, define } from '../../core/component.js';
import type {
    Appointment,
    CalendarEvent,
    CalendarMode,
    CalendarResource,
    CalendarView,
} from '../../types/models.js';

const VIEWS: readonly CalendarView[] = ['day', 'week', 'month'];

// The modes of the calendar: the three views of the grid and the list of the
// records, which is the fourth tab of the toolbar.
const MODES: readonly CalendarMode[] = ['day', 'week', 'month', 'bookings'];

const HOURS = 24;
const DAY_MINUTES = HOURS * 60;
const MINUTE_MS = 60_000;
const POINT_MINUTES = 15;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_RE =
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

// Сколько дней помещается в недельный режим: минимум два, максимум две недели.
const RANGE_MIN = 2;
const RANGE_MAX = 14;
// Пороги ширины контейнера (rem) повторяют container queries из calendar.scss.
const RANGE_BREAKPOINT = 36;
const RANGE_BREAKPOINT_LARGE = 64;
// Сколько периодов (недель/дней) рисуется вокруг текущего.
const PERIODS = 3;
const DAY_MS = 86_400_000;

const NAV_LABELS: Record<CalendarView, readonly [string, string]> = {
    day: ['Предыдущий день', 'Следующий день'],
    week: ['Предыдущая неделя', 'Следующая неделя'],
    month: ['Предыдущий месяц', 'Следующий месяц'],
};

/** The stylesheet is shared by every instance on the page. */
const styles = sharedStyles(sheet);

// Для навигации используем локальные календарные даты, а не интервалы по 24 часа.
function civilDate(year: number, month: number, day: number): Date {
    const date = new Date(2000, 0, 1, 12);
    date.setFullYear(year, month, day);
    return date;
}

function dateKey(date: Date): string {
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function isoWeekNumber(date: Date): number {
    const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const day = (target.getUTCDay() + 6) % 7;
    target.setUTCDate(target.getUTCDate() - day + 3);

    const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
    const firstDay = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3);

    return 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000));
}

function parseDay(value: string | null | undefined): Date | null {
    if (typeof value !== 'string' || !DAY_RE.test(value)) return null;
    const [year, month, day] = value.split('-').map(Number);
    if (year === undefined || month === undefined || day === undefined) return null;
    const date = civilDate(year, month - 1, day);
    return year > 0 && dateKey(date) === value ? date : null;
}

function addDays(date: Date, amount: number): Date {
    return civilDate(date.getFullYear(), date.getMonth(), date.getDate() + amount);
}

// Сдвиг на месяцы с обрезкой по длине месяца.
function addMonths(date: Date, amount: number): Date {
    const year = date.getFullYear();
    const month = date.getMonth() + amount;
    const last = civilDate(year, month + 1, 0).getDate();
    return civilDate(year, month, Math.min(date.getDate(), last));
}

// Порядковый номер дня: считается по календарным датам, без учёта часовых поясов.
function dayIndex(date: Date): number {
    const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.round((utc - Date.UTC(1970, 0, 1)) / DAY_MS);
}

function midnight(date: Date): number {
    const copy = new Date(date);
    return copy.setHours(0, 0, 0, 0);
}

function parseInstant(value: string): number {
    if (typeof value !== 'string' || !INSTANT_RE.test(value)) {
        throw new TypeError('Укажите время в ISO 8601 с Z или смещением, например +03:00.');
    }

    const ms = Date.parse(value);
    const day = new Date(`${value.slice(0, 10)}T00:00:00Z`);

    if (!Number.isFinite(ms) || !Number.isFinite(day.getTime()) ||
        day.toISOString().slice(0, 10) !== value.slice(0, 10)) {
        throw new RangeError(`Некорректная дата события: ${value}`);
    }

    return ms;
}

/** A normalized event: its value and the moments it starts and ends at. */
interface EventRecord {
    value: CalendarEvent;
    startMs: number;
    endMs: number | null;
}

function normalizeEvent(value: Partial<CalendarEvent> | null | undefined): EventRecord {
    const { id, title, start, end = null, resourceId = null } = value ?? {};

    if (typeof id !== 'string' || !id.trim() ||
        typeof title !== 'string' || !title.trim()) {
        throw new TypeError('У события должны быть непустые строковые id и title.');
    }

    if (resourceId !== null && (typeof resourceId !== 'string' || !resourceId.trim())) {
        throw new TypeError('resourceId должен быть непустой строкой или null.');
    }

    const allDay = typeof start === 'string' && DAY_RE.test(start);
    let startMs: number;
    let endMs: number | null;

    if (allDay) {
        const first = parseDay(start);
        const last = end === null && first ? addDays(first, 1) : parseDay(end);
        if (!first || !last) {
            throw new RangeError('Для события на весь день нужны даты YYYY-MM-DD.');
        }
        startMs = midnight(first);
        endMs = midnight(last);
    } else {
        if (typeof start !== 'string') {
            throw new TypeError('У события должно быть начало: дата или ISO 8601.');
        }
        startMs = parseInstant(start);
        endMs = end === null ? null : parseInstant(end);
    }

    if (endMs !== null && endMs <= startMs) {
        throw new RangeError('Конец события должен быть позже начала.');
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

function node<T extends HTMLElement = HTMLElement>(
    tag: string,
    className: string,
    text?: string,
    part: string | null = className,
): T {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (part) element.setAttribute('part', part);
    if (text !== undefined) element.textContent = text;
    return element as T;
}

function wallMinute(ms: number): number {
    const time = new Date(ms);
    return time.getHours() * 60 + time.getMinutes() +
        (time.getSeconds() * 1000 + time.getMilliseconds()) / MINUTE_MS;
}

/** An event on the timeline: where it starts and ends in wall-clock minutes. */
interface TimelineInterval {
    record: EventRecord;
    start: number;
    end: number;
}

function timelineInterval(record: EventRecord, from: number, to: number): TimelineInterval {
    const start = wallMinute(Math.max(from, record.startMs));
    const end = record.endMs === null ? start + POINT_MINUTES
        : record.endMs >= to ? DAY_MINUTES : wallMinute(record.endMs);
    // A 24-hour wall-clock axis cannot show the repeated DST hour twice.
    const fallback = record.endMs === null ? POINT_MINUTES
        : (Math.min(to, record.endMs) - Math.max(from, record.startMs)) / MINUTE_MS;
    return { record, start, end: Math.min(DAY_MINUTES, end > start ? end : start + fallback) };
}

/** A lane of the timeline: the events that do not overlap each other. */
interface IntervalGroup {
    items: Array<TimelineInterval & { lane: number }>;
    ends: number[];
}

// One lane per simultaneous interval; touching endpoints can share a lane.
function packIntervals(intervals: TimelineInterval[]): IntervalGroup[] {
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

function timelineCell(className: string, row: string, column: string, text?: string): HTMLElement {
    const cell = node('div', className, text);
    // With absolute positioning, an auto end edge is the grid's padding edge.
    cell.style.gridRow = row.includes('/') ? row : `${row} / span 1`;
    cell.style.gridColumn = column.includes('/') ? column : `${column} / span 1`;
    return cell;
}

// Оси привязки: в недельном режиме срабатывают обе, в дневном — только та,
// по которой идёт время (часы), чтобы привязка не конфликтовала с днями.
// Современные браузеры рисуют линии сетки правилами — тогда подложки
// на каждую строку и столбец не нужны.
const GRID_RULES = typeof CSS !== 'undefined' &&
    CSS.supports?.('(row-rule: 1px solid currentColor)') &&
    CSS.supports?.('(column-rule-visibility-items: all)');

function decorateTimeline(
    grid: HTMLElement,
    rows: number,
    columns: number,
    axes = { rows: true, columns: true },
): void {
    const decor = document.createDocumentFragment();
    for (let row = 2; row <= rows; row++) {
        if (axes.rows) {
            const anchor = timelineCell('timeline-snap timeline-snap--row', String(row), '1 / -1');
            anchor.setAttribute('aria-hidden', 'true');
            decor.append(anchor);
        }
        if (!GRID_RULES) {
            for (let column = 2; column <= columns; column++) {
                const slot = timelineCell('timeline-slot', String(row), String(column));
                slot.setAttribute('aria-hidden', 'true');
                decor.append(slot);
            }
        }
    }
    if (axes.columns) {
        for (let column = 2; column <= columns; column++) {
            const anchor = timelineCell('timeline-snap timeline-snap--column', `1 / ${rows + 1}`, String(column));
            anchor.setAttribute('aria-hidden', 'true');
            decor.append(anchor);
        }
    }
    grid.prepend(decor);
}

function positionInterval(card: HTMLElement, start: number, end: number): void {
    card.style.setProperty('--tl-start', String(start / 60));
    card.style.setProperty('--tl-duration', String((end - start) / 60));
}

function eventTimeLabel(
    { value, startMs, endMs }: EventRecord,
    from: number,
    to: number,
    time: (ms: number) => string,
): string {
    if (value.allDay || (startMs < from && endMs !== null && endMs >= to)) return 'Весь день';
    if (endMs === null) return time(startMs);
    if (startMs < from) return `До ${time(endMs)}`;
    if (endMs >= to) return `С ${time(startMs)}`;
    return `${time(startMs)}–${time(endMs)}`;
}

/** The formatters of the calendar: one locale, several formats. */
interface CalendarFormats {
    full: Intl.DateTimeFormat;
    short: Intl.DateTimeFormat;
    weekday: Intl.DateTimeFormat;
    month: Intl.DateTimeFormat;
    range: Intl.DateTimeFormat;
    time: Intl.DateTimeFormat;
    hour: Intl.DateTimeFormat;
}

/** The events of a day: the records that overlap it. */
type EventsOn = (date: Date) => EventRecord[];

/** A week of the month view: its key and the offset of its top. */
interface MonthRow {
    week: string;
    top: number;
}

/** The week the month view holds on top, and the offset inside it. */
interface MonthRef {
    week: string;
    offset: number;
}

/**
 * The state the grid of the calendar is drawn from.
 *
 * The state is read once, in the compute phase of the effect that draws the
 * grid, and then travels through the drawing as a plain value: a read in the
 * effect phase would not be tracked, so the grid would not follow the state.
 */
interface CalendarState {
    date: string;
    mode: CalendarMode;
    view: CalendarView;
    weekStart: number;
    locale: string;
    records: Map<string, EventRecord>;
    resources: Map<string, string>;
    weekRange: number;
    rangeTouched: boolean;
    /**
     * The key of the current day.
     *
     * Он читается в **вычисляющей** фазе эффекта: чтение в фазе
     * эффекта не отслеживается, и Solid об этом предупреждает. Поэтому
     * «сегодня» едет в состояние и дальше только передаётся.
     */
    today: string;
}

/** The properties of the calendar. */
interface CalendarProps extends Record<string, unknown> {    /** The records of the calendar. */
    events: CalendarEvent[];
    /** The staff members of the day view. */
    resources: CalendarResource[];
    /** The records the list of the bookings shows. */
    appointments: Appointment[];
    /** The date the calendar shows. */
    date: string;
    /** The mode of the calendar. */
    mode: CalendarMode;
    /** The view of the grid. */
    view: CalendarView;
    /** The first day of the week. */
    weekStart: number;
    /** The locale of the dates. */
    locale: string;
    /** Called when the user picks an event. */
    onEventClick: (event: CalendarEvent, date: string | undefined) => void;
    /** Called when the user picks an action of the list of the bookings. */
    onAppointmentAction: (action: string, detail: { id?: string; client?: string }) => void;
    /** Called when the date of the calendar changes. */
    onDateChange: (date: string) => void;
    /** Called when the user closes the calendar. */
    onClose: () => void;
    /** Called when the user asks for the full screen of the calendar. */
    onMaximize: (maximized: boolean) => void;
}

export class ScheduleCalendar extends SolidElement<CalendarProps> {
    /** The container of the grid. */
    #body!: HTMLElement;

    /** The title of the period. */
    #period!: HTMLElement;

    /** The field of the date. */
    #picker!: HTMLInputElement;

    /** The container of the list of the bookings. */
    #bookings!: HTMLElement;

    /** The list of the bookings: the fourth mode of the calendar. */
    #bookingsList!: AppointmentList;

    /** The records that arrived before the list of the bookings existed. */
    #pendingBookings: Appointment[] = [];

    /** The date the grid was drawn for: the page follows it. */
    #rendered = '';

    /** How many records the list of the bookings already shows. */
    #listed = 0;

    /** The state the grid is drawn from. */
    #state: CalendarState = {
        date: dateKey(new Date()),
        mode: 'month',
        view: 'month',
        weekStart: 1,
        locale: 'ru-RU',
        records: new Map(),
        resources: new Map(),
        weekRange: 0,
        rangeTouched: false,
        today: dateKey(new Date()),
    };

    /**
     * Reads a property of the calendar.
     *
     * The grid is drawn in the effect phase of the effect that follows the
     * state, and a read there would not be tracked. The state the grid was
     * drawn from is kept on the element, so the drawing reads it from there
     * instead of from the signals.
     */
    protected override read<K extends keyof CalendarProps>(key: K): CalendarProps[K] {
        if (this.#drawing) {
            const state = this.#state as unknown as Record<string, unknown>;
            if (key in state) return state[key as string] as CalendarProps[K];
        }

        return super.read(key);
    }

    /** Whether the grid is being drawn at the moment. */
    #drawing = false;

    /** The records of the calendar. */
    #records = signal<Map<string, EventRecord>>(new Map());

    /** The staff members of the day view. */
    #resources = signal<Map<string, string>>(new Map());

    /** Сколько дней показывает недельный режим; 0 — значение по ширине контейнера. */
    #weekRange = signal(0);

    /** Пользователь двигал ползунок — значение по ширине больше не применяется. */
    #rangeTouched = signal(false);

    /** Смещение прокрутки относительно текущего периода (дни недели / пиксели). */
    #weekOffset = 0;

    /** Смещение прокрутки дневного режима. */
    #dayOffset = 0;

    /** Верхняя видимая неделя и смещение внутри неё, в пикселях. */
    #monthRef: MonthRef | null = null;

    #monthTop = 0;

    #monthCenter = '';

    /** Текущий скроллер и сетка недельного режима — нужны для точных измерений. */
    #viewport: HTMLElement | null = null;

    #weekGrid: HTMLElement | null = null;

    /** Ползунок длительности недели. */
    #rangeInput!: HTMLInputElement;

    #rangeOutput!: HTMLOutputElement;


    #resizeObserver: ResizeObserver | null = null;

    // Блокировка сдвига периода на время перерисовки.
    #locked = false;

    // Перерисовка сетки: скролл, вызванный ею, не должен менять фокус.
    #settling = false;

    #settleTimer: ReturnType<typeof setTimeout> = 0;

    #lockTimer: ReturnType<typeof setTimeout> = 0;

    // Шаг прокрутки недельного режима: ширина колонки дня вместе с зазором.
    #stride = 0;

    // Длина недели, применённая при последней отрисовке.
    #appliedRange = 0;

    constructor() {
        super();

        styles(this.shadowRoot!);
    }

    protected override defaults(): CalendarProps {
        return {
            events: [],
            resources: [],
            appointments: [],
            date: dateKey(new Date()),
            mode: 'month',
            view: 'month',
            weekStart: 1,
            locale: 'ru-RU',
            onEventClick: () => {},
            onAppointmentAction: () => {},
            onDateChange: () => {},
            onClose: () => {},
            onMaximize: () => {},
        };
    }

    protected override fromMarkup(): Partial<CalendarProps> {
        // The attributes of the markup arrive before the element is upgraded,
        // so they become the initial state of the calendar.
        const markup: Partial<CalendarProps> = {};

        const view = this.getAttribute('view');
        if (view && VIEWS.includes(view as CalendarView)) markup.view = view as CalendarView;

        const mode = this.getAttribute('mode');
        if (mode && MODES.includes(mode as CalendarMode)) markup.mode = mode as CalendarMode;

        const date = this.getAttribute('date');
        if (date && parseDay(date)) markup.date = date;

        const weekStart = this.getAttribute('week-start');
        if (weekStart && /^[0-6]$/.test(weekStart)) markup.weekStart = Number(weekStart);

        const locale = this.getAttribute('locale');
        if (locale) markup.locale = locale;

        return markup;
    }

    protected override setup(): void {
        // The grid is redrawn when the state of the calendar changes. The
        // redraw happens in the render phase, so the DOM is up to date when
        // the grid is measured.
        //
        // The compute phase reads the state the grid depends on, and the
        // effect phase draws: a read in the effect phase would not be
        // tracked, so the grid would not follow the state.
        createRenderEffect(
            () => {
                // The state the grid depends on.
                const state: CalendarState = {
                    date: this.read('date'),
                    mode: this.read('mode'),
                    view: this.read('view'),
                    weekStart: this.read('weekStart'),
                    locale: this.read('locale'),
                    records: this.#records(),
                    resources: this.#resources(),
                    weekRange: this.#weekRange(),
                    rangeTouched: this.#rangeTouched(),
                    today: todayKey(),
                };

                // The page follows the date of the calendar, so the strip of
                // the panel points at the same day. The callback is read
                // here as well: it is a one-time snapshot, not a value the
                // grid follows.
                const onDateChange = this.read('onDateChange');
                const changed = state.date !== this.#rendered;
                this.#rendered = state.date;

                return { state, changed, onDateChange };
            },
            ({ state, changed, onDateChange }) => {
                // The drawing reads the state from the element, so the reads
                // of the effect phase stay untracked on purpose.
                this.#state = state;
                this.#drawing = true;
                try {
                    this.#render(state);
                } finally {
                    this.#drawing = false;
                }

                if (changed) onDateChange(state.date);
            },
        );

        // The list of the bookings follows the records of the calendar.
        createRenderEffect(
            () => {
                const appointments = this.read('appointments');

                return appointments;
            },
            (appointments) => {
                if (appointments.length === this.#listed) return;

                this.#listed = appointments.length;
                this.#syncBookings(appointments);
            },
        );
        // Ширина контейнера задаёт значение ползунка по умолчанию и ширину колонок.
        if (!this.#resizeObserver) {
            this.#resizeObserver = new ResizeObserver(() => this.#onResize());
        }
        this.#resizeObserver.observe(this);

        onCleanup(() => {
            this.#resizeObserver?.disconnect();
            this.#resizeObserver = null;
            this.#viewport = null;
            this.#weekGrid = null;
            this.#monthRef = null;
        });
    }

    /** The records of the calendar. */
    get events(): CalendarEvent[] {
        return [...this.#records().values()].map(({ value }) => ({ ...value }));
    }

    set events(values: Partial<CalendarEvent>[]) {
        if (!Array.isArray(values)) throw new TypeError('Ожидается массив событий.');

        const next = new Map<string, EventRecord>();
        for (const value of values) {
            const record = normalizeEvent(value);
            const { id } = record.value;
            if (next.has(id)) throw new RangeError(`Повторяющийся id: ${id}`);
            next.set(id, record);
        }

        this.#records.set(next);
    }

    /** The staff members of the day view. */
    get resources(): CalendarResource[] {
        return [...this.#resources().entries()].map(([id, title]) => ({ id, title }));
    }

    set resources(values: Partial<CalendarResource>[]) {
        if (!Array.isArray(values)) throw new TypeError('Ожидается массив сотрудников.');

        const next = new Map<string, string>();
        for (const value of values) {
            const { id, title } = value ?? {};
            if (typeof id !== 'string' || !id.trim() || typeof title !== 'string' || !title.trim()) {
                throw new TypeError('У сотрудника должны быть непустые строковые id и title.');
            }
            if (next.has(id)) throw new RangeError(`Повторяющийся id сотрудника: ${id}`);
            next.set(id, title);
        }

        this.#resources.set(next);
    }

    /** The records the list of the bookings shows. */
    get appointments(): Appointment[] {
        return this.read('appointments').map((appointment) => ({ ...appointment }));
    }

    set appointments(values: Partial<Appointment>[]) {
        if (!Array.isArray(values)) throw new TypeError('Ожидается массив записей.');

        const appointments: Appointment[] = values.map((value) => ({
            id: String(value?.id ?? ''),
            date: String(value?.date ?? ''),
            time: value?.time ?? null,
            allDay: Boolean(value?.allDay),
            service: String(value?.service ?? ''),
            master: String(value?.master ?? ''),
            client: String(value?.client ?? ''),
            status: value?.status === 'done' || value?.status === 'cancelled'
                ? value.status
                : 'scheduled',
        }));

        this.write('appointments', appointments);
        this.#syncBookings(appointments);
    }

    /**
     * Hands the records to the list of the bookings.
     *
     * The list is created with the markup of the calendar, so a write that
     * arrives before the list exists is kept and applied when the list
     * appears.
     */
    #syncBookings(appointments: Appointment[]): void {
        if (!this.#bookingsList) {
            this.#pendingBookings = appointments;
            return;
        }

        this.#bookingsList.appointments = appointments;
    }

    /** The date the calendar shows. */
    get date(): string {
        return this.read('date');
    }

    set date(value: string) {
        if (!parseDay(value)) throw new RangeError('Ожидается дата YYYY-MM-DD.');

        this.write('date', value);
        this.#monthRef = null;
    }

    /** The mode of the calendar: one of the three views of the grid or the
     * list of the bookings. */
    get mode(): CalendarMode {
        return this.read('mode');
    }

    set mode(value: string) {
        if (!MODES.includes(value as CalendarMode)) {
            throw new RangeError('Режим: day, week, month или bookings.');
        }

        this.write('mode', value as CalendarMode);
        // The view follows the mode, so the grid is drawn in the right shape.
        if (value !== 'bookings') this.write('view', value as CalendarView);

        this.#monthRef = null;
    }

    /** The view of the grid. */
    get view(): CalendarView {
        return this.read('view');
    }

    set view(value: string) {
        if (!VIEWS.includes(value as CalendarView)) throw new RangeError('Режим: day, week или month.');

        this.write('view', value as CalendarView);
        this.write('mode', value as CalendarMode);
        this.#monthRef = null;
    }

    /** The first day of the week. */
    get weekStart(): number {
        return this.read('weekStart');
    }

    set weekStart(value: number) {
        if (!Number.isInteger(value) || value < 0 || value > 6) {
            throw new RangeError('Начало недели: от 0 (воскресенье) до 6 (суббота).');
        }

        this.write('weekStart', value);
        this.#monthRef = null;
    }

    /** The locale of the dates. */
    get locale(): string {
        return this.read('locale');
    }

    set locale(value: string) {
        this.write('locale', value);
    }

    /** The period the calendar shows. */
    get range(): { start: string; end: string } {
        const { start, end } = this.#bounds();
        return { start: dateKey(start), end: dateKey(end) };
    }

    /** Called when the user picks an event. */
    get onEventClick(): (event: CalendarEvent, date: string | undefined) => void {
        return this.read('onEventClick');
    }

    set onEventClick(value: (event: CalendarEvent, date: string | undefined) => void) {
        this.write('onEventClick', value);
    }

    /** Called when the user picks an action of the list of the bookings. */
    get onAppointmentAction(): (action: string, detail: { id?: string; client?: string }) => void {
        return this.read('onAppointmentAction');
    }

    set onAppointmentAction(value: (action: string, detail: { id?: string; client?: string }) => void) {
        this.write('onAppointmentAction', value);
    }

    /** Called when the date of the calendar changes. */
    get onDateChange(): (date: string) => void {
        return this.read('onDateChange');
    }

    set onDateChange(value: (date: string) => void) {
        this.write('onDateChange', value);
    }

    /** Called when the user closes the calendar. */
    get onClose(): () => void {
        return this.read('onClose');
    }

    set onClose(value: () => void) {
        this.write('onClose', value);
    }

    /** Called when the user asks for the full screen of the calendar. */
    get onMaximize(): (maximized: boolean) => void {
        return this.read('onMaximize');
    }

    set onMaximize(value: (maximized: boolean) => void) {
        this.write('onMaximize', value);
    }

    addEvent(value: Partial<CalendarEvent>): CalendarEvent {
        const record = normalizeEvent(value);
        const { id } = record.value;

        const records = this.#records();
        if (records.has(id)) throw new RangeError(`Повторяющийся id: ${id}`);

        const next = new Map(records);
        next.set(id, record);
        this.#records.set(next);

        return { ...record.value };
    }

    updateEvent(id: string, patch: Partial<CalendarEvent>): CalendarEvent | null {
        const current = this.#records().get(id);
        if (!current) return null;

        const record = normalizeEvent({ ...current.value, ...patch, id });

        const records = new Map(this.#records());
        records.set(id, record);
        this.#records.set(records);

        return { ...record.value };
    }

    removeEvent(id: string): boolean {
        const records = this.#records();
        if (!records.has(id)) return false;

        const next = new Map(records);
        next.delete(id);
        this.#records.set(next);

        return true;
    }

    today(): void {
        this.date = dateKey(new Date());
    }

    shift(amount: number): void {
        if (!Number.isInteger(amount)) throw new TypeError('Шаг должен быть целым числом.');
        if (amount === 0) return;

        const date = parseDay(this.read('date'));
        if (!date) return;

        if (this.read('view') !== 'month') {
            // В недельном режиме шаг равен длине периода.
            const step = this.read('view') === 'week' ? this.#weekDays() : 1;
            this.date = dateKey(addDays(date, amount * step));
            return;
        }

        this.date = dateKey(addMonths(date, amount));
    }

    #startOfWeek(date: Date, state: CalendarState = this.#state): Date {
        return addDays(date, -((date.getDay() - state.weekStart + 7) % 7));
    }

    // Начало блока дней внутри недели: блоки идут подряд от начала недели,
    // поэтому при любой длине периода неделя остаётся выровненной по дням.
    #weekPeriod(date: Date, range: number, state: CalendarState = this.#state): Date {
        const start = this.#startOfWeek(date, state);
        const offset = Math.floor((dayIndex(date) - dayIndex(start)) / range);
        return addDays(start, offset * range);
    }

    // Сколько дней показывает недельный режим.
    #weekDays(state: CalendarState = this.#state): number {
        return state.rangeTouched ? state.weekRange : this.#defaultRange();
    }

    // Значение ползунка по умолчанию зависит от ширины контейнера.
    #defaultRange(): number {
        const width = this.#containerWidth();
        if (!width) return 7;

        const rem = this.#rem();
        if (width < RANGE_BREAKPOINT * rem) return RANGE_MIN;
        if (width >= RANGE_BREAKPOINT_LARGE * rem) return RANGE_MAX;
        return 7;
    }

    // Ширина контейнера запросов: content-box оболочки компонента.
    #containerWidth(): number {
        const shell = this.shadowRoot?.querySelector('.shell');
        if (!shell) return this.getBoundingClientRect().width;

        const style = getComputedStyle(shell);
        return shell.clientWidth -
            (parseFloat(style.paddingLeft) || 0) -
            (parseFloat(style.paddingRight) || 0);
    }

    #rem(): number {
        return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    }

    #bounds(state: CalendarState = this.#state): { start: Date; end: Date } {
        const date = parseDay(state.date);
        if (!date) {
            const fallback = parseDay(dateKey(new Date()));
            const start = fallback ?? new Date();
            return { start, end: addDays(start, 1) };
        }

        const view = state.view;

        if (view === 'day') return { start: date, end: addDays(date, 1) };

        if (view === 'week') {
            const range = this.#weekDays(state);
            const start = this.#weekPeriod(date, range, state);
            return { start, end: addDays(start, range) };
        }

        const year = date.getFullYear();
        const month = date.getMonth();
        const first = civilDate(year, month, 1);
        const last = civilDate(year, month + 1, 0);

        return {
            start: this.#startOfWeek(first, state),
            end: addDays(this.#startOfWeek(last, state), 7),
        };
    }

    #formatters(locale: string): CalendarFormats {
        let name = locale || 'ru-RU';
        try {
            Intl.getCanonicalLocales(name);
        } catch {
            name = 'ru-RU';
        }

        const format = (options: Intl.DateTimeFormatOptions) =>
            new Intl.DateTimeFormat(name, { calendar: 'gregory', ...options });

        return {
            full: format({ dateStyle: 'full' }),
            short: format({ weekday: 'short', day: 'numeric', month: 'short' }),
            weekday: format({ weekday: 'short' }),
            month: format({ month: 'long', year: 'numeric' }),
            range: format({ day: 'numeric', month: 'short', year: 'numeric' }),
            time: format({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
            hour: format({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' }),
        };
    }

    /** The title of the period the calendar shows. */
    #title(formats: CalendarFormats, state: CalendarState): string {
        // The list of the bookings has a title of its own.
        if (state.mode === 'bookings') return 'Записи';

        const view = state.view;
        const date = parseDay(state.date);
        if (!date) return '';

        const { start, end } = this.#bounds(state);
        const last = addDays(end, -1);

        return view === 'month' ? formats.month.format(date)
            : view === 'day' ? formats.full.format(date)
                : formats.range.formatRange?.(start, last)
                ?? `${formats.range.format(start)} — ${formats.range.format(last)}`;
    }

    #render(state: CalendarState): void {
        const formats = this.#formatters(state.locale);

        // The title of the period follows the state.
        this.#period.textContent = this.#title(formats, state);

        if (this.#picker.value !== state.date) this.#picker.value = state.date;

        // The navigation of the grid moves the period; the list of the
        // bookings has its own periods, so the arrows stay out of its way.
        const isGrid = state.mode !== 'bookings';

        const switchGroup = this.shadowRoot?.querySelector<HTMLElement>('.control-group.switch');
        switchGroup?.toggleAttribute('hidden', !isGrid);

        const [prev, next] = NAV_LABELS[state.mode === 'bookings' ? 'month' : state.view];
        this.shadowRoot?.querySelector('[data-action="prev"]')?.setAttribute('aria-label', prev);
        this.shadowRoot?.querySelector('[data-action="next"]')?.setAttribute('aria-label', next);

        this.#renderBody(formats, state.today);
    }

    #renderBody(formats: CalendarFormats, today: string): void {
        const mode = this.read('mode');
        const isBookings = mode === 'bookings';

        // The element that had the focus before the redraw, so it can be
        // returned to it.
        const previous = this.#body.firstElementChild;
        const focused = this.shadowRoot?.activeElement;

        // The grid is emptied rather than hidden: a sticky child of a hidden
        // box still paints over the list.
        this.#body.replaceChildren();
        this.#body.hidden = isBookings;
        this.#bookings.hidden = !isBookings;

        if (isBookings) {
            this.#afterRender();
            return;
        }

        const view = this.read('view');
        const eventsOn = this.#eventsOn();
        const { start } = this.#bounds();

        const content = document.createDocumentFragment();
        let viewport: HTMLElement;

        if (view === 'month') {
            viewport = this.#monthView(start, eventsOn, formats, today);
            const date = parseDay(this.read('date'));
            content.append(viewport, this.#agenda(date ?? start, eventsOn(date ?? start), formats));
        } else if (view === 'week') {
            viewport = this.#weekView(start, eventsOn, formats, today);
            this.#rangeInput.value = String(this.#weekDays());
            this.#rangeOutput.textContent = String(this.#weekDays());
            content.append(viewport);
        } else {
            viewport = this.#dayView(start, eventsOn, formats);
            content.append(viewport);
        }

        this.#body.replaceChildren(content);
        this.#viewport = viewport;

        if (focused === previous && viewport) {
            viewport.focus({ preventScroll: true });
        } else if (focused instanceof HTMLElement && focused.matches('button[data-day]')) {
            // Клавиши со стрелками перерисовывают сетку — возвращаем фокус
            // на выбранную дату в новой разметке.
            const selected = viewport.querySelector<HTMLElement>('button[data-day][aria-pressed="true"]');
            const same = viewport.querySelector<HTMLElement>(`button[data-day="${focused.dataset.day}"]`);
            (selected ?? same)?.focus({ preventScroll: true });
        } else if (focused instanceof HTMLElement && focused.dataset.eventId) {
            [...viewport.querySelectorAll<HTMLButtonElement>('button[data-event-id]')].find((button) =>
                button.dataset.eventId === focused.dataset.eventId &&
                button.dataset.eventDay === focused.dataset.eventDay &&
                button.getClientRects().length > 0
            )?.focus({ preventScroll: true });
        }

        this.#afterRender();
    }

    // Пересборка только сетки: ползунок не должен терять фокус при перетаскивании.
    #refreshView(): void {
        const state = this.#state;

        if (state.mode === 'bookings') return;

        const view = state.view;
        const formats = this.#formatters(state.locale);
        const eventsOn = this.#eventsOn(state);
        const { start } = this.#bounds(state);

        // «Сегодня» едет в состоянии: оно прочитано в вычисляющей фазе
        // эффекта, и здесь — только передаётся дальше.
        const today = state.today;

        const viewport = view === 'month'
            ? this.#monthView(start, eventsOn, formats, today)
            : view === 'week'
                ? this.#weekView(start, eventsOn, formats, today)
                : this.#dayView(start, eventsOn, formats);

        this.#viewport?.replaceWith(viewport);
        this.#viewport = viewport;
        this.#appliedRange = this.#weekDays(state);

        if (view === 'week') {
            this.#rangeInput.value = String(this.#weekDays(state));
            this.#rangeOutput.textContent = String(this.#weekDays(state));
        }

        this.#applyLayout();
    }

    // События по дням: сортировка выполняется один раз на перерисовку.
    #eventsOn(state: CalendarState = this.#state): EventsOn {
        const records = [...state.records.values()].sort((a, b) =>
            Number(b.value.allDay) - Number(a.value.allDay) || a.startMs - b.startMs
        );

        return (date) => {
            const from = midnight(date);
            const to = midnight(addDays(date, 1));
            return records.filter(({ startMs, endMs }) =>
                startMs < to && (endMs === null ? startMs >= from : endMs > from)
            );
        };
    }

    // После перерисовки восстанавливаем позицию прокрутки и снимаем блокировку сдвига.
    #afterRender(): void {
        this.#locked = false;
        this.#appliedRange = this.#weekDays();
        this.#applyLayout();
    }

    // Раскладка меняет прокрутку — события, которые она вызывает, не должны
    // восприниматься как действие пользователя. Второй проход нужен, когда
    // контейнер получил размеры только что (диалог открыт).
    #applyLayout(): void {
        this.#settling = true;
        this.#layout();
        requestAnimationFrame(() => {
            try {
                this.#layout();
            } catch (error) {
                console.error('[schedule-calendar]', error);
            } finally {
                this.#settling = false;
                this.#unlock();
            }
        });
        // В фоновой вкладке кадры могут не приходить — страхуемся таймером,
        // иначе блокировка прокрутки осталась бы навсегда.
        clearTimeout(this.#settleTimer);
        this.#settleTimer = setTimeout(() => {
            this.#settling = false;
            this.#unlock();
        }, 150);
    }

    // Блокировка сдвига снимается после перерисовки, но страхуемся таймером.
    #unlock(): void {
        clearTimeout(this.#lockTimer);
        this.#lockTimer = setTimeout(() => {
            this.#locked = false;
        }, 400);
    }

    // Раскладка зависит от ширины контейнера: ширина колонок и положение
    // прокрутки считаются по фактическим размерам.
    #layout(): void {
        // В режиме записей сетки нет: раскладывать нечего.
        if (this.read('mode') === 'bookings') return;

        const view = this.read('view');
        if (view === 'week') this.#layoutWeek();
        else if (view === 'month') this.#layoutMonth();
        else this.#layoutDay();
    }

    #layoutWeek(): void {
        const grid = this.#weekGrid;
        const viewport = this.#viewport;
        if (!grid || !viewport) return;
        // Без ширины контейнера ширину колонок посчитать не от чего.
        if (!viewport.clientWidth) return;

        const range = this.#weekDays();
        const corner = grid.querySelector<HTMLElement>('.timeline-axis--corner');
        const axisWidth = corner ? corner.offsetWidth : 0;
        const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
        const available = viewport.clientWidth - axisWidth - (range - 1) * gap;
        const width = Math.max(2.5 * this.#rem(), available / range);

        grid.style.setProperty('--tl-week-day', `${width}px`);
        viewport.style.scrollPaddingInlineStart = `${axisWidth}px`;

        this.#stride = width + gap;
        viewport.scrollLeft = Math.max(0, (range + this.#weekOffset) * this.#stride);
    }

    #layoutMonth(): void {
        const viewport = this.#viewport;
        const header = viewport?.querySelector('.weekdays');
        if (!header || !viewport?.clientHeight) return;

        const headerHeight = header.getBoundingClientRect().height;
        viewport.style.scrollPaddingBlockStart = `${headerHeight}px`;

        const rows = this.#monthRows(viewport, headerHeight);
        const saved = rows.find((row) => row.week === this.#monthRef?.week);
        const firstWeek = dateKey(this.#bounds().start);
        const target = saved ?? rows.find((row) => row.week === firstWeek);
        if (!target) return;

        const offset = saved ? this.#monthRef?.offset ?? 0 : 0;
        viewport.scrollTo({ top: target.top + offset, behavior: 'instant' });
        // Событие от этой установки позиции не должно переключать месяц.
        this.#monthTop = viewport.scrollTop;
        const row = this.#monthRowAt(rows, this.#monthTop);
        this.#monthRef = { week: row.week, offset: this.#monthTop - row.top };
    }

    #layoutDay(): void {
        const viewport = this.#viewport;
        if (!viewport) return;

        const inline = this.#dayAxis() === 'inline';
        const strip = viewport.querySelector(inline ? '.day-strip--inline' : '.day-strip--block');
        const current = strip?.querySelector<HTMLElement>('.day-block[data-current="true"]');
        if (!current) return;

        if (inline) viewport.scrollLeft = Math.max(0, current.offsetLeft + this.#dayOffset);
        else viewport.scrollTop = Math.max(0, current.offsetTop + this.#dayOffset);
    }

    // Ось времени в дневном режиме: на широком контейнере она горизонтальная.
    #dayAxis(): 'inline' | 'block' {
        const strip = this.#viewport?.querySelector('.day-strip--inline');
        if (!strip) return 'inline';
        return getComputedStyle(strip).display === 'none' ? 'block' : 'inline';
    }

    #onScroll(): void {
        if (this.#locked || this.#settling) return;

        const viewport = this.#viewport;
        if (!viewport) return;

        const view = this.read('view');
        if (view === 'week') this.#onWeekScroll(viewport);
        else if (view === 'day') this.#onDayScroll(viewport);
    }

    #onWeekScroll(viewport: HTMLElement): void {
        const stride = this.#stride;
        if (!stride) return;
        // Пока лента не размещена по ширине контейнера, прокрутка не значима.
        if (viewport.scrollWidth <= viewport.clientWidth) return;

        const range = this.#weekDays();
        const position = viewport.scrollLeft;
        const max = viewport.scrollWidth - viewport.clientWidth;
        const offset = Math.round(position / stride) - range;

        this.#weekOffset = Math.min(range - 1, Math.max(1 - range, offset));

        if (position >= max - 1) this.#shiftWeek(1);
        else if (position <= 1) this.#shiftWeek(-1);
    }

    #onMonthScroll(viewport: HTMLElement): void {
        if (viewport !== this.#viewport || this.read('view') !== 'month') return;

        const max = viewport.scrollHeight - viewport.clientHeight;
        if (max <= 0 || !viewport.clientHeight) return;
        // На iOS упругий скролл может выйти за физические границы.
        const top = Math.max(0, Math.min(max, viewport.scrollTop));
        if (top === this.#monthTop) return;

        const down = top > this.#monthTop;
        const header = viewport.querySelector('.weekdays');
        if (!header) return;
        const headerHeight = header.getBoundingClientRect().height;
        const rows = this.#monthRows(viewport, headerHeight);
        if (rows.length < 2) return;

        this.#monthTop = top;
        const row = this.#monthRowAt(rows, top);
        this.#monthRef = { week: row.week, offset: top - row.top };

        // Месяц меняется, когда наверх доходит неделя с его первым числом.
        const week = parseDay(row.week);
        if (!week) return;
        const focus = addDays(week, 6);
        if (dateKey(focus).slice(0, 7) !== this.read('date').slice(0, 7)) {
            this.#focusMonth(focus);
        }

        // Обработчик мог сменить режим.
        if (viewport !== this.#viewport || this.read('view') !== 'month') return;

        // Пополняем ленту перед физическим краем, даже если последний
        // месяц ещё не дошёл до верха и не стал текущим.
        const margin = Math.min(rows[1]!.top - rows[0]!.top, max / 4);
        const distance = down ? max - top : top;
        if (distance <= margin && this.read('date').slice(0, 7) !== this.#monthCenter) {
            this.#rebaseMonth(viewport);
        }
    }

    #rebaseMonth(viewport: HTMLElement): void {
        const grid = viewport.querySelector('.month-grid');
        if (!grid) return;
        const focused = this.shadowRoot?.activeElement;
        const next = this.#monthGrid(
            this.#eventsOn(this.#state),
            this.#formatters(this.#state.locale),
            dateKey(new Date()),
        );
        // Сам скроллер остаётся на месте: меняются только строки сетки.
        grid.replaceWith(next);
        this.#layoutMonth();

        if (focused && grid.contains(focused)) {
            const day = (focused as HTMLElement).dataset.day;
            const week = (focused as HTMLElement).dataset.week;
            const same = day ? next.querySelector<HTMLElement>(`[data-day="${day}"]`)
                : week ? next.querySelector<HTMLElement>(`[data-week="${week}"]`) : null;
            (same ?? viewport).focus({ preventScroll: true });
        }
    }

    // Текущим становится месяц, в котором оказалась прокрутка.
    // Разметку не трогаем: помечаем дни на месте, иначе плавная прокрутка
    // прервалась бы перерисовкой.
    #focusMonth(date: Date): void {
        const state = this.#state;
        const anchor = parseDay(state.date);
        if (!anchor) return;

        const year = date.getFullYear();
        const month = date.getMonth();
        const last = civilDate(year, month + 1, 0).getDate();
        const next = dateKey(civilDate(year, month, Math.min(anchor.getDate(), last)));
        if (!parseDay(next)) return;

        this.write('date', next);

        const formats = this.#formatters(state.locale);
        this.#paintFocus(state);
        this.#period.textContent = this.#title(formats, { ...state, date: next });
        this.#picker.value = next;
        const selected = parseDay(next);
        if (!selected) return;
        if (this.#viewport) {
            const { start } = this.#bounds({ ...state, date: next });
            this.#viewport.dataset.timeline = `month:${dateKey(start)}`;
        }
        this.#body.querySelector('.agenda')?.replaceWith(
            this.#agenda(selected, this.#eventsOn(state)(selected), formats)
        );
    }

    // Помечает дни месяцев, которые сейчас не в фокусе.
    #paintFocus(state: CalendarState = this.#state): void {
        const grid = this.#viewport?.querySelector('.month-grid');
        if (!grid) return;

        const anchor = parseDay(state.date);
        if (!anchor) return;
        const year = anchor.getFullYear();
        const month = anchor.getMonth();
        const selected = state.date;

        for (const cell of grid.querySelectorAll<HTMLElement>('.day-cell[data-day]')) {
            const day = parseDay(cell.dataset.day);
            if (!day) continue;

            cell.classList.toggle('outside',
                day.getMonth() !== month || day.getFullYear() !== year);

            const pressed = cell.dataset.day === selected;
            cell.setAttribute('aria-pressed', String(pressed));
            cell.tabIndex = pressed ? 0 : -1;
        }
    }

    #onDayScroll(viewport: HTMLElement): void {
        const inline = this.#dayAxis() === 'inline';
        // Пока блоки не размещены по нужной оси, прокрутка не значима.
        if (inline ? viewport.scrollWidth <= viewport.clientWidth
            : viewport.scrollHeight <= viewport.clientHeight) return;

        const strip = viewport.querySelector(inline ? '.day-strip--inline' : '.day-strip--block');
        const blocks = [...(strip?.querySelectorAll<HTMLElement>('.day-block') ?? [])];
        const index = blocks.findIndex((block) => block.dataset.current === 'true');
        if (index < 0) return;

        const current = blocks[index] as HTMLElement;
        const position = inline ? viewport.scrollLeft : viewport.scrollTop;
        const origin = inline ? current.offsetLeft : current.offsetTop;
        this.#dayOffset = position - origin;

        const next = blocks[index + 1] as HTMLElement | undefined;
        const prev = blocks[index - 1] as HTMLElement | undefined;
        const nextPosition = next ? (inline ? next.offsetLeft : next.offsetTop) : null;
        const prevPosition = prev ? (inline ? prev.offsetLeft : prev.offsetTop) : null;

        if (nextPosition !== null && position >= nextPosition - 1) this.#shiftDay(1);
        else if (prevPosition !== null && position <= prevPosition + 1) this.#shiftDay(-1);
    }

    // Сдвиг периода: якорная дата переезжает на соседний период,
    // содержимое перерисовывается, а позиция прокрутки сохраняется.
    #shiftWeek(direction: number): void {
        if (this.#locked) return;

        const range = this.#weekDays();
        const date = parseDay(this.read('date'));
        if (!date) return;
        const start = this.#weekPeriod(date, range);
        this.#weekOffset = 0;
        this.#locked = true;
        this.date = dateKey(addDays(start, direction * range));
    }

    // В месяце кнопки меняют дату сразу. Смена месяца не зависит от того,
    // дойдёт ли плавная прокрутка до строки в старом окне ленты.
    #navigate(direction: number): void {
        // В режиме записей период задаёт сам список.
        if (this.read('mode') === 'bookings') return;
        if (this.read('view') !== 'month' && this.#scrollToPeriod(direction)) return;
        this.shift(direction);
    }

    #scrollToPeriod(direction: number): boolean {
        const viewport = this.#viewport;
        if (!viewport) return false;

        const view = this.read('view');

        if (view === 'week') {
            const stride = this.#stride;
            if (!stride) return false;

            const range = this.#weekDays();
            const left = direction > 0 ? range * 2 * stride : 0;
            viewport.scrollTo({ left, behavior: 'smooth' });
            return true;
        }

        const inline = this.#dayAxis() === 'inline';
        const strip = viewport.querySelector(inline ? '.day-strip--inline' : '.day-strip--block');
        const blocks = [...(strip?.querySelectorAll<HTMLElement>('.day-block') ?? [])];
        const index = blocks.findIndex((block) => block.dataset.current === 'true');
        const target = blocks[index + direction] as HTMLElement | undefined;
        if (!target) return false;

        viewport.scrollTo({
            left: inline ? target.offsetLeft : viewport.scrollLeft,
            top: inline ? viewport.scrollTop : target.offsetTop,
            behavior: 'smooth',
        });
        return true;
    }

    #shiftDay(direction: number): void {
        if (this.#locked) return;

        const date = parseDay(this.read('date'));
        if (!date) return;
        this.#dayOffset = 0;
        this.#locked = true;
        this.date = dateKey(addDays(date, direction));
    }

    #onResize(): void {
        if (!this.isConnected) return;

        // В режиме записей ширина не влияет на сетку: список сам раскладывается.
        if (this.read('mode') === 'bookings') return;

        // Ширина контейнера изменилась: значение ползунка по умолчанию
        // могло поменяться, а колонки — стать уже или шире.
        if (this.read('view') === 'week' && this.#weekDays() !== this.#appliedRange) {
            this.#weekOffset = 0;
            this.#refreshView();
            return;
        }

        this.#applyLayout();
    }

    // Недельный режим: одна сетка, в которой дни идут бесконечно в обе стороны.
    // Видимая часть — текущий период (range дней), слева и справа — соседние.
    #weekView(start: Date, eventsOn: EventsOn, formats: CalendarFormats, today: string): HTMLElement {
        const viewport = node('div', 'timeline timeline--week');
        viewport.dataset.timeline = `week:${dateKey(start)}:${this.#weekDays()}`;
        viewport.tabIndex = 0;
        viewport.setAttribute('role', 'region');
        viewport.setAttribute('aria-label', `Расписание с ${formats.full.format(start)}`);

        const grid = node('div', 'timeline-grid timeline-grid--week', undefined, 'timeline-grid');
        this.#weekGrid = grid;
        this.#weekTimeline(grid, start, eventsOn, formats, today);
        viewport.append(grid);
        viewport.addEventListener('scroll', () => this.#onScroll(), { passive: true });

        return viewport;
    }

    #weekTimeline(
        grid: HTMLElement,
        start: Date,
        eventsOn: EventsOn,
        formats: CalendarFormats,
        today: string,
    ): void {
        const range = this.#weekDays();
        const days = Array.from({ length: range * PERIODS }, (_, index) =>
            addDays(start, index - range));

        const allDayRows = Math.max(0, ...days.map((date) =>
            eventsOn(date).filter(({ value }) => value.allDay).length));
        const timeRow = allDayRows + 2;
        const rows = timeRow + HOURS - 1;

        grid.style.gridTemplateColumns =
            `var(--tl-axis) repeat(${days.length}, var(--tl-week-day))`;
        grid.style.minInlineSize = '0';
        grid.style.gridTemplateRows = [
            'var(--tl-header)',
            allDayRows ? `repeat(${allDayRows}, var(--tl-lane))` : '',
            `repeat(${HOURS}, calc(var(--tl-week-hour) - 1px))`,
        ].filter(Boolean).join(' ');
        decorateTimeline(grid, rows, days.length + 1);

        const corner = timelineCell('timeline-axis timeline-axis--corner', '1', '1', 'Время');
        corner.setAttribute('part', 'timeline-corner');
        grid.append(corner);

        if (allDayRows) {
            grid.append(timelineCell('timeline-axis timeline-axis--side', `2 / ${timeRow}`, '1', 'Весь день'));
        }
        for (let hour = 0; hour < HOURS; hour++) {
            grid.append(timelineCell('timeline-axis timeline-axis--side', String(timeRow + hour), '1',
                formats.hour.format(hour * 60 * MINUTE_MS)));
        }

        days.forEach((date, index) => {
            const column = index + 2;
            const records = eventsOn(date);
            const allDay = records.filter(({ value }) => value.allDay);

            const head = node('button', 'timeline-axis timeline-axis--head timeline-day-heading',
                formats.short.format(date));
            head.setAttribute('type', 'button');
            head.style.gridRow = '1';
            head.style.gridColumn = String(column);
            head.dataset.day = dateKey(date);
            head.dataset.openView = 'day';
            head.setAttribute('part', 'timeline-day-heading');
            head.setAttribute('aria-label',
                `${formats.short.format(date)}. ${formats.full.format(date)}. Открыть день.`);
            head.setAttribute('title', `${formats.full.format(date)}. Открыть день`);
            if (dateKey(date) === today) head.setAttribute('aria-current', 'date');
            grid.append(head);

            allDay.forEach((record, lane) => {
                const card = this.#timelineEvent(date, record, formats, this.#staffName(record));
                card.style.gridRow = `${lane + 2} / ${lane + 3}`;
                card.style.gridColumn = `${column} / ${column + 1}`;
                grid.append(card);
            });

            const from = midnight(date);
            const to = midnight(addDays(date, 1));
            const groups = packIntervals(records.filter(({ value }) => !value.allDay)
                .map((record) => timelineInterval(record, from, to)));
            for (const { items, ends } of groups) {
                for (const { record, start, end, lane } of items) {
                    const card = this.#timelineEvent(date, record, formats, this.#staffName(record));
                    card.style.gridRow = `${timeRow} / ${rows + 1}`;
                    card.style.gridColumn = `${column} / ${column + 1}`;
                    card.style.setProperty('--tl-lane-start', `${100 * lane / ends.length}%`);
                    card.style.setProperty('--tl-lane-width', `${100 / ends.length}%`);
                    positionInterval(card, start, end);
                    grid.append(card);
                }
            }
        });
    }

    // Сотрудники для всех показанных дней: строки сеток должны совпадать,
    // иначе блоки разъезжаются по вертикали.
    #staffList(recordLists: EventRecord[][], state: CalendarState = this.#state): Array<[string | null, string]> {
        const staff = new Map<string | null, string>(state.resources);
        for (const records of recordLists) {
            for (const record of records) {
                const id = record.value.resourceId ?? null;
                if (!staff.has(id)) staff.set(id, id ?? 'Без сотрудника');
            }
        }
        if (!staff.size) staff.set(null, 'Без сотрудника');
        return [...staff];
    }

    #groupByStaff(records: EventRecord[]): Map<string | null, EventRecord[]> {
        const byStaff = new Map<string | null, EventRecord[]>();
        for (const record of records) {
            const id = record.value.resourceId ?? null;
            if (!byStaff.has(id)) byStaff.set(id, []);
            byStaff.get(id)?.push(record);
        }
        return byStaff;
    }

    // Дневной режим: соседние дни лежат вдоль оси времени. На широком
    // контейнере ось времени горизонтальная, на узком — вертикальная.
    #dayView(start: Date, eventsOn: EventsOn, formats: CalendarFormats): HTMLElement {
        const viewport = node('div', 'timeline timeline--day');
        viewport.dataset.timeline = `day:${dateKey(start)}`;
        viewport.tabIndex = 0;
        viewport.setAttribute('role', 'region');
        viewport.setAttribute('aria-label', `Расписание на ${formats.full.format(start)}`);

        const days = Array.from({ length: PERIODS }, (_, index) => addDays(start, index - 1));
        const lists = days.map((date) => eventsOn(date));
        const staff = this.#staffList(lists);

        // Обе раскладки создаются заранее, а CSS переключает видимую
        // по ширине контейнера без обработчика resize.
        const inline = node('div', 'day-strip day-strip--inline');
        const block = node('div', 'day-strip day-strip--block');

        days.forEach((date, index) => {
            const current = index === 1;
            inline.append(this.#dayBlock(date, lists[index] ?? [], formats, staff, current));
            block.append(this.#mobileDayBlock(date, lists[index] ?? [], formats, staff, current));
        });

        viewport.append(inline, block);
        viewport.addEventListener('scroll', () => this.#onScroll(), { passive: true });

        return viewport;
    }

    #dayBlock(
        date: Date,
        records: EventRecord[],
        formats: CalendarFormats,
        staff: Array<[string | null, string]>,
        current: boolean,
    ): HTMLElement {
        const block = node('div', 'day-block day-block--inline');
        if (current) block.dataset.current = 'true';

        const grid = node('div', 'timeline-grid timeline-grid--day', undefined, 'timeline-grid');
        block.append(grid);

        const corner = timelineCell('timeline-axis timeline-axis--corner', '1', '1', 'Персонал');
        corner.setAttribute('part', 'timeline-corner');
        grid.append(corner);

        for (let hour = 0; hour < HOURS; hour++) {
            grid.append(timelineCell('timeline-axis timeline-axis--head', '1', String(hour + 2),
                formats.hour.format(hour * 60 * MINUTE_MS)));
        }

        const byStaff = this.#groupByStaff(records);
        const from = midnight(date);
        const to = midnight(addDays(date, 1));

        let row = 2;
        for (const [id, title] of staff) {
            const assigned = byStaff.get(id) ?? [];
            const allDay = assigned.filter(({ value }) => value.allDay);
            const groups = packIntervals(assigned.filter(({ value }) => !value.allDay)
                .map((record) => timelineInterval(record, from, to)));
            const lanes = Math.max(allDay.length ? 0 : 1, ...groups.map(({ ends }) => ends.length));
            const lastRow = row + allDay.length + lanes;
            const label = timelineCell('timeline-axis timeline-axis--side timeline-axis--staff',
                `${row} / ${lastRow}`, '1', title);
            label.setAttribute('title', title);
            grid.append(label);

            allDay.forEach((record, index) => {
                const card = this.#timelineEvent(date, record, formats, title);
                const track = row + index;
                card.style.gridRow = `${track} / ${track + 1}`;
                card.style.gridColumn = '2 / -1';
                grid.append(card);
            });

            for (const { items } of groups) {
                for (const { record, start, end, lane } of items) {
                    const card = this.#timelineEvent(date, record, formats, title);
                    const track = row + allDay.length + lane;
                    card.style.gridRow = `${track} / ${track + 1}`;
                    card.style.gridColumn = '2 / -1';
                    positionInterval(card, start, end);
                    grid.append(card);
                }
            }
            row = lastRow;
        }

        // По горизонтали здесь ось времени — привязка идёт к дням, а не к часам.
        decorateTimeline(grid, row - 1, HOURS + 1, { rows: true, columns: false });

        return block;
    }

    #mobileDayBlock(
        date: Date,
        records: EventRecord[],
        formats: CalendarFormats,
        staff: Array<[string | null, string]>,
        current: boolean,
    ): HTMLElement {
        const block = node('div', 'day-block day-block--block');
        if (current) block.dataset.current = 'true';

        const grid = node('div', 'timeline-grid timeline-grid--day-mobile', undefined, 'timeline-grid');
        block.append(grid);

        const entries = staff;
        const byStaff = this.#groupByStaff(records);
        const allDayRows = Math.max(0, ...entries.map(([id]) =>
            (byStaff.get(id) ?? []).filter(({ value }) => value.allDay).length));
        const timeRow = 2 + allDayRows;
        const endRow = timeRow + HOURS;

        grid.style.gridTemplateColumns =
            `var(--tl-axis) repeat(${entries.length}, minmax(var(--tl-staff-column), 1fr))`;
        grid.style.gridTemplateRows = [
            'var(--tl-header)',
            allDayRows ? `repeat(${allDayRows}, var(--tl-lane))` : '',
            `repeat(${HOURS}, calc(var(--tl-day-row) - 1px))`,
        ].filter(Boolean).join(' ');

        const corner = timelineCell('timeline-axis timeline-axis--corner', '1', '1', 'Время');
        corner.setAttribute('part', 'timeline-corner');
        grid.append(corner);

        entries.forEach(([, title], index) => {
            const head = timelineCell('timeline-axis timeline-axis--head timeline-axis--staff',
                '1', String(index + 2), title);
            head.setAttribute('title', title);
            grid.append(head);
        });

        if (allDayRows) {
            grid.append(timelineCell('timeline-axis timeline-axis--side', `2 / ${timeRow}`, '1', 'Весь день'));
        }

        for (let hour = 0; hour < HOURS; hour++) {
            grid.append(timelineCell('timeline-axis timeline-axis--side', String(timeRow + hour), '1',
                formats.hour.format(hour * 60 * MINUTE_MS)));
        }

        const from = midnight(date);
        const to = midnight(addDays(date, 1));
        entries.forEach(([id, title], index) => {
            const column = index + 2;
            const assigned = byStaff.get(id) ?? [];
            const allDay = assigned.filter(({ value }) => value.allDay);

            allDay.forEach((record, allDayIndex) => {
                const card = this.#timelineEvent(date, record, formats, title);
                const track = 2 + allDayIndex;
                card.style.gridRow = `${track} / ${track + 1}`;
                card.style.gridColumn = `${column} / ${column + 1}`;
                grid.append(card);
            });

            const groups = packIntervals(assigned.filter(({ value }) => !value.allDay)
                .map((record) => timelineInterval(record, from, to)));
            for (const { items, ends } of groups) {
                for (const { record, start, end, lane } of items) {
                    const card = this.#timelineEvent(date, record, formats, title);
                    card.style.gridRow = `${timeRow} / ${endRow}`;
                    card.style.gridColumn = `${column} / ${column + 1}`;
                    card.style.setProperty('--tl-lane-start', `${100 * lane / ends.length}%`);
                    card.style.setProperty('--tl-lane-width', `${100 / ends.length}%`);
                    positionInterval(card, start, end);
                    grid.append(card);
                }
            }
        });

        // По вертикали здесь ось времени — привязка идёт к дням, а не к часам.
        decorateTimeline(grid, endRow - 1, entries.length + 1, { rows: false, columns: true });

        return block;
    }

    // Месячный режим: единая лента недель, уходящая в обе стороны.
    // Каждый день встречается ровно один раз, а приглушены дни тех месяцев,
    // которые сейчас не в фокусе.
    #monthView(start: Date, eventsOn: EventsOn, formats: CalendarFormats, today: string): HTMLElement {
        const viewport = node('div', 'month-view');
        // Виртуальная лента сама сохраняет строку и смещение при замене сетки.
        viewport.style.overflowAnchor = 'none';
        viewport.style.scrollSnapType = 'none';
        viewport.dataset.timeline = `month:${dateKey(start)}`;
        viewport.tabIndex = 0;
        viewport.setAttribute('role', 'region');
        viewport.setAttribute('aria-label', 'Календарь на месяц');

        const weekdays = node('div', 'weekdays');
        weekdays.setAttribute('aria-hidden', 'true');
        weekdays.append(node('span', 'weekdays__spacer'));
        for (let i = 0; i < 7; i++) {
            weekdays.append(node('span', '', formats.weekday.format(addDays(start, i))));
        }

        viewport.append(weekdays, this.#monthGrid(eventsOn, formats, today));
        viewport.addEventListener('scroll', () => this.#onMonthScroll(viewport), { passive: true });
        return viewport;
    }

    #monthGrid(eventsOn: EventsOn, formats: CalendarFormats, today: string): HTMLElement {
        const grid = node('div', 'month-grid month-grid--strip');
        grid.setAttribute('role', 'group');
        grid.setAttribute('aria-label', 'Дни месяца. Используйте клавиши со стрелками.');

        const anchor = parseDay(this.read('date'));
        if (!anchor) return grid;

        const focusYear = anchor.getFullYear();
        const focusMonth = anchor.getMonth();
        const selected = this.read('date');

        // Запас по два месяца в каждую сторону — чтобы лента не кончалась.
        const from = this.#startOfWeek(civilDate(focusYear, focusMonth - 2, 1));
        const to = addDays(this.#startOfWeek(civilDate(focusYear, focusMonth + 3, 0)), 7);

        this.#monthCenter = selected.slice(0, 7);

        for (let week = from; week < to; week = addDays(week, 7)) {
            const weekNumber = isoWeekNumber(week);
            const weekEnd = addDays(week, 6);
            const range = `${formats.short.format(week)} — ${formats.short.format(weekEnd)}`;
            const heading = node('button', 'month-week-heading', String(weekNumber));
            heading.setAttribute('type', 'button');
            heading.dataset.week = dateKey(week);
            heading.dataset.openView = 'week';
            heading.setAttribute('part', 'week-heading');
            heading.setAttribute('aria-label', `Неделя ${weekNumber}. ${range}. Открыть неделю`);
            heading.setAttribute('title', `Неделя ${weekNumber}: ${range}`);
            grid.append(heading);

            for (let column = 0; column < 7; column++) {
                const day = addDays(week, column);
                const key = dateKey(day);
                const events = eventsOn(day);
                const button = node('button', 'day-cell');
                button.setAttribute('type', 'button');
                button.dataset.day = key;
                button.dataset.openView = 'day';
                button.tabIndex = key === selected ? 0 : -1;
                button.setAttribute('aria-pressed', String(key === selected));
                button.setAttribute(
                    'aria-label',
                    `${formats.full.format(day)}. Событий: ${events.length}. Открыть день.`
                );

                if (key === today) button.setAttribute('aria-current', 'date');
                if (day.getMonth() !== focusMonth || day.getFullYear() !== focusYear) {
                    button.classList.add('outside');
                }

                button.append(node('span', 'day-number', String(day.getDate())));
                if (events.length) {
                    button.append(
                        node('span', 'day-count', String(events.length)),
                        node('span', 'day-preview', events[0]?.value.title ?? ''),
                    );
                }

                grid.append(button);
            }
        }

        return grid;
    }

    #monthRows(viewport: HTMLElement, headerHeight: number): MonthRow[] {
        // Координаты в системе scrollTop: offsetTop может относиться к
        // другому offsetParent и округляется до целого пикселя.
        const origin = viewport.getBoundingClientRect().top + viewport.clientTop +
            headerHeight - viewport.scrollTop;
        return Array.from(viewport.querySelectorAll<HTMLElement>('.month-week-heading[data-week]'), (heading) => ({
            week: heading.dataset.week ?? '',
            top: (heading.nextElementSibling?.getBoundingClientRect().top ?? 0) - origin,
        }));
    }

    #monthRowAt(rows: MonthRow[], top: number): MonthRow {
        let row = rows[0] as MonthRow;
        for (const item of rows) {
            // scrollTop может быть округлён браузером при установке.
            if (item.top > top + 1) break;
            row = item;
        }
        return row;
    }

    #staffName({ value }: EventRecord, state: CalendarState = this.#state): string {
        return value.resourceId
            ? (state.resources.get(value.resourceId) ?? value.resourceId)
            : '';
    }

    #timelineEvent(
        date: Date,
        record: EventRecord,
        formats: CalendarFormats,
        staff: string,
    ): HTMLElement {
        const { value } = record;
        const label = eventTimeLabel(record, midnight(date), midnight(addDays(date, 1)), (ms) => formats.time.format(ms));
        const button = this.#eventButton(value, date, label);
        button.classList.add('timeline-event', value.allDay ? 'timeline-event--all-day' : 'timeline-event--timed');
        button.setAttribute('part', 'event timeline-event');
        if (record.endMs === null) button.classList.add('timeline-event--point');
        const caption = [formats.full.format(date), label, staff, value.title].filter(Boolean).join(' · ');
        button.setAttribute('aria-label', caption);
        button.setAttribute('title', caption);
        return button;
    }

    #eventButton(value: CalendarEvent, date: Date, label: string): HTMLButtonElement {
        const button = node('button', 'event');
        button.setAttribute('type', 'button');
        button.dataset.eventId = value.id;
        button.dataset.eventDay = dateKey(date);
        button.append(
            node('span', 'event-time', label),
            node('span', 'event-title', value.title),
        );
        return button as HTMLButtonElement;
    }

    #agenda(date: Date, records: EventRecord[], formats: CalendarFormats): HTMLElement {
        const section = node('section', 'agenda');
        section.append(node('h3', 'agenda-title', formats.full.format(date)));

        if (!records.length) {
            section.append(node('p', 'empty', 'Нет событий'));
            return section;
        }

        const list = node('ul', 'event-list');
        list.setAttribute('role', 'list');

        const from = midnight(date);
        const to = midnight(addDays(date, 1));
        const time = (ms: number) => formats.time.format(ms);

        for (const record of records) {
            const item = node('li', '');
            item.append(this.#eventButton(record.value, date, eventTimeLabel(record, from, to, time)));
            list.append(item);
        }

        section.append(list);
        return section;
    }

    protected override markup() {
        return (
            <div class="shell" part="shell">
                <header class="toolbar" part="toolbar">
                    <h2 id="period" part="period" aria-live="polite" aria-atomic="true" ref={(element) => {
                        this.#period = element;
                    }} />

                    <div class="control-group mode" role="group" aria-label="Режим календаря">
                        <button
                            type="button"
                            part="button view-button"
                            aria-pressed={this.read('mode') === 'day' ? "true" : "false"}
                            onClick={() => { this.mode = 'day'; }}
                        >
                            <ui-icon icon="calendar" />
                        </button>

                        <button
                            type="button"
                            part="button view-button"
                            aria-pressed={this.read('mode') === 'week' ? "true" : "false"}
                            onClick={() => { this.mode = 'week'; }}
                        >
                            <ui-icon icon="calendar-dot" />
                        </button>

                        <button
                            type="button"
                            part="button view-button"
                            aria-pressed={this.read('mode') === 'month' ? "true" : "false"}
                            onClick={() => { this.mode = 'month'; }}
                        >
                            <ui-icon icon="calendar-dots" />
                        </button>

                        <button
                            type="button"
                            part="button view-button"
                            aria-pressed={this.read('mode') === 'bookings' ? "true" : "false"}
                            onClick={() => { this.mode = 'bookings'; }}
                        >
                            <ui-icon icon="rows" />
                        </button>
                    </div>

                    <div class="spacing" />

                    <div
                        class="control-group switch"
                        role="group"
                        aria-label="Навигация по календарю"
                        hidden={this.read('mode') === 'bookings'}
                    >
                        <button type="button" part="button" data-action="prev" aria-label="Назад" onClick={() => this.#navigate(-1)}>
                            ‹
                        </button>

                        <input
                            type="date"
                            part="date-input"
                            aria-label="Перейти к дате"
                            ref={(element) => {
                                this.#picker = element;
                            }}
                            onChange={(event) => {
                                if (parseDay(event.currentTarget.value)) {
                                    this.date = event.currentTarget.value;
                                } else {
                                    event.currentTarget.value = this.read('date');
                                }
                            }}
                        />

                        <button type="button" part="button" data-action="next" aria-label="Вперёд" onClick={() => this.#navigate(1)}>
                            ›
                        </button>
                    </div>

                    {/*
                        Кнопки окна стоят рядом: разворачивание и закрытие —
                        части одного окна.
                    */}
                    <div class="window" part="window-controls">
                        <button
                            class="schedule-dialog__maximize maximize"
                            id="maximize-schedule"
                            type="button"
                            aria-label="Развернуть расписание"
                            aria-pressed="false"
                            onClick={() => this.#toggleMaximize()}
                        >
                            <ui-icon class="icon icon--maximize" icon="corners-out" aria-hidden="true" />
                        </button>

                        <button
                            class="schedule-dialog__close close"
                            id="close-schedule"
                            type="button"
                            aria-label="Закрыть расписание"
                            onClick={() => this.read('onClose')()}
                        >
                            <ui-icon class="icon icon--close" icon="x" aria-hidden="true" />
                        </button>
                    </div>
                </header>

                <div
                    id="body"
                    part="body"
                    ref={(element) => {
                        this.#body = element;
                    }}
                    onClick={(event) => this.#onClick(event)}
                    onKeyDown={(event) => this.#onKeyDown(event)}
                />

                {/*
                    Ползунок длительности недели живёт под сеткой и появляется
                    только в недельном режиме.
                */}
                <div
                    class="week-range"
                    part="range"
                    hidden={this.read('mode') !== 'week'}
                >
                    <label class="week-range__label" for="range-days">
                        <span class="week-range__text">Дней в неделе</span>
                        <output class="week-range__value" for="range-days" ref={(element) => {
                            this.#rangeOutput = element;
                        }}>
                            {String(this.#weekDays())}
                        </output>
                    </label>

                    <input
                        class="week-range__input"
                        type="range"
                        id="range-days"
                        min={String(RANGE_MIN)}
                        max={String(RANGE_MAX)}
                        step="1"
                        value={String(this.#weekDays())}
                        aria-label="Количество дней в недельном режиме"
                        ref={(element) => {
                            this.#rangeInput = element;
                        }}
                        onInput={(event) => {
                            const value = Number(event.currentTarget.value);
                            if (!Number.isFinite(value)) return;

                            this.#weekRange.set(Math.min(RANGE_MAX, Math.max(RANGE_MIN, Math.round(value))));
                            this.#rangeTouched.set(true);
                            this.#weekOffset = 0;

                            this.#refreshView();
                        }}
                    />
                </div>

                <div
                    class="bookings"
                    part="bookings"
                    ref={(element) => {
                        this.#bookings = element;

                        // The list of the bookings is a sub-component of the
                        // calendar: it is created once and shown in the
                        // fourth mode.
                        const list = document.createElement('appointment-list') as AppointmentList;
                        list.part.add('appointment-list');
                        list.onAction = (action, detail) =>
                            this.read('onAppointmentAction')(action, detail);

                        this.#bookingsList = list;
                        element.append(list);

                        // The records that arrived before the list existed
                        // are applied now.
                        if (this.#pendingBookings.length) {
                            list.appointments = this.#pendingBookings;
                        }
                    }}
                />
            </div>
        );
    }

    /**
     * Toggles the full screen of the calendar.
     *
     * The dialog lives in the page, so the calendar asks the page to resize
     * it: the component owns the button, the page owns the dialog.
     */
    #toggleMaximize(): void {
        this.read('onMaximize')(!this.#maximized);
        this.#maximized = !this.#maximized;

        const button = this.shadowRoot?.querySelector<HTMLButtonElement>('#maximize-schedule');
        if (!button) return;

        button.setAttribute('aria-pressed', String(this.#maximized));
        button.setAttribute('aria-label', this.#maximized
            ? 'Свернуть расписание'
            : 'Развернуть расписание');
    }

    /** Whether the calendar takes the whole screen. */
    #maximized = false;

    /** The click on the grid: the buttons of the grid carry the action. */
    #onClick(event: MouseEvent): void {
        const button = (event.target as Element | null)?.closest<HTMLElement>('button');
        if (!button) return;

        const { action, view, day, week, openView, eventId, eventDay } = button.dataset;

        if (action === 'prev') this.#navigate(-1);
        else if (action === 'next') this.#navigate(1);
        else if (action === 'today') this.today();
        else if (view) this.mode = view;
        else if (openView) this.#openDateView(day || week, openView);
        else if (day) this.date = day;
        else if (eventId) {
            const record = this.#records().get(eventId);
            if (record) this.read('onEventClick')({ ...record.value }, eventDay);
        }
    }

    /** The arrow keys move the selection between the days of the month. */
    #onKeyDown(event: KeyboardEvent): void {
        const button = (event.target as Element | null)?.closest<HTMLElement>('button.day-cell[data-day]');
        if (!button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

        const steps: Record<string, number> = {
            ArrowLeft: -1,
            ArrowRight: 1,
            ArrowUp: -7,
            ArrowDown: 7,
        };
        const step = steps[event.key];

        if (step === undefined) return;
        event.preventDefault();
        const day = parseDay(button.dataset.day);
        if (!day) return;
        this.date = dateKey(addDays(day, step));
    }

    /** Opens the day or the week of the month view. */
    #openDateView(value: string | undefined, view: string): void {
        if (!value || !parseDay(value) || !['day', 'week'].includes(view)) return;

        this.#monthRef = null;
        this.date = value;
        // Режим возвращается к сетке: из списка записей открыть день
        // или неделю нельзя.
        this.mode = view;

        requestAnimationFrame(() => {
            const target = view === 'week'
                ? [...this.#body.querySelectorAll<HTMLButtonElement>('button[data-open-view="day"]')]
                    .find((button) => button.dataset.day === value)
                : this.#body.querySelector<HTMLElement>('.timeline');
            target?.focus({ preventScroll: true });
        });
    }
}

define('schedule-calendar', ScheduleCalendar);
