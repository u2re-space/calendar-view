import type { Appointment, AppointmentPeriod, AppointmentStatus, AppointmentStatusFilter } from "./types";

export const PERIODS: ReadonlyArray<{ id: AppointmentPeriod; label: string }> = [
    { id: "day", label: "Сегодня" },
    { id: "week", label: "Неделя" },
    { id: "month", label: "Месяц" },
    { id: "all", label: "Все" },
];

export const STATUSES: ReadonlyArray<{ id: AppointmentStatusFilter; label: string }> = [
    { id: "all", label: "Все" },
    { id: "scheduled", label: "Предстоят" },
    { id: "done", label: "Выполнены" },
    { id: "cancelled", label: "Отменены" },
];

export const STATUS_LABELS: Record<AppointmentStatus, string> = {
    scheduled: "Предстоит",
    done: "Выполнена",
    cancelled: "Отменена",
};

function pad(value: number): string {
    return String(value).padStart(2, "0");
}

function dateKey(date: Date): string {
    return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function periodStart(period: AppointmentPeriod): string {
    const now = new Date();
    if (period === "day") return dateKey(now);
    if (period === "week") {
        const date = new Date(now);
        const offset = (date.getDay() + 6) % 7;
        date.setDate(date.getDate() - offset);
        return dateKey(date);
    }
    if (period === "month") {
        const date = new Date(now.getFullYear(), now.getMonth(), 1);
        return dateKey(date);
    }
    return "0000-01-01";
}

function periodEnd(period: AppointmentPeriod): string {
    const now = new Date();
    if (period === "day") return dateKey(now);
    if (period === "week") {
        const date = new Date(now);
        const offset = (date.getDay() + 6) % 7;
        date.setDate(date.getDate() + (6 - offset));
        return dateKey(date);
    }
    if (period === "month") {
        const date = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        return dateKey(date);
    }
    return "9999-12-31";
}

export function filterAppointments(
    appointments: Appointment[],
    filters: { period: AppointmentPeriod; status: AppointmentStatusFilter; query: string }
): Appointment[] {
    const { period, status, query } = filters;
    const from = periodStart(period);
    const to = periodEnd(period);
    const needle = query.trim().toLocaleLowerCase("ru");

    return appointments.filter((appointment) => {
        if (status !== "all" && appointment.status !== status) return false;
        if (period !== "all" && (appointment.date < from || appointment.date > to)) return false;
        if (!needle) return true;
        return [appointment.client, appointment.service, appointment.master]
            .join(" ")
            .toLocaleLowerCase("ru")
            .includes(needle);
    });
}

export function groupAppointments(
    appointments: Appointment[]
): Array<{ date: string; appointments: Appointment[] }> {
    const result: Array<{ date: string; appointments: Appointment[] }> = [];
    for (const appointment of appointments) {
        const last = result[result.length - 1];
        if (last && last.date === appointment.date) {
            last.appointments.push(appointment);
            continue;
        }
        result.push({ date: appointment.date, appointments: [appointment] });
    }
    return result;
}

export function normalizeAppointment(value: Partial<Appointment> | null | undefined): Appointment {
    const status = value?.status === "done" || value?.status === "cancelled" ? value.status : "scheduled";
    return {
        id: String(value?.id ?? ""),
        date: String(value?.date ?? ""),
        time: value?.time ?? null,
        allDay: Boolean(value?.allDay),
        service: String(value?.service ?? ""),
        master: String(value?.master ?? ""),
        client: String(value?.client ?? ""),
        status,
    };
}
