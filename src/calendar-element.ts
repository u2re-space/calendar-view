import styles from "./calendar.scss?inline";
import { CwAppointmentList } from "./appointment-list";
import { TimePanel } from "./time-panel";
import {
    addDays,
    addMonths,
    civilDate,
    createFormatters,
    dateKey,
    dayIndex,
    DAY_MINUTES,
    eventTimeLabel,
    HOURS,
    isoWeekNumber,
    midnight,
    MINUTE_MS,
    normalizeEvent,
    packIntervals,
    parseDay,
    POINT_MINUTES,
    timelineInterval,
    todayKey,
    type EventRecord,
} from "./core";
import type {
    Appointment,
    CalendarEvent,
    CalendarFormats,
    CalendarMode,
    CalendarResource,
    CalendarView,
} from "./types";

const VIEWS: readonly CalendarView[] = ["day", "week", "month"];
const MODES: readonly CalendarMode[] = ["day", "week", "month", "bookings", "time"];

const RANGE_MIN = 2;
const RANGE_MAX = 14;
const RANGE_BREAKPOINT = 36;
const RANGE_BREAKPOINT_LARGE = 64;
const PERIODS = 3;

const NAV_LABELS: Record<CalendarView, readonly [string, string]> = {
    day: ["Предыдущий день", "Следующий день"],
    week: ["Предыдущая неделя", "Следующая неделя"],
    month: ["Предыдущий месяц", "Следующий месяц"],
};

interface Signal<T> {
    (): T;
    set(value: T): void;
}

function signal<T>(initial: T, onChange?: () => void): Signal<T> {
    let value = initial;
    const fn = (() => value) as Signal<T>;
    fn.set = (next: T) => {
        value = next;
        onChange?.();
    };
    return fn;
}

function node<T extends HTMLElement = HTMLElement>(
    tag: string,
    className: string,
    text?: string,
    part: string | null = className
): T {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (part) element.setAttribute("part", part);
    if (text !== undefined) element.textContent = text;
    return element as T;
}

function timelineCell(className: string, row: string, column: string, text?: string): HTMLElement {
    const cell = node("div", className, text);
    cell.style.gridRow = row.includes("/") ? row : `${row} / span 1`;
    cell.style.gridColumn = column.includes("/") ? column : `${column} / span 1`;
    return cell;
}

const GRID_RULES =
    typeof CSS !== "undefined" &&
    CSS.supports?.("(row-rule: 1px solid currentColor)") &&
    CSS.supports?.("(column-rule-visibility-items: all)");

function decorateTimeline(
    grid: HTMLElement,
    rows: number,
    columns: number,
    axes = { rows: true, columns: true }
): void {
    const decor = document.createDocumentFragment();
    for (let row = 2; row <= rows; row++) {
        if (axes.rows) {
            const anchor = timelineCell("timeline-snap timeline-snap--row", String(row), "1 / -1");
            anchor.setAttribute("aria-hidden", "true");
            decor.append(anchor);
        }
        if (!GRID_RULES) {
            for (let column = 2; column <= columns; column++) {
                const slot = timelineCell("timeline-slot", String(row), String(column));
                slot.setAttribute("aria-hidden", "true");
                decor.append(slot);
            }
        }
    }
    if (axes.columns) {
        for (let column = 2; column <= columns; column++) {
            const anchor = timelineCell(
                "timeline-snap timeline-snap--column",
                `1 / ${rows + 1}`,
                String(column)
            );
            anchor.setAttribute("aria-hidden", "true");
            decor.append(anchor);
        }
    }
    grid.prepend(decor);
}

function positionInterval(card: HTMLElement, start: number, end: number): void {
    card.style.setProperty("--tl-start", String(start / 60));
    card.style.setProperty("--tl-duration", String((end - start) / 60));
}

type EventsOn = (date: Date) => EventRecord[];

interface MonthRow {
    week: string;
    top: number;
}

interface MonthRef {
    week: string;
    offset: number;
}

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
    today: string;
}

export interface CalendarProps extends Record<string, unknown> {
    events: CalendarEvent[];
    resources: CalendarResource[];
    appointments: Appointment[];
    date: string;
    mode: CalendarMode;
    view: CalendarView;
    weekStart: number;
    locale: string;
    onEventClick: (event: CalendarEvent, date: string | undefined) => void;
    onAppointmentAction: (action: string, detail: { id?: string; client?: string }) => void;
    onDateChange: (date: string) => void;
    onClose: () => void;
    onMaximize: (maximized: boolean) => void;
}

const TAG = "cw-calendar";

export class CwCalendar extends HTMLElement {
    #root: ShadowRoot;
    #props: Record<string, unknown> = {};
    #defaults: CalendarProps = {
        events: [],
        resources: [],
        appointments: [],
        date: dateKey(new Date()),
        mode: "month",
        view: "month",
        weekStart: 1,
        locale: "ru-RU",
        onEventClick: () => {},
        onAppointmentAction: () => {},
        onDateChange: () => {},
        onClose: () => {},
        onMaximize: () => {},
    };

    #records: Signal<Map<string, EventRecord>>;
    #resources: Signal<Map<string, string>>;
    #weekRange: Signal<number>;
    #rangeTouched: Signal<boolean>;

    #state: CalendarState;
    #rendered = "";
    #listed = 0;
    #built = false;
    #connected = false;
    #scheduled = false;
    #menuOpen = false;
    #suppressClick = false;
    #drag: {
        pointerId: number;
        viewport: HTMLElement;
        startX: number;
        startY: number;
        left: number;
        top: number;
        active: boolean;
    } | null = null;

    #period!: HTMLElement;
    #picker!: HTMLInputElement;
    #body!: HTMLElement;
    #bookings!: HTMLElement;
    #bookingsList!: CwAppointmentList;
    #time!: HTMLElement;
    #timePanel!: TimePanel;
    #menu!: HTMLElement;
    #menuButton!: HTMLButtonElement;
    #range!: HTMLElement;
    #rangeInput!: HTMLInputElement;
    #rangeOutput!: HTMLOutputElement;
    #pendingBookings: Appointment[] = [];

    #resizeObserver: ResizeObserver | null = null;
    #viewport: HTMLElement | null = null;
    #weekGrid: HTMLElement | null = null;
    #monthRef: MonthRef | null = null;
    #monthTop = 0;
    #monthCenter = "";
    #weekOffset = 0;
    #dayOffset = 0;
    #stride = 0;
    #appliedRange = 0;
    #locked = false;
    #settling = false;
    #settleTimer: ReturnType<typeof setTimeout> = 0;
    #lockTimer: ReturnType<typeof setTimeout> = 0;

    constructor() {
        super();
        this.#root = this.attachShadow({ mode: "open" });
        this.#records = signal(new Map(), () => this.#requestRender());
        this.#resources = signal(new Map(), () => this.#requestRender());
        this.#weekRange = signal(0, () => this.#requestRender());
        this.#rangeTouched = signal(false, () => this.#requestRender());
        this.#state = {
            date: dateKey(new Date()),
            mode: "month",
            view: "month",
            weekStart: 1,
            locale: "ru-RU",
            records: new Map(),
            resources: new Map(),
            weekRange: 0,
            rangeTouched: false,
            today: todayKey(),
        };
    }

    protected read<K extends keyof CalendarProps>(key: K): CalendarProps[K] {
        const value = key in this.#props ? this.#props[key] : this.#defaults[key];
        return value as CalendarProps[K];
    }

    protected write(key: string, value: unknown): void {
        this.#props[key] = value;
        this.#requestRender();
    }

    #requestRender(): void {
        if (!this.#connected || this.#scheduled) return;
        this.#scheduled = true;
        queueMicrotask(() => {
            this.#scheduled = false;
            if (this.#connected) this.#sync();
        });
    }

    #onDocPointer = (event: PointerEvent): void => {
        if (!this.#menuOpen) return;
        const path = typeof event.composedPath === "function" ? event.composedPath() : [];
        if (path.includes(this)) return;
        this.#setMenuOpen(false);
    };

    #onRootKeyDown = (event: KeyboardEvent): void => {
        if (event.key === "Escape" && this.#menuOpen) {
            event.preventDefault();
            this.#setMenuOpen(false);
            this.#menuButton.focus();
        }
    };

    connectedCallback(): void {
        if (!this.#built) this.#build();
        this.#connected = true;
        if (!this.#resizeObserver && typeof ResizeObserver !== "undefined") {
            this.#resizeObserver = new ResizeObserver(() => this.#onResize());
        }
        this.#resizeObserver?.observe(this);
        this.#timePanel.start();
        document.addEventListener("pointerdown", this.#onDocPointer, true);
        this.#sync();
    }

    disconnectedCallback(): void {
        this.#connected = false;
        this.#resizeObserver?.disconnect();
        this.#resizeObserver = null;
        this.#timePanel?.stop();
        this.#endDrag();
        document.removeEventListener("pointerdown", this.#onDocPointer, true);
    }

    #setMenuOpen(open: boolean): void {
        this.#menuOpen = open;
        if (!this.#menu || !this.#menuButton) return;
        this.#menu.hidden = !open;
        this.#menuButton.setAttribute("aria-expanded", String(open));
    }

    #onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0 || event.pointerType === "touch") return;
        const target = event.target as Element | null;
        const viewport = target?.closest<HTMLElement>(".month-view, .timeline");
        if (!viewport) return;
        this.#suppressClick = false;
        this.#drag = {
            pointerId: event.pointerId,
            viewport,
            startX: event.clientX,
            startY: event.clientY,
            left: viewport.scrollLeft,
            top: viewport.scrollTop,
            active: false,
        };
        window.addEventListener("pointermove", this.#onPointerMove, { passive: false });
        window.addEventListener("pointerup", this.#onPointerUp);
        window.addEventListener("pointercancel", this.#onPointerUp);
    };

    #onPointerMove = (event: PointerEvent): void => {
        const drag = this.#drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.active) {
            if (Math.hypot(dx, dy) < 4) return;
            drag.active = true;
            this.#body.classList.add("calendar-drag-active");
            try {
                window.getSelection()?.removeAllRanges();
            } catch {
                /* selection optional */
            }
        }
        event.preventDefault();
        const viewport = drag.viewport.isConnected ? drag.viewport : this.#viewport;
        if (!viewport) return;
        if (viewport !== drag.viewport) {
            drag.viewport = viewport;
            drag.startX = event.clientX;
            drag.startY = event.clientY;
            drag.left = viewport.scrollLeft;
            drag.top = viewport.scrollTop;
            return;
        }
        viewport.scrollLeft = drag.left - dx;
        viewport.scrollTop = drag.top - dy;
    };

    #onPointerUp = (event: PointerEvent): void => {
        const drag = this.#drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        const wasActive = drag.active;
        this.#endDrag();
        if (wasActive) {
            this.#suppressClick = true;
            window.setTimeout(() => {
                this.#suppressClick = false;
            }, 0);
        }
    };

    #endDrag(): void {
        if (!this.#drag) return;
        this.#drag = null;
        this.#body?.classList.remove("calendar-drag-active");
        window.removeEventListener("pointermove", this.#onPointerMove);
        window.removeEventListener("pointerup", this.#onPointerUp);
        window.removeEventListener("pointercancel", this.#onPointerUp);
    }

    #build(): void {
        this.#root.innerHTML = `<style>${styles}</style>
<div class="shell" part="shell">
    <header class="toolbar" part="toolbar">
        <div class="toolbar__primary" part="toolbar-primary">
            <h2 id="period" part="period" aria-live="polite" aria-atomic="true"></h2>
        </div>
        <div class="toolbar__secondary" part="toolbar-secondary">
            <div class="control-group mode" role="group" aria-label="Режим календаря">
                <button type="button" part="button view-button" data-view="day" aria-label="День" title="День"><ui-icon icon="calendar"></ui-icon></button>
                <button type="button" part="button view-button" data-view="week" aria-label="Неделя" title="Неделя"><ui-icon icon="calendar-dot"></ui-icon></button>
                <button type="button" part="button view-button" data-view="month" aria-label="Месяц" title="Месяц"><ui-icon icon="calendar-dots"></ui-icon></button>
                <button type="button" part="button view-button" data-view="bookings" aria-label="Записи" title="Записи"><ui-icon icon="rows"></ui-icon></button>
                <button type="button" part="button view-button" data-view="time" aria-label="Время" title="Время"><ui-icon icon="clock"></ui-icon></button>
            </div>
            <div class="spacing"></div>
            <div class="control-group switch" role="group" aria-label="Навигация по календарю">
                <button type="button" part="button" data-action="prev" aria-label="Назад">‹</button>
                <input type="date" part="date-input" aria-label="Перейти к дате" />
                <button type="button" part="button" data-action="next" aria-label="Вперёд">›</button>
            </div>
            <div class="menu" part="menu">
                <button type="button" class="toolbar-menu__btn" data-action="menu" aria-haspopup="menu" aria-expanded="false" aria-label="Меню" title="Меню">
                    <ui-icon icon="dots-three" aria-hidden="true"></ui-icon>
                </button>
                <div class="toolbar-menu" role="menu" hidden>
                    <button type="button" role="menuitem" data-action="today">
                        <ui-icon icon="calendar-check" aria-hidden="true"></ui-icon><span>Сегодня</span>
                    </button>
                    <button type="button" role="menuitem" data-action="print">
                        <ui-icon icon="printer" aria-hidden="true"></ui-icon><span>Печать</span>
                    </button>
                </div>
            </div>
        </div>
    </header>
    <div class="content" part="content">
        <div id="body" part="body"></div>
        <div class="week-range" part="range" hidden>
            <label class="week-range__label" for="range-days">
                <span class="week-range__text">Дней в неделе</span>
                <output class="week-range__value" for="range-days"></output>
            </label>
            <input class="week-range__input" type="range" id="range-days" min="${RANGE_MIN}" max="${RANGE_MAX}" step="1" aria-label="Количество дней в недельном режиме" />
        </div>
        <div class="bookings" part="bookings" hidden></div>
        <div class="time" part="time" hidden></div>
    </div>
</div>`;

        this.#period = this.#root.querySelector<HTMLElement>("#period")!;
        this.#picker = this.#root.querySelector<HTMLInputElement>(".switch input[type=date]")!;
        this.#body = this.#root.querySelector<HTMLElement>("#body")!;
        this.#bookings = this.#root.querySelector<HTMLElement>(".bookings")!;
        this.#time = this.#root.querySelector<HTMLElement>(".time")!;
        this.#menu = this.#root.querySelector<HTMLElement>(".toolbar-menu")!;
        this.#menuButton = this.#root.querySelector<HTMLButtonElement>(".toolbar-menu__btn")!;
        this.#range = this.#root.querySelector<HTMLElement>(".week-range")!;
        this.#rangeInput = this.#root.querySelector<HTMLInputElement>(".week-range__input")!;
        this.#rangeOutput = this.#root.querySelector<HTMLOutputElement>(".week-range__value")!;

        const list = document.createElement("cw-appointment-list") as CwAppointmentList;
        list.setAttribute("part", "appointment-list");
        list.onAction = (action, detail) => this.read("onAppointmentAction")(action, detail);
        this.#bookingsList = list;
        this.#bookings.append(list);
        if (this.#pendingBookings.length) list.appointments = this.#pendingBookings;

        this.#timePanel = new TimePanel();
        this.#timePanel.mount(this.#time);

        this.#root.addEventListener("click", (event) => this.#onClick(event));
        this.#root.addEventListener(
            "click",
            (event) => {
                if (!this.#suppressClick) return;
                event.preventDefault();
                event.stopPropagation();
                this.#suppressClick = false;
            },
            true
        );
        this.#body.addEventListener("pointerdown", this.#onPointerDown);
        this.#root.addEventListener("keydown", this.#onRootKeyDown);
        this.#body.addEventListener("keydown", (event) => this.#onKeyDown(event));
        this.#picker.addEventListener("change", () => {
            if (parseDay(this.#picker.value)) this.date = this.#picker.value;
            else this.#picker.value = this.read("date");
        });
        this.#rangeInput.addEventListener("input", () => {
            const value = Number(this.#rangeInput.value);
            if (!Number.isFinite(value)) return;
            this.#weekRange.set(Math.min(RANGE_MAX, Math.max(RANGE_MIN, Math.round(value))));
            this.#rangeTouched.set(true);
            this.#weekOffset = 0;
            this.#refreshView();
        });
        this.#built = true;
    }

    get events(): CalendarEvent[] {
        return [...this.#records().values()].map(({ value }) => ({ ...value }));
    }

    set events(values: Partial<CalendarEvent>[]) {
        if (!Array.isArray(values)) throw new TypeError("Ожидается массив событий.");
        const next = new Map<string, EventRecord>();
        for (const value of values) {
            const record = normalizeEvent(value);
            const { id } = record.value;
            if (next.has(id)) throw new RangeError(`Повторяющийся id: ${id}`);
            next.set(id, record);
        }
        this.#records.set(next);
    }

    get resources(): CalendarResource[] {
        return [...this.#resources().entries()].map(([id, title]) => ({ id, title }));
    }

    set resources(values: Partial<CalendarResource>[]) {
        if (!Array.isArray(values)) throw new TypeError("Ожидается массив сотрудников.");
        const next = new Map<string, string>();
        for (const value of values) {
            const { id, title } = value ?? {};
            if (typeof id !== "string" || !id.trim() || typeof title !== "string" || !title.trim()) {
                throw new TypeError("У сотрудника должны быть непустые строковые id и title.");
            }
            if (next.has(id)) throw new RangeError(`Повторяющийся id сотрудника: ${id}`);
            next.set(id, title);
        }
        this.#resources.set(next);
    }

    get appointments(): Appointment[] {
        return this.read("appointments").map((appointment) => ({ ...appointment }));
    }

    set appointments(values: Partial<Appointment>[]) {
        if (!Array.isArray(values)) throw new TypeError("Ожидается массив записей.");
        const appointments: Appointment[] = values.map((value) => ({
            id: String(value?.id ?? ""),
            date: String(value?.date ?? ""),
            time: value?.time ?? null,
            allDay: Boolean(value?.allDay),
            service: String(value?.service ?? ""),
            master: String(value?.master ?? ""),
            client: String(value?.client ?? ""),
            status: value?.status === "done" || value?.status === "cancelled" ? value.status : "scheduled",
        }));
        this.write("appointments", appointments);
        this.#syncBookings(appointments);
    }

    #syncBookings(appointments: Appointment[]): void {
        if (!this.#bookingsList) {
            this.#pendingBookings = appointments;
            return;
        }
        this.#bookingsList.appointments = appointments;
    }

    get date(): string {
        return this.read("date");
    }

    set date(value: string) {
        if (!parseDay(value)) throw new RangeError("Ожидается дата YYYY-MM-DD.");
        this.write("date", value);
        this.#monthRef = null;
    }

    get mode(): CalendarMode {
        return this.read("mode");
    }

    set mode(value: string) {
        if (!MODES.includes(value as CalendarMode)) {
            throw new RangeError("Режим: day, week, month, bookings или time.");
        }
        this.write("mode", value as CalendarMode);
        if (value !== "bookings" && value !== "time") this.write("view", value as CalendarView);
        this.#monthRef = null;
        this.#setMenuOpen(false);
    }

    get view(): CalendarView {
        return this.read("view");
    }

    set view(value: string) {
        if (!VIEWS.includes(value as CalendarView)) throw new RangeError("Режим: day, week или month.");
        this.write("view", value as CalendarView);
        this.write("mode", value as CalendarMode);
        this.#monthRef = null;
    }

    get weekStart(): number {
        return this.read("weekStart");
    }

    set weekStart(value: number) {
        if (!Number.isInteger(value) || value < 0 || value > 6) {
            throw new RangeError("Начало недели: от 0 (воскресенье) до 6 (суббота).");
        }
        this.write("weekStart", value);
        this.#monthRef = null;
    }

    get locale(): string {
        return this.read("locale");
    }

    set locale(value: string) {
        this.write("locale", value);
    }

    get range(): { start: string; end: string } {
        const { start, end } = this.#bounds();
        return { start: dateKey(start), end: dateKey(end) };
    }

    get onEventClick(): (event: CalendarEvent, date: string | undefined) => void {
        return this.read("onEventClick");
    }
    set onEventClick(value: (event: CalendarEvent, date: string | undefined) => void) {
        this.write("onEventClick", value);
    }

    get onAppointmentAction(): (action: string, detail: { id?: string; client?: string }) => void {
        return this.read("onAppointmentAction");
    }
    set onAppointmentAction(value: (action: string, detail: { id?: string; client?: string }) => void) {
        this.write("onAppointmentAction", value);
    }

    get onDateChange(): (date: string) => void {
        return this.read("onDateChange");
    }
    set onDateChange(value: (date: string) => void) {
        this.write("onDateChange", value);
    }

    get onClose(): () => void {
        return this.read("onClose");
    }
    set onClose(value: () => void) {
        this.write("onClose", value);
    }

    get onMaximize(): (maximized: boolean) => void {
        return this.read("onMaximize");
    }
    set onMaximize(value: (maximized: boolean) => void) {
        this.write("onMaximize", value);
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
        if (!Number.isInteger(amount)) throw new TypeError("Шаг должен быть целым числом.");
        if (amount === 0) return;
        const date = parseDay(this.read("date"));
        if (!date) return;
        if (this.read("view") !== "month") {
            const step = this.read("view") === "week" ? this.#weekDays() : 1;
            this.date = dateKey(addDays(date, amount * step));
            return;
        }
        this.date = dateKey(addMonths(date, amount));
    }

    #sync(): void {
        const state: CalendarState = {
            date: this.read("date"),
            mode: this.read("mode"),
            view: this.read("view"),
            weekStart: this.read("weekStart"),
            locale: this.read("locale"),
            records: this.#records(),
            resources: this.#resources(),
            weekRange: this.#weekRange(),
            rangeTouched: this.#rangeTouched(),
            today: todayKey(),
        };
        const changed = state.date !== this.#rendered;
        this.#rendered = state.date;
        this.#state = state;
        this.#render(state);
        if (changed) this.read("onDateChange")(state.date);
    }

    #startOfWeek(date: Date, state: CalendarState = this.#state): Date {
        return addDays(date, -((date.getDay() - state.weekStart + 7) % 7));
    }

    #weekPeriod(date: Date, range: number, state: CalendarState = this.#state): Date {
        const start = this.#startOfWeek(date, state);
        const offset = Math.floor((dayIndex(date) - dayIndex(start)) / range);
        return addDays(start, offset * range);
    }

    #weekDays(state: CalendarState = this.#state): number {
        return state.rangeTouched ? state.weekRange : this.#defaultRange();
    }

    #defaultRange(): number {
        const width = this.#containerWidth();
        if (!width) return 7;
        const rem = this.#rem();
        if (width < RANGE_BREAKPOINT * rem) return RANGE_MIN;
        if (width >= RANGE_BREAKPOINT_LARGE * rem) return RANGE_MAX;
        return 7;
    }

    #containerWidth(): number {
        const shell = this.#root.querySelector<HTMLElement>(".shell");
        if (!shell) return this.getBoundingClientRect().width;
        const style = getComputedStyle(shell);
        return (
            shell.clientWidth -
            (parseFloat(style.paddingLeft) || 0) -
            (parseFloat(style.paddingRight) || 0)
        );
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
        if (view === "day") return { start: date, end: addDays(date, 1) };
        if (view === "week") {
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
        return createFormatters(locale);
    }

    #title(formats: CalendarFormats, state: CalendarState): string {
        if (state.mode === "bookings") return "Записи";
        if (state.mode === "time") return "Время";
        const view = state.view;
        const date = parseDay(state.date);
        if (!date) return "";
        const { start, end } = this.#bounds(state);
        const last = addDays(end, -1);
        return view === "month"
            ? formats.month.format(date)
            : view === "day"
              ? formats.full.format(date)
              : formats.range.formatRange?.(start, last) ??
                    `${formats.range.format(start)} — ${formats.range.format(last)}`;
    }

    #render(state: CalendarState): void {
        const formats = this.#formatters(state.locale);
        this.#period.textContent = this.#title(formats, state);
        if (this.#picker.value !== state.date) this.#picker.value = state.date;

        const isGrid = state.mode !== "bookings" && state.mode !== "time";
        const switchGroup = this.#root.querySelector<HTMLElement>(".control-group.switch");
        switchGroup?.toggleAttribute("hidden", !isGrid);
        this.#range.hidden = state.mode !== "week";
        this.#root.querySelectorAll<HTMLElement>("[data-view]").forEach((button) => {
            button.setAttribute("aria-pressed", String(button.dataset.view === state.mode));
        });

        const [prev, next] = NAV_LABELS[state.mode === "bookings" || state.mode === "time" ? "month" : state.view];
        this.#root.querySelector('[data-action="prev"]')?.setAttribute("aria-label", prev);
        this.#root.querySelector('[data-action="next"]')?.setAttribute("aria-label", next);
        this.#renderBody(formats, state.today);
    }

    #renderBody(formats: CalendarFormats, today: string): void {
        const mode = this.read("mode");
        const isBookings = mode === "bookings";
        const isTime = mode === "time";
        const previous = this.#body.firstElementChild;
        const focused = this.#root.activeElement;

        this.#body.replaceChildren();
        this.#body.hidden = isBookings || isTime;
        this.#bookings.hidden = !isBookings;
        this.#time.hidden = !isTime;
        this.#timePanel.setVisible(isTime);

        if (isTime) {
            this.#afterRender();
            return;
        }

        if (isBookings) {
            this.#afterRender();
            return;
        }

        const view = this.read("view");
        const eventsOn = this.#eventsOn();
        const { start } = this.#bounds();
        const content = document.createDocumentFragment();
        let viewport: HTMLElement;

        if (view === "month") {
            viewport = this.#monthView(start, eventsOn, formats, today);
            const date = parseDay(this.read("date"));
            content.append(viewport, this.#agenda(date ?? start, eventsOn(date ?? start), formats));
        } else if (view === "week") {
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
        } else if (focused instanceof HTMLElement && focused.matches("button[data-day]")) {
            const selected = viewport.querySelector<HTMLElement>('button[data-day][aria-pressed="true"]');
            const same = viewport.querySelector<HTMLElement>(`button[data-day="${focused.dataset.day}"]`);
            (selected ?? same)?.focus({ preventScroll: true });
        } else if (focused instanceof HTMLElement && focused.dataset.eventId) {
            [...viewport.querySelectorAll<HTMLButtonElement>("button[data-event-id]")]
                .find(
                    (button) =>
                        button.dataset.eventId === focused.dataset.eventId &&
                        button.dataset.eventDay === focused.dataset.eventDay &&
                        button.getClientRects().length > 0
                )
                ?.focus({ preventScroll: true });
        }

        this.#afterRender();
    }

    #refreshView(): void {
        const state = this.#state;
        if (state.mode === "bookings" || state.mode === "time") return;
        const view = state.view;
        const formats = this.#formatters(state.locale);
        const eventsOn = this.#eventsOn(state);
        const { start } = this.#bounds(state);
        const today = state.today;
        const viewport =
            view === "month"
                ? this.#monthView(start, eventsOn, formats, today)
                : view === "week"
                  ? this.#weekView(start, eventsOn, formats, today)
                  : this.#dayView(start, eventsOn, formats);
        this.#viewport?.replaceWith(viewport);
        this.#viewport = viewport;
        this.#appliedRange = this.#weekDays(state);
        if (view === "week") {
            this.#rangeInput.value = String(this.#weekDays(state));
            this.#rangeOutput.textContent = String(this.#weekDays(state));
        }
        this.#applyLayout();
    }

    #eventsOn(state: CalendarState = this.#state): EventsOn {
        const records = [...state.records.values()].sort(
            (a, b) => Number(b.value.allDay) - Number(a.value.allDay) || a.startMs - b.startMs
        );
        return (date) => {
            const from = midnight(date);
            const to = midnight(addDays(date, 1));
            return records.filter(
                ({ startMs, endMs }) => startMs < to && (endMs === null ? startMs >= from : endMs > from)
            );
        };
    }

    #afterRender(): void {
        this.#locked = false;
        this.#appliedRange = this.#weekDays();
        this.#applyLayout();
    }

    #applyLayout(): void {
        this.#settling = true;
        this.#layout();
        const run = () => {
            try {
                this.#layout();
            } catch (error) {
                console.error("[cw-calendar]", error);
            } finally {
                this.#settling = false;
                this.#unlock();
            }
        };
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
        else setTimeout(run, 0);
        clearTimeout(this.#settleTimer);
        this.#settleTimer = setTimeout(() => {
            this.#settling = false;
            this.#unlock();
        }, 150);
    }

    #unlock(): void {
        clearTimeout(this.#lockTimer);
        this.#lockTimer = setTimeout(() => {
            this.#locked = false;
        }, 400);
    }

    #layout(): void {
        const mode = this.read("mode");
        if (mode === "bookings" || mode === "time") return;
        const view = this.read("view");
        if (view === "week") this.#layoutWeek();
        else if (view === "month") this.#layoutMonth();
        else this.#layoutDay();
    }

    #layoutWeek(): void {
        const grid = this.#weekGrid;
        const viewport = this.#viewport;
        if (!grid || !viewport) return;
        if (!viewport.clientWidth) return;
        const range = this.#weekDays();
        const corner = grid.querySelector<HTMLElement>(".timeline-axis--corner");
        const axisWidth = corner ? corner.offsetWidth : 0;
        const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
        const available = viewport.clientWidth - axisWidth - (range - 1) * gap;
        const width = Math.max(2.5 * this.#rem(), available / range);
        grid.style.setProperty("--tl-week-day", `${width}px`);
        viewport.style.scrollPaddingInlineStart = `${axisWidth}px`;
        this.#stride = width + gap;
        viewport.scrollLeft = Math.max(0, (range + this.#weekOffset) * this.#stride);
    }

    #layoutMonth(): void {
        const viewport = this.#viewport;
        const header = viewport?.querySelector(".weekdays");
        if (!header || !viewport?.clientHeight) return;
        const headerHeight = header.getBoundingClientRect().height;
        viewport.style.scrollPaddingBlockStart = `${headerHeight}px`;
        const rows = this.#monthRows(viewport, headerHeight);
        const saved = rows.find((row) => row.week === this.#monthRef?.week);
        const firstWeek = dateKey(this.#bounds().start);
        const target = saved ?? rows.find((row) => row.week === firstWeek);
        if (!target) return;
        const offset = saved ? (this.#monthRef?.offset ?? 0) : 0;
        viewport.scrollTo({ top: target.top + offset, behavior: "instant" as ScrollBehavior });
        this.#monthTop = viewport.scrollTop;
        const row = this.#monthRowAt(rows, this.#monthTop);
        this.#monthRef = { week: row.week, offset: this.#monthTop - row.top };
    }

    #layoutDay(): void {
        const viewport = this.#viewport;
        if (!viewport) return;
        const inline = this.#dayAxis() === "inline";
        const strip = viewport.querySelector(inline ? ".day-strip--inline" : ".day-strip--block");
        const current = strip?.querySelector<HTMLElement>('.day-block[data-current="true"]');
        if (!current) return;
        if (inline) viewport.scrollLeft = Math.max(0, current.offsetLeft + this.#dayOffset);
        else viewport.scrollTop = Math.max(0, current.offsetTop + this.#dayOffset);
    }

    #dayAxis(): "inline" | "block" {
        const strip = this.#viewport?.querySelector(".day-strip--inline");
        if (!strip) return "inline";
        return getComputedStyle(strip).display === "none" ? "block" : "inline";
    }

    #onScroll(): void {
        if (this.#locked || this.#settling) return;
        const viewport = this.#viewport;
        if (!viewport) return;
        const view = this.read("view");
        if (view === "week") this.#onWeekScroll(viewport);
        else if (view === "day") this.#onDayScroll(viewport);
    }

    #onWeekScroll(viewport: HTMLElement): void {
        const stride = this.#stride;
        if (!stride) return;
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
        if (viewport !== this.#viewport || this.read("view") !== "month") return;
        const max = viewport.scrollHeight - viewport.clientHeight;
        if (max <= 0 || !viewport.clientHeight) return;
        const top = Math.max(0, Math.min(max, viewport.scrollTop));
        if (top === this.#monthTop) return;
        const down = top > this.#monthTop;
        const header = viewport.querySelector(".weekdays");
        if (!header) return;
        const headerHeight = header.getBoundingClientRect().height;
        const rows = this.#monthRows(viewport, headerHeight);
        if (rows.length < 2) return;
        this.#monthTop = top;
        const row = this.#monthRowAt(rows, top);
        this.#monthRef = { week: row.week, offset: top - row.top };
        const week = parseDay(row.week);
        if (!week) return;
        const focus = addDays(week, 6);
        if (dateKey(focus).slice(0, 7) !== this.read("date").slice(0, 7)) {
            this.#focusMonth(focus);
        }
        if (viewport !== this.#viewport || this.read("view") !== "month") return;
        const margin = Math.min(rows[1]!.top - rows[0]!.top, max / 4);
        const distance = down ? max - top : top;
        if (distance <= margin && this.read("date").slice(0, 7) !== this.#monthCenter) {
            this.#rebaseMonth(viewport);
        }
    }

    #rebaseMonth(viewport: HTMLElement): void {
        const grid = viewport.querySelector(".month-grid");
        if (!grid) return;
        const focused = this.#root.activeElement;
        const next = this.#monthGrid(
            this.#eventsOn(this.#state),
            this.#formatters(this.#state.locale),
            dateKey(new Date())
        );
        grid.replaceWith(next);
        this.#layoutMonth();
        if (focused && grid.contains(focused)) {
            const day = (focused as HTMLElement).dataset.day;
            const week = (focused as HTMLElement).dataset.week;
            const same = day
                ? next.querySelector<HTMLElement>(`[data-day="${day}"]`)
                : week
                  ? next.querySelector<HTMLElement>(`[data-week="${week}"]`)
                  : null;
            (same ?? viewport).focus({ preventScroll: true });
        }
    }

    #focusMonth(date: Date): void {
        const state = this.#state;
        const anchor = parseDay(state.date);
        if (!anchor) return;
        const year = date.getFullYear();
        const month = date.getMonth();
        const last = civilDate(year, month + 1, 0).getDate();
        const next = dateKey(civilDate(year, month, Math.min(anchor.getDate(), last)));
        if (!parseDay(next)) return;
        const nextState = { ...state, date: next };
        this.#props.date = next;
        this.#state = nextState;
        this.#rendered = next;
        const formats = this.#formatters(state.locale);
        this.#paintFocus(nextState);
        this.#period.textContent = this.#title(formats, nextState);
        this.#picker.value = next;
        const selected = parseDay(next);
        if (!selected) return;
        if (this.#viewport) {
            const { start } = this.#bounds(nextState);
            this.#viewport.dataset.timeline = `month:${dateKey(start)}`;
        }
        this.#body
            .querySelector(".agenda")
            ?.replaceWith(this.#agenda(selected, this.#eventsOn(state)(selected), formats));
        this.read("onDateChange")(next);
    }

    #paintFocus(state: CalendarState = this.#state): void {
        const grid = this.#viewport?.querySelector(".month-grid");
        if (!grid) return;
        const anchor = parseDay(state.date);
        if (!anchor) return;
        const year = anchor.getFullYear();
        const month = anchor.getMonth();
        const selected = state.date;
        for (const cell of grid.querySelectorAll<HTMLElement>(".day-cell[data-day]")) {
            const day = parseDay(cell.dataset.day);
            if (!day) continue;
            cell.classList.toggle("outside", day.getMonth() !== month || day.getFullYear() !== year);
            const pressed = cell.dataset.day === selected;
            cell.setAttribute("aria-pressed", String(pressed));
            cell.tabIndex = pressed ? 0 : -1;
        }
    }

    #onDayScroll(viewport: HTMLElement): void {
        const inline = this.#dayAxis() === "inline";
        if (inline ? viewport.scrollWidth <= viewport.clientWidth : viewport.scrollHeight <= viewport.clientHeight) {
            return;
        }
        const strip = viewport.querySelector(inline ? ".day-strip--inline" : ".day-strip--block");
        const blocks = [...(strip?.querySelectorAll<HTMLElement>(".day-block") ?? [])];
        const index = blocks.findIndex((block) => block.dataset.current === "true");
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

    #shiftWeek(direction: number): void {
        if (this.#locked) return;
        const range = this.#weekDays();
        const date = parseDay(this.read("date"));
        if (!date) return;
        const start = this.#weekPeriod(date, range);
        this.#weekOffset = 0;
        this.#locked = true;
        this.date = dateKey(addDays(start, direction * range));
    }

    #navigate(direction: number): void {
        const mode = this.read("mode");
        if (mode === "bookings" || mode === "time") return;
        if (this.read("view") !== "month" && this.#scrollToPeriod(direction)) return;
        this.shift(direction);
    }

    #scrollToPeriod(direction: number): boolean {
        const viewport = this.#viewport;
        if (!viewport) return false;
        const view = this.read("view");
        if (view === "week") {
            const stride = this.#stride;
            if (!stride) return false;
            const range = this.#weekDays();
            const left = direction > 0 ? range * 2 * stride : 0;
            viewport.scrollTo({ left, behavior: "smooth" });
            return true;
        }
        const inline = this.#dayAxis() === "inline";
        const strip = viewport.querySelector(inline ? ".day-strip--inline" : ".day-strip--block");
        const blocks = [...(strip?.querySelectorAll<HTMLElement>(".day-block") ?? [])];
        const index = blocks.findIndex((block) => block.dataset.current === "true");
        const target = blocks[index + direction] as HTMLElement | undefined;
        if (!target) return false;
        viewport.scrollTo({
            left: inline ? target.offsetLeft : viewport.scrollLeft,
            top: inline ? viewport.scrollTop : target.offsetTop,
            behavior: "smooth",
        });
        return true;
    }

    #shiftDay(direction: number): void {
        if (this.#locked) return;
        const date = parseDay(this.read("date"));
        if (!date) return;
        this.#dayOffset = 0;
        this.#locked = true;
        this.date = dateKey(addDays(date, direction));
    }

    #onResize(): void {
        if (!this.isConnected) return;
        const mode = this.read("mode");
        if (mode === "bookings" || mode === "time") return;
        if (this.read("view") === "week" && this.#weekDays() !== this.#appliedRange) {
            this.#weekOffset = 0;
            this.#refreshView();
            return;
        }
        this.#applyLayout();
    }

    #weekView(start: Date, eventsOn: EventsOn, formats: CalendarFormats, today: string): HTMLElement {
        const viewport = node("div", "timeline timeline--week");
        viewport.dataset.timeline = `week:${dateKey(start)}:${this.#weekDays()}`;
        viewport.tabIndex = 0;
        viewport.setAttribute("role", "region");
        viewport.setAttribute("aria-label", `Расписание с ${formats.full.format(start)}`);
        const grid = node("div", "timeline-grid timeline-grid--week", undefined, "timeline-grid");
        this.#weekGrid = grid;
        this.#weekTimeline(grid, start, eventsOn, formats, today);
        viewport.append(grid);
        viewport.addEventListener("scroll", () => this.#onScroll(), { passive: true });
        return viewport;
    }

    #weekTimeline(
        grid: HTMLElement,
        start: Date,
        eventsOn: EventsOn,
        formats: CalendarFormats,
        today: string
    ): void {
        const range = this.#weekDays();
        const days = Array.from({ length: range * PERIODS }, (_, index) => addDays(start, index - range));
        const allDayRows = Math.max(
            0,
            ...days.map((date) => eventsOn(date).filter(({ value }) => value.allDay).length)
        );
        const timeRow = allDayRows + 2;
        const rows = timeRow + HOURS - 1;
        grid.style.gridTemplateColumns = `var(--tl-axis) repeat(${days.length}, var(--tl-week-day))`;
        grid.style.minInlineSize = "0";
        grid.style.gridTemplateRows = [
            "var(--tl-header)",
            allDayRows ? `repeat(${allDayRows}, var(--tl-lane))` : "",
            `repeat(${HOURS}, calc(var(--tl-week-hour) - 1px))`,
        ]
            .filter(Boolean)
            .join(" ");
        decorateTimeline(grid, rows, days.length + 1);

        const corner = timelineCell("timeline-axis timeline-axis--corner", "1", "1", "Время");
        corner.setAttribute("part", "timeline-corner");
        grid.append(corner);
        if (allDayRows) {
            grid.append(timelineCell("timeline-axis timeline-axis--side", `2 / ${timeRow}`, "1", "Весь день"));
        }
        for (let hour = 0; hour < HOURS; hour++) {
            grid.append(
                timelineCell(
                    "timeline-axis timeline-axis--side",
                    String(timeRow + hour),
                    "1",
                    formats.hour.format(hour * 60 * MINUTE_MS)
                )
            );
        }

        days.forEach((date, index) => {
            const column = index + 2;
            const records = eventsOn(date);
            const allDay = records.filter(({ value }) => value.allDay);
            const head = node(
                "button",
                "timeline-axis timeline-axis--head timeline-day-heading",
                formats.short.format(date)
            );
            head.setAttribute("type", "button");
            head.style.gridRow = "1";
            head.style.gridColumn = String(column);
            head.dataset.day = dateKey(date);
            head.dataset.openView = "day";
            head.setAttribute("part", "timeline-day-heading");
            head.setAttribute(
                "aria-label",
                `${formats.short.format(date)}. ${formats.full.format(date)}. Открыть день.`
            );
            head.setAttribute("title", `${formats.full.format(date)}. Открыть день`);
            if (dateKey(date) === today) head.setAttribute("aria-current", "date");
            grid.append(head);

            allDay.forEach((record, lane) => {
                const card = this.#timelineEvent(date, record, formats, this.#staffName(record));
                card.style.gridRow = `${lane + 2} / ${lane + 3}`;
                card.style.gridColumn = `${column} / ${column + 1}`;
                grid.append(card);
            });

            const from = midnight(date);
            const to = midnight(addDays(date, 1));
            const groups = packIntervals(
                records
                    .filter(({ value }) => !value.allDay)
                    .map((record) => timelineInterval(record, from, to))
            );
            for (const { items, ends } of groups) {
                for (const { record, start, end, lane } of items) {
                    const card = this.#timelineEvent(date, record, formats, this.#staffName(record));
                    card.style.gridRow = `${timeRow} / ${rows + 1}`;
                    card.style.gridColumn = `${column} / ${column + 1}`;
                    card.style.setProperty("--tl-lane-start", `${(100 * lane) / ends.length}%`);
                    card.style.setProperty("--tl-lane-width", `${100 / ends.length}%`);
                    positionInterval(card, start, end);
                    grid.append(card);
                }
            }
        });
    }

    #staffList(recordLists: EventRecord[][], state: CalendarState = this.#state): Array<[string | null, string]> {
        const staff = new Map<string | null, string>(state.resources);
        for (const records of recordLists) {
            for (const record of records) {
                const id = record.value.resourceId ?? null;
                if (!staff.has(id)) staff.set(id, id ?? "Без сотрудника");
            }
        }
        if (!staff.size) staff.set(null, "Без сотрудника");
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

    #dayView(start: Date, eventsOn: EventsOn, formats: CalendarFormats): HTMLElement {
        const viewport = node("div", "timeline timeline--day");
        viewport.dataset.timeline = `day:${dateKey(start)}`;
        viewport.tabIndex = 0;
        viewport.setAttribute("role", "region");
        viewport.setAttribute("aria-label", `Расписание на ${formats.full.format(start)}`);
        const days = Array.from({ length: PERIODS }, (_, index) => addDays(start, index - 1));
        const lists = days.map((date) => eventsOn(date));
        const staff = this.#staffList(lists);
        const inline = node("div", "day-strip day-strip--inline");
        const block = node("div", "day-strip day-strip--block");
        days.forEach((date, index) => {
            const current = index === 1;
            inline.append(this.#dayBlock(date, lists[index] ?? [], formats, staff, current));
            block.append(this.#mobileDayBlock(date, lists[index] ?? [], formats, staff, current));
        });
        viewport.append(inline, block);
        viewport.addEventListener("scroll", () => this.#onScroll(), { passive: true });
        return viewport;
    }

    #dayBlock(
        date: Date,
        records: EventRecord[],
        formats: CalendarFormats,
        staff: Array<[string | null, string]>,
        current: boolean
    ): HTMLElement {
        const block = node("div", "day-block day-block--inline");
        if (current) block.dataset.current = "true";
        const grid = node("div", "timeline-grid timeline-grid--day", undefined, "timeline-grid");
        block.append(grid);
        const corner = timelineCell("timeline-axis timeline-axis--corner", "1", "1", "Персонал");
        corner.setAttribute("part", "timeline-corner");
        grid.append(corner);
        for (let hour = 0; hour < HOURS; hour++) {
            grid.append(
                timelineCell(
                    "timeline-axis timeline-axis--head",
                    "1",
                    String(hour + 2),
                    formats.hour.format(hour * 60 * MINUTE_MS)
                )
            );
        }
        const byStaff = this.#groupByStaff(records);
        const from = midnight(date);
        const to = midnight(addDays(date, 1));
        let row = 2;
        for (const [id, title] of staff) {
            const assigned = byStaff.get(id) ?? [];
            const allDay = assigned.filter(({ value }) => value.allDay);
            const groups = packIntervals(
                assigned
                    .filter(({ value }) => !value.allDay)
                    .map((record) => timelineInterval(record, from, to))
            );
            const lanes = Math.max(allDay.length ? 0 : 1, ...groups.map(({ ends }) => ends.length));
            const lastRow = row + allDay.length + lanes;
            const label = timelineCell(
                "timeline-axis timeline-axis--side timeline-axis--staff",
                `${row} / ${lastRow}`,
                "1",
                title
            );
            label.setAttribute("title", title);
            grid.append(label);
            allDay.forEach((record, index) => {
                const card = this.#timelineEvent(date, record, formats, title);
                const track = row + index;
                card.style.gridRow = `${track} / ${track + 1}`;
                card.style.gridColumn = "2 / -1";
                grid.append(card);
            });
            for (const { items } of groups) {
                for (const { record, start, end, lane } of items) {
                    const card = this.#timelineEvent(date, record, formats, title);
                    const track = row + allDay.length + lane;
                    card.style.gridRow = `${track} / ${track + 1}`;
                    card.style.gridColumn = "2 / -1";
                    positionInterval(card, start, end);
                    grid.append(card);
                }
            }
            row = lastRow;
        }
        decorateTimeline(grid, row - 1, HOURS + 1, { rows: true, columns: false });
        return block;
    }

    #mobileDayBlock(
        date: Date,
        records: EventRecord[],
        formats: CalendarFormats,
        staff: Array<[string | null, string]>,
        current: boolean
    ): HTMLElement {
        const block = node("div", "day-block day-block--block");
        if (current) block.dataset.current = "true";
        const grid = node("div", "timeline-grid timeline-grid--day-mobile", undefined, "timeline-grid");
        block.append(grid);
        const entries = staff;
        const byStaff = this.#groupByStaff(records);
        const allDayRows = Math.max(
            0,
            ...entries.map(([id]) => (byStaff.get(id) ?? []).filter(({ value }) => value.allDay).length)
        );
        const timeRow = 2 + allDayRows;
        const endRow = timeRow + HOURS;
        grid.style.gridTemplateColumns = `var(--tl-axis) repeat(${entries.length}, minmax(var(--tl-staff-column), 1fr))`;
        grid.style.gridTemplateRows = [
            "var(--tl-header)",
            allDayRows ? `repeat(${allDayRows}, var(--tl-lane))` : "",
            `repeat(${HOURS}, calc(var(--tl-day-row) - 1px))`,
        ]
            .filter(Boolean)
            .join(" ");
        const corner = timelineCell("timeline-axis timeline-axis--corner", "1", "1", "Время");
        corner.setAttribute("part", "timeline-corner");
        grid.append(corner);
        entries.forEach(([, title], index) => {
            const head = timelineCell(
                "timeline-axis timeline-axis--head timeline-axis--staff",
                "1",
                String(index + 2),
                title
            );
            head.setAttribute("title", title);
            grid.append(head);
        });
        if (allDayRows) {
            grid.append(timelineCell("timeline-axis timeline-axis--side", `2 / ${timeRow}`, "1", "Весь день"));
        }
        for (let hour = 0; hour < HOURS; hour++) {
            grid.append(
                timelineCell(
                    "timeline-axis timeline-axis--side",
                    String(timeRow + hour),
                    "1",
                    formats.hour.format(hour * 60 * MINUTE_MS)
                )
            );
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
            const groups = packIntervals(
                assigned
                    .filter(({ value }) => !value.allDay)
                    .map((record) => timelineInterval(record, from, to))
            );
            for (const { items, ends } of groups) {
                for (const { record, start, end, lane } of items) {
                    const card = this.#timelineEvent(date, record, formats, title);
                    card.style.gridRow = `${timeRow} / ${endRow}`;
                    card.style.gridColumn = `${column} / ${column + 1}`;
                    card.style.setProperty("--tl-lane-start", `${(100 * lane) / ends.length}%`);
                    card.style.setProperty("--tl-lane-width", `${100 / ends.length}%`);
                    positionInterval(card, start, end);
                    grid.append(card);
                }
            }
        });
        decorateTimeline(grid, endRow - 1, entries.length + 1, { rows: false, columns: true });
        return block;
    }

    #monthView(start: Date, eventsOn: EventsOn, formats: CalendarFormats, today: string): HTMLElement {
        const viewport = node("div", "month-view");
        viewport.style.overflowAnchor = "none";
        viewport.dataset.timeline = `month:${dateKey(start)}`;
        viewport.tabIndex = 0;
        viewport.setAttribute("role", "region");
        viewport.setAttribute("aria-label", "Календарь на месяц");
        const weekdays = node("div", "weekdays");
        weekdays.setAttribute("aria-hidden", "true");
        weekdays.append(node("span", "weekdays__spacer"));
        for (let i = 0; i < 7; i++) {
            weekdays.append(node("span", "", formats.weekday.format(addDays(start, i))));
        }
        viewport.append(weekdays, this.#monthGrid(eventsOn, formats, today));
        viewport.addEventListener("scroll", () => this.#onMonthScroll(viewport), { passive: true });
        return viewport;
    }

    #monthGrid(eventsOn: EventsOn, formats: CalendarFormats, today: string): HTMLElement {
        const grid = node("div", "month-grid month-grid--strip");
        grid.setAttribute("role", "group");
        grid.setAttribute("aria-label", "Дни месяца. Используйте клавиши со стрелками.");
        const anchor = parseDay(this.read("date"));
        if (!anchor) return grid;
        const focusYear = anchor.getFullYear();
        const focusMonth = anchor.getMonth();
        const selected = this.read("date");
        const from = this.#startOfWeek(civilDate(focusYear, focusMonth - 2, 1));
        const to = addDays(this.#startOfWeek(civilDate(focusYear, focusMonth + 3, 0)), 7);
        this.#monthCenter = selected.slice(0, 7);

        for (let week = from; week < to; week = addDays(week, 7)) {
            const weekNumber = isoWeekNumber(week);
            const weekEnd = addDays(week, 6);
            const range = `${formats.short.format(week)} — ${formats.short.format(weekEnd)}`;
            const heading = node("button", "month-week-heading", String(weekNumber));
            heading.setAttribute("type", "button");
            heading.dataset.week = dateKey(week);
            heading.dataset.openView = "week";
            heading.setAttribute("part", "week-heading");
            heading.setAttribute("aria-label", `Неделя ${weekNumber}. ${range}. Открыть неделю`);
            heading.setAttribute("title", `Неделя ${weekNumber}: ${range}`);
            grid.append(heading);

            for (let column = 0; column < 7; column++) {
                const day = addDays(week, column);
                const key = dateKey(day);
                const events = eventsOn(day);
                const button = node("button", "day-cell");
                button.setAttribute("type", "button");
                button.dataset.day = key;
                button.dataset.openView = "day";
                button.tabIndex = key === selected ? 0 : -1;
                button.setAttribute("aria-pressed", String(key === selected));
                button.setAttribute(
                    "aria-label",
                    `${formats.full.format(day)}. Событий: ${events.length}. Открыть день.`
                );
                if (key === today) button.setAttribute("aria-current", "date");
                if (day.getMonth() !== focusMonth || day.getFullYear() !== focusYear) {
                    button.classList.add("outside");
                }
                button.append(node("span", "day-number", String(day.getDate())));
                if (events.length) {
                    button.append(
                        node("span", "day-count", String(events.length)),
                        node("span", "day-preview", events[0]?.value.title ?? "")
                    );
                }
                grid.append(button);
            }
        }
        return grid;
    }

    #monthRows(viewport: HTMLElement, headerHeight: number): MonthRow[] {
        const origin =
            viewport.getBoundingClientRect().top + viewport.clientTop + headerHeight - viewport.scrollTop;
        return Array.from(viewport.querySelectorAll<HTMLElement>(".month-week-heading[data-week]"), (heading) => ({
            week: heading.dataset.week ?? "",
            top: (heading.nextElementSibling?.getBoundingClientRect().top ?? 0) - origin,
        }));
    }

    #monthRowAt(rows: MonthRow[], top: number): MonthRow {
        let row = rows[0] as MonthRow;
        for (const item of rows) {
            if (item.top > top + 1) break;
            row = item;
        }
        return row;
    }

    #staffName({ value }: EventRecord, state: CalendarState = this.#state): string {
        return value.resourceId ? (state.resources.get(value.resourceId) ?? value.resourceId) : "";
    }

    #timelineEvent(date: Date, record: EventRecord, formats: CalendarFormats, staff: string): HTMLElement {
        const { value } = record;
        const label = eventTimeLabel(
            record,
            midnight(date),
            midnight(addDays(date, 1)),
            (ms) => formats.time.format(ms)
        );
        const button = this.#eventButton(value, date, label);
        button.classList.add(
            "timeline-event",
            value.allDay ? "timeline-event--all-day" : "timeline-event--timed"
        );
        button.setAttribute("part", "event timeline-event");
        if (record.endMs === null) button.classList.add("timeline-event--point");
        const caption = [formats.full.format(date), label, staff, value.title].filter(Boolean).join(" · ");
        button.setAttribute("aria-label", caption);
        button.setAttribute("title", caption);
        return button;
    }

    #eventButton(value: CalendarEvent, date: Date, label: string): HTMLButtonElement {
        const button = node("button", "event") as HTMLButtonElement;
        button.setAttribute("type", "button");
        button.dataset.eventId = value.id;
        button.dataset.eventDay = dateKey(date);
        button.append(node("span", "event-time", label), node("span", "event-title", value.title));
        return button;
    }

    #agenda(date: Date, records: EventRecord[], formats: CalendarFormats): HTMLElement {
        const section = node("section", "agenda");
        section.append(node("h3", "agenda-title", formats.full.format(date)));
        if (!records.length) {
            section.append(node("p", "empty", "Нет событий"));
            return section;
        }
        const list = node("ul", "event-list");
        list.setAttribute("role", "list");
        const from = midnight(date);
        const to = midnight(addDays(date, 1));
        const time = (ms: number) => formats.time.format(ms);
        for (const record of records) {
            const item = node("li", "");
            item.append(this.#eventButton(record.value, date, eventTimeLabel(record, from, to, time)));
            list.append(item);
        }
        section.append(list);
        return section;
    }

    #onClick(event: MouseEvent): void {
        const target = event.target as Element | null;
        const button = target?.closest<HTMLElement>("button");
        if (!button) return;
        const { action, view, day, week, openView, eventId, eventDay } = button.dataset;
        if (action === "menu") {
            this.#setMenuOpen(!this.#menuOpen);
            return;
        }
        if (this.#menuOpen && !target?.closest(".menu")) this.#setMenuOpen(false);
        if (action === "prev") this.#navigate(-1);
        else if (action === "next") this.#navigate(1);
        else if (action === "today") {
            this.#setMenuOpen(false);
            this.today();
        } else if (action === "print") {
            this.#setMenuOpen(false);
            try {
                window.print();
            } catch {
                /* printing optional */
            }
        } else if (view) {
            this.mode = view;
        } else if (openView) this.#openDateView(day || week, openView);
        else if (day) this.date = day;
        else if (eventId) {
            const record = this.#records().get(eventId);
            if (record) this.read("onEventClick")({ ...record.value }, eventDay);
        }
    }

    #onKeyDown(event: KeyboardEvent): void {
        const button = (event.target as Element | null)?.closest<HTMLElement>("button.day-cell[data-day]");
        if (!button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        const step = steps[event.key];
        if (step === undefined) return;
        event.preventDefault();
        const day = parseDay(button.dataset.day);
        if (!day) return;
        this.date = dateKey(addDays(day, step));
    }

    #openDateView(value: string | undefined, view: string): void {
        if (!value || !parseDay(value) || !["day", "week"].includes(view)) return;
        this.#monthRef = null;
        this.date = value;
        this.mode = view;
        const focus = () => {
            const target =
                view === "week"
                    ? [...this.#body.querySelectorAll<HTMLButtonElement>('button[data-open-view="day"]')].find(
                          (button) => button.dataset.day === value
                      )
                    : this.#body.querySelector<HTMLElement>(".timeline");
            target?.focus({ preventScroll: true });
        };
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(focus);
        else setTimeout(focus, 0);
    }
}

if (typeof customElements !== "undefined" && !customElements.get(TAG)) {
    customElements.define(TAG, CwCalendar);
}

declare global {
    interface HTMLElementTagNameMap {
        "cw-calendar": CwCalendar;
    }
}
