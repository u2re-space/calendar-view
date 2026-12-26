import styles from "./appointment-list.scss?inline";
import type { Appointment, AppointmentPeriod, AppointmentStatusFilter } from "./types";
import {
    filterAppointments,
    groupAppointments,
    normalizeAppointment,
    PERIODS,
    STATUSES,
    STATUS_LABELS,
} from "./appointment-list-core";

const TAG = "cw-appointment-list";

export class CwAppointmentList extends HTMLElement {
    static get observedAttributes(): string[] {
        return ["query"];
    }

    #appointments: Appointment[] = [];
    #period: AppointmentPeriod = "week";
    #status: AppointmentStatusFilter = "all";
    #query = "";
    #onAction: (action: string, detail: { id?: string; client?: string }) => void = () => {};
    #built = false;
    #root: ShadowRoot;

    constructor() {
        super();
        this.#root = this.attachShadow({ mode: "open" });
    }

    connectedCallback(): void {
        if (!this.#built) {
            this.#root.innerHTML = `<style>${styles}</style>
<div class="screen" part="screen">
    <label class="search" part="search">
        <span class="visually-hidden">Поиск по записям</span>
        <ui-icon class="icon icon--search" icon="magnifying-glass" aria-hidden="true"></ui-icon>
        <input class="search__input" type="search" name="query" part="input" placeholder="Клиент или услуга" autocomplete="off" />
    </label>
    <div class="filters" part="filters">
        <div class="periods" data-periods role="group" aria-label="Период"></div>
        <div class="statuses" data-statuses role="group" aria-label="Статус записи"></div>
    </div>
    <p class="summary" part="summary" role="status" aria-live="polite"></p>
    <ul class="list" part="list" aria-label="Записи"></ul>
    <p class="empty" part="empty" hidden>На выбранный период записей нет.</p>
</div>`;
            this.#wire();
            this.#buildChips();
            this.#built = true;
        }
        const input = this.#root.querySelector<HTMLInputElement>(".search__input");
        if (input) input.value = this.#query;
        this.#render();
    }

    #wire(): void {
        this.#root.addEventListener("click", (event) => {
            const target = event.target as Element | null;
            const period = target?.closest<HTMLElement>("[data-period]");
            if (period?.dataset.period) {
                this.period = period.dataset.period;
                return;
            }
            const status = target?.closest<HTMLElement>("[data-status-filter]");
            if (status?.dataset.statusFilter) {
                this.status = status.dataset.statusFilter;
                return;
            }
            const button = target?.closest<HTMLElement>("button");
            if (!button) return;
            const item = button.closest<HTMLElement>(".appointment");
            const detail = {
                id: item?.dataset.appointmentId,
                client: item?.dataset.client,
            };
            if (button.classList.contains("appointment__write")) {
                this.#onAction("write", detail);
            } else if (
                button.classList.contains("appointment__client") ||
                button.classList.contains("appointment__open")
            ) {
                this.#onAction("client", detail);
            }
        });

        const input = this.#root.querySelector<HTMLInputElement>(".search__input");
        input?.addEventListener("input", () => {
            this.#query = input.value;
            this.#render();
        });
    }

    #buildChips(): void {
        const periods = this.#root.querySelector<HTMLElement>("[data-periods]");
        const statuses = this.#root.querySelector<HTMLElement>("[data-statuses]");
        if (!periods || !statuses) return;
        periods.replaceChildren(
            ...PERIODS.map((item) => {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "period";
                button.dataset.period = item.id;
                button.textContent = item.label;
                return button;
            })
        );
        statuses.replaceChildren(
            ...STATUSES.map((item) => {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "status";
                button.dataset.statusFilter = item.id;
                button.textContent = item.label;
                return button;
            })
        );
    }

    #render(): void {
        if (!this.#built) return;
        const input = this.#root.querySelector<HTMLInputElement>(".search__input");
        if (input && input.value !== this.#query) input.value = this.#query;
        this.#root.querySelectorAll<HTMLElement>("[data-period]").forEach((button) => {
            button.setAttribute("aria-pressed", String(button.dataset.period === this.#period));
        });
        this.#root.querySelectorAll<HTMLElement>("[data-status-filter]").forEach((button) => {
            button.setAttribute("aria-pressed", String(button.dataset.statusFilter === this.#status));
        });

        const visible = this.visible;
        const summary = this.#root.querySelector<HTMLElement>(".summary");
        if (summary) summary.textContent = visible.length ? `Записей: ${visible.length}` : "";

        const list = this.#root.querySelector<HTMLElement>(".list");
        if (list) {
            const fragment = document.createDocumentFragment();
            for (const group of groupAppointments(visible)) {
                const parsed = new Date(`${group.date}T00:00:00`);
                const title = parsed.toLocaleDateString(navigator.language || "ru-RU", {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                });
                const day = document.createElement("li");
                day.className = "day";
                day.setAttribute("part", "day");
                const span = document.createElement("span");
                span.textContent = title.charAt(0).toUpperCase() + title.slice(1);
                day.append(span);
                fragment.append(day);

                for (const appointment of group.appointments) {
                    fragment.append(this.#appointmentNode(appointment));
                }
            }
            list.replaceChildren(fragment);
        }
        const empty = this.#root.querySelector<HTMLElement>(".empty");
        if (empty) empty.hidden = visible.length > 0;
    }

    #appointmentNode(appointment: Appointment): HTMLLIElement {
        const item = document.createElement("li");
        item.className = "appointment";
        item.setAttribute("part", "appointment");
        item.dataset.status = appointment.status || "scheduled";
        item.dataset.appointmentId = appointment.id;
        item.dataset.client = appointment.client || "";

        const time = document.createElement("span");
        time.className = "appointment__time";
        time.textContent = appointment.allDay ? "Весь день" : (appointment.time ?? "—");

        const body = document.createElement("div");
        body.className = "appointment__body";
        body.setAttribute("part", "appointment-body");

        const client = document.createElement("button");
        client.type = "button";
        client.className = "appointment__client";
        client.setAttribute("part", "appointment-client");
        client.setAttribute("aria-label", `Открыть карточку: ${appointment.client || "клиент"}`);
        client.textContent = appointment.client || "Клиент";

        const service = document.createElement("span");
        service.className = "appointment__service";
        service.textContent = appointment.service || "Услуга не указана";

        const master = document.createElement("span");
        master.className = "appointment__master";
        master.textContent = appointment.master || "";

        const status = document.createElement("span");
        status.className = "appointment__status";
        status.textContent = STATUS_LABELS[appointment.status || "scheduled"];

        const write = document.createElement("button");
        write.type = "button";
        write.className = "appointment__write";
        write.setAttribute("part", "appointment-write");
        write.setAttribute("aria-label", `Написать: ${appointment.client || "клиент"}`);
        write.innerHTML = '<ui-icon class="icon icon--write" icon="chat-circle-dots" aria-hidden="true"></ui-icon>';

        const open = document.createElement("button");
        open.type = "button";
        open.className = "appointment__open";
        open.setAttribute("part", "appointment-open");
        open.setAttribute("aria-label", `Открыть карточку: ${appointment.client || "клиент"}`);
        open.innerHTML = '<ui-icon class="icon icon--open" icon="caret-right" aria-hidden="true"></ui-icon>';

        body.append(client, service, master, status, write, open);
        item.append(time, body);
        return item;
    }

    get appointments(): Appointment[] {
        return this.#appointments.map((appointment) => ({ ...appointment }));
    }

    set appointments(value: Appointment[]) {
        this.#appointments = Array.isArray(value) ? value.map((item) => normalizeAppointment(item)) : [];
        this.#render();
    }

    get period(): AppointmentPeriod {
        return this.#period;
    }

    set period(value: string) {
        if (!PERIODS.some((period) => period.id === value)) return;
        this.#period = value as AppointmentPeriod;
        this.#render();
    }

    get status(): AppointmentStatusFilter {
        return this.#status;
    }

    set status(value: string) {
        if (!STATUSES.some((status) => status.id === value)) return;
        this.#status = value as AppointmentStatusFilter;
        this.#render();
    }

    get query(): string {
        return this.#query;
    }

    set query(value: string) {
        this.#query = String(value ?? "");
        this.#render();
    }

    get onAction(): (action: string, detail: { id?: string; client?: string }) => void {
        return this.#onAction;
    }

    set onAction(value: (action: string, detail: { id?: string; client?: string }) => void) {
        this.#onAction = typeof value === "function" ? value : () => {};
    }

    get visible(): Appointment[] {
        return filterAppointments(this.#appointments, {
            period: this.#period,
            status: this.#status,
            query: this.#query,
        });
    }
}

if (typeof customElements !== "undefined" && !customElements.get(TAG)) {
    customElements.define(TAG, CwAppointmentList);
}

declare global {
    interface HTMLElementTagNameMap {
        "cw-appointment-list": CwAppointmentList;
    }
}
