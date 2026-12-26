import "@fest-lib/icon";
import type { ShellContext, View, ViewLifecycle, ViewOptions } from "shells/types";
import type { BaseViewOptions } from "views/types";
import { CwCalendarView } from "./calendar-view-element";
import type { CalendarViewElementOptions } from "./calendar-view-element";
import type {
    Appointment,
    AppointmentPeriod,
    AppointmentStatus,
    AppointmentStatusFilter,
    CalendarEvent,
    CalendarMode,
    CalendarResource,
    CalendarView as CalendarGridView,
} from "./types";

export { CwCalendar } from "./calendar-element";
export { CwAppointmentList } from "./appointment-list";
export { CwCalendarView } from "./calendar-view-element";
export {
    addDays,
    addMonths,
    civilDate,
    createFormatters,
    dateKey,
    dayIndex,
    eventTimeLabel,
    isoWeekNumber,
    normalizeEvent,
    packIntervals,
    parseDay,
    timelineInterval,
    todayKey,
} from "./core";
export {
    filterAppointments,
    groupAppointments,
    normalizeAppointment,
    PERIODS,
    STATUSES,
    STATUS_LABELS,
} from "./appointment-list-core";
export type {
    Appointment,
    AppointmentPeriod,
    AppointmentStatus,
    AppointmentStatusFilter,
    CalendarEvent,
    CalendarMode,
    CalendarResource,
    CalendarGridView,
};

export type CalendarViewOptions = BaseViewOptions &
    CalendarViewElementOptions & {
        shellContext?: ShellContext;
    };

export class CalendarView implements View {
    id = "calendar" as const;
    name = "Calendar";
    icon = "calendar-dots";

    private options: CalendarViewOptions;
    private shellContext?: ShellContext;
    private element: HTMLElement | null = null;

    lifecycle: ViewLifecycle = {
        onUnmount: () => {
            this.element = null;
        },
        onShow: () => {
            /* custom element keeps its own state and timers while connected */
        },
        onHide: () => {
            /* keep state; timers are lightweight (1s) */
        },
    };

    constructor(options: CalendarViewOptions = {}) {
        this.options = options;
        this.shellContext = options.shellContext;
    }

    render(options?: ViewOptions): HTMLElement {
        if (options) {
            this.options = { ...this.options, ...(options as CalendarViewOptions) };
            this.shellContext = (options as CalendarViewOptions).shellContext ?? this.shellContext;
        }
        const params = (this.options.params || {}) as Record<string, unknown>;
        const date = typeof params.date === "string" ? params.date : this.options.date;
        const mode = typeof params.mode === "string" ? (params.mode as CalendarMode) : this.options.mode;
        const view = typeof params.view === "string" ? (params.view as CalendarGridView) : undefined;
        const element = document.createElement("cw-calendar-view") as CwCalendarView;
        element.className = "cw-calendar-view-host";
        element.dataset.view = "calendar";
        element.configure({
            ...this.options,
            date,
            mode: view && ["day", "week", "month"].includes(view) ? view : mode,
        });
        this.element = element;
        return element;
    }

    getToolbar(): HTMLElement | null {
        return null;
    }
}

export function createCalendarView(options?: CalendarViewOptions): CalendarView {
    return new CalendarView(options);
}

export default createCalendarView;
