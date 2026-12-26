import styles from "./view.scss?inline";
import "./calendar-element";
import type { CwCalendar } from "./calendar-element";
import type { Appointment, CalendarEvent, CalendarMode, CalendarResource } from "./types";

const TAG = "cw-calendar-view";

export interface CalendarViewElementOptions {
    events?: CalendarEvent[];
    appointments?: Appointment[];
    resources?: CalendarResource[];
    date?: string;
    mode?: CalendarMode;
    locale?: string;
    weekStart?: number;
    onEventClick?: (event: CalendarEvent, date?: string) => void;
    onAppointmentAction?: (action: string, detail: { id?: string; client?: string }) => void;
    onDateChange?: (date: string) => void;
    onClose?: () => void;
    onMaximize?: (maximized: boolean) => void;
}

export class CwCalendarView extends HTMLElement {
    #root: ShadowRoot;
    #built = false;
    #calendar!: CwCalendar;
    #options: CalendarViewElementOptions = {};

    constructor() {
        super();
        this.#root = this.attachShadow({ mode: "open" });
    }

    configure(options: CalendarViewElementOptions = {}): void {
        this.#options = { ...this.#options, ...options };
        this.#applyCalendarOptions();
    }

    connectedCallback(): void {
        if (!this.#built) this.#build();
        this.#applyCalendarOptions();
    }

    #build(): void {
        this.#root.innerHTML = `<style>${styles}</style><cw-calendar></cw-calendar>`;
        this.#calendar = this.#root.querySelector<CwCalendar>("cw-calendar")!;
        this.#built = true;
    }

    #applyCalendarOptions(): void {
        if (!this.#calendar) return;
        const options = this.#options;
        if (options.events) this.#calendar.events = options.events;
        if (options.appointments) this.#calendar.appointments = options.appointments;
        if (options.resources) this.#calendar.resources = options.resources;
        if (options.date) this.#calendar.date = options.date;
        if (options.mode) this.#calendar.mode = options.mode;
        if (options.locale) this.#calendar.locale = options.locale;
        if (options.weekStart != null) this.#calendar.weekStart = options.weekStart;
        this.#calendar.onEventClick = (event, day) => {
            options.onEventClick?.(event, day);
            this.dispatchEvent(
                new CustomEvent("cw-calendar-event-click", { bubbles: true, composed: true, detail: { event, day } })
            );
        };
        this.#calendar.onAppointmentAction = (action, detail) => {
            options.onAppointmentAction?.(action, detail);
            this.dispatchEvent(
                new CustomEvent("cw-calendar-appointment-action", {
                    bubbles: true,
                    composed: true,
                    detail: { action, ...detail },
                })
            );
        };
        this.#calendar.onDateChange = (date) => {
            options.onDateChange?.(date);
            this.dispatchEvent(
                new CustomEvent("cw-calendar-date-change", { bubbles: true, composed: true, detail: { date } })
            );
        };
        this.#calendar.onClose = () => options.onClose?.();
        this.#calendar.onMaximize = (maximized) => options.onMaximize?.(maximized);
    }
}

if (typeof customElements !== "undefined" && !customElements.get(TAG)) {
    customElements.define(TAG, CwCalendarView);
}

declare global {
    interface HTMLElementTagNameMap {
        "cw-calendar-view": CwCalendarView;
    }
}
