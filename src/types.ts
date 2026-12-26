export type CalendarMode = "day" | "week" | "month" | "bookings" | "time";
export type CalendarView = "day" | "week" | "month";

export interface CalendarEvent {
    id: string;
    title: string;
    start: string;
    end?: string | null;
    allDay?: boolean;
    resourceId?: string | null;
}

export interface CalendarResource {
    id: string;
    title: string;
}

export type AppointmentStatus = "scheduled" | "done" | "cancelled";
export type AppointmentPeriod = "day" | "week" | "month" | "all";
export type AppointmentStatusFilter = "all" | AppointmentStatus;

export interface Appointment {
    id: string;
    date: string;
    time?: string | null;
    allDay?: boolean;
    service?: string;
    master?: string;
    client?: string;
    status?: AppointmentStatus;
}

export interface CalendarFormats {
    full: Intl.DateTimeFormat;
    short: Intl.DateTimeFormat;
    weekday: Intl.DateTimeFormat;
    month: Intl.DateTimeFormat;
    range: Intl.DateTimeFormat;
    time: Intl.DateTimeFormat;
    hour: Intl.DateTimeFormat;
}
