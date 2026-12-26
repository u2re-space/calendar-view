// <appointment-list> — the list of the bookings.
//
// The list is a sub-component of the calendar: the calendar shows it as its
// fourth mode, next to the day, the week and the month. It owns its markup
// and its styles, so the page only needs a tag and the data:
//
//   <appointment-list id="appointment-list"></appointment-list>
//
//   list.appointments = [
//     { id, date: '2026-04-18', time: '14:00', service, master, client, status },
//   ];
//
// The list filters the records by a period and by a status, and emits
// `appointment-action` for the actions it offers.

import sheet from './appointment-list.scss?inline';
import { sharedStyles } from '../../core/styles.js';
import { SolidElement, define } from '../../core/component.js';
import type {
    Appointment,
    AppointmentPeriod,
    AppointmentStatus,
    AppointmentStatusFilter,
} from '../../types/models.js';

/** The stylesheet is shared by every instance on the page. */
const styles = sharedStyles(sheet);

const PERIODS: ReadonlyArray<{ id: AppointmentPeriod; label: string }> = [
    { id: 'day', label: 'Сегодня' },
    { id: 'week', label: 'Неделя' },
    { id: 'month', label: 'Месяц' },
    { id: 'all', label: 'Все' },
];

const STATUSES: ReadonlyArray<{ id: AppointmentStatusFilter; label: string }> = [
    { id: 'all', label: 'Все' },
    { id: 'scheduled', label: 'Предстоят' },
    { id: 'done', label: 'Выполнены' },
    { id: 'cancelled', label: 'Отменены' },
];

const STATUS_LABELS: Record<AppointmentStatus, string> = {
    scheduled: 'Предстоит',
    done: 'Выполнена',
    cancelled: 'Отменена',
};

/** The properties of the list. */
interface ListProps extends Record<string, unknown> {
    /** The records the list shows. */
    appointments: Appointment[];
    /** The period the list shows. */
    period: AppointmentPeriod;
    /** The status filter of the list. */
    status: AppointmentStatusFilter;
    /** The search query of the list. */
    query: string;
    /** Called when the user picks an action of a record. */
    onAction: (action: string, detail: { id?: string; client?: string }) => void;
}

export class AppointmentList extends SolidElement<ListProps> {
    constructor() {
        super();

        styles(this.shadowRoot!);
    }

    protected override defaults(): ListProps {
        return {
            appointments: [],
            period: 'week',
            status: 'all',
            query: '',
            onAction: () => {},
        };
    }

    /** The records the list shows. */
    get appointments(): Appointment[] {
        return this.read('appointments');
    }

    set appointments(value: Appointment[]) {
        this.write('appointments', value);
    }

    /** The period the list shows. */
    get period(): AppointmentPeriod {
        return this.read('period');
    }

    set period(value: string) {
        if (!PERIODS.some((period) => period.id === value)) return;

        this.write('period', value as AppointmentPeriod);
    }

    /** The status filter of the list. */
    get status(): AppointmentStatusFilter {
        return this.read('status');
    }

    set status(value: string) {
        if (!STATUSES.some((status) => status.id === value)) return;

        this.write('status', value as AppointmentStatusFilter);
    }

    /** The search query of the list. */
    get query(): string {
        return this.read('query');
    }

    set query(value: string) {
        this.write('query', value);
    }

    /** Called when the user picks an action of a record. */
    get onAction(): (action: string, detail: { id?: string; client?: string }) => void {
        return this.read('onAction');
    }

    set onAction(value: (action: string, detail: { id?: string; client?: string }) => void) {
        this.write('onAction', value);
    }

    /** The bookings of the period, in the order they are shown. */
    get visible(): Appointment[] {
        const appointments = this.read('appointments');
        const status = this.read('status');
        const period = this.read('period');
        const query = this.read('query').trim().toLocaleLowerCase('ru');

        const from = this.#periodStart();
        const to = this.#periodEnd();

        return appointments.filter((appointment) => {
            if (status !== 'all' && appointment.status !== status) return false;

            if (period !== 'all') {
                if (appointment.date < from || appointment.date > to) return false;
            }

            if (!query) return true;

            return [appointment.client, appointment.service, appointment.master]
                .join(' ')
                .toLocaleLowerCase('ru')
                .includes(query);
        });
    }

    /** The first day of the period the list shows. */
    #periodStart(): string {
        const now = new Date();

        if (this.read('period') === 'day') return this.#dateKey(now);

        if (this.read('period') === 'week') {
            const date = new Date(now);
            const offset = (date.getDay() + 6) % 7;
            date.setDate(date.getDate() - offset);
            return this.#dateKey(date);
        }

        if (this.read('period') === 'month') {
            const date = new Date(now.getFullYear(), now.getMonth(), 1);
            return this.#dateKey(date);
        }

        return '0000-01-01';
    }

    /** The last day of the period the list shows. */
    #periodEnd(): string {
        const now = new Date();

        if (this.read('period') === 'day') return this.#dateKey(now);

        if (this.read('period') === 'week') {
            const date = new Date(now);
            const offset = (date.getDay() + 6) % 7;
            date.setDate(date.getDate() + (6 - offset));
            return this.#dateKey(date);
        }

        if (this.read('period') === 'month') {
            const date = new Date(now.getFullYear(), now.getMonth() + 1, 0);
            return this.#dateKey(date);
        }

        return '9999-12-31';
    }

    /** The key of a day: YYYY-MM-DD. */
    #dateKey(date: Date): string {
        const year = String(date.getFullYear()).padStart(4, '0');
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    protected override markup() {
        // The records of the list are grouped by day: the heading of a day
        // opens the group of the records that follow it.
        const groups = () => {
            const result: Array<{ date: string; appointments: Appointment[] }> = [];

            for (const appointment of this.visible) {
                const last = result[result.length - 1];

                if (last && last.date === appointment.date) {
                    last.appointments.push(appointment);
                    continue;
                }

                result.push({ date: appointment.date, appointments: [appointment] });
            }

            return result;
        };

        return (
            <div class="screen" part="screen">
                <label class="search" part="search">
                    <span class="visually-hidden">Поиск по записям</span>
                    <ui-icon class="icon icon--search" icon="magnifying-glass" aria-hidden="true" />
                    <input
                        class="search__input"
                        type="search"
                        name="query"
                        part="input"
                        placeholder="Клиент или услуга"
                        autocomplete="off"
                        value={this.read('query')}
                        onInput={(event) => this.write('query', event.currentTarget.value)}
                    />
                </label>

                <div class="filters" part="filters">
                    <div class="periods" role="group" aria-label="Период">
                        {PERIODS.map((period) => (
                            <button
                                class="period"
                                type="button"
                                part="period"
                                data-period={period.id}
                                aria-pressed={period.id === this.read('period') ? "true" : "false"}
                                onClick={() => this.write('period', period.id)}
                            >
                                {period.label}
                            </button>
                        ))}
                    </div>

                    <div class="statuses" role="group" aria-label="Статус записи">
                        {STATUSES.map((status) => (
                            <button
                                class="status"
                                type="button"
                                part="status"
                                data-status-filter={status.id}
                                aria-pressed={status.id === this.read('status') ? "true" : "false"}
                                onClick={() => this.write('status', status.id)}
                            >
                                {status.label}
                            </button>
                        ))}
                    </div>
                </div>

                <p class="summary" part="summary" role="status" aria-live="polite">
                    {this.visible.length ? `Записей: ${this.visible.length}` : ''}
                </p>

                <ul class="list" part="list" aria-label="Записи">
                    {groups().map((group) => {
                        const parsed = new Date(`${group.date}T00:00:00`);
                        const title = parsed.toLocaleDateString('ru-RU', {
                            weekday: 'long',
                            day: 'numeric',
                            month: 'long',
                        });

                        return (
                            <>
                                <li class="day" part="day">
                                    <span>{title.charAt(0).toUpperCase() + title.slice(1)}</span>
                                </li>

                                {group.appointments.map((appointment) => (
                                    <li class="appointment" part="appointment" data-status={appointment.status}>
                                        <span class="appointment__time">
                                            {appointment.allDay ? 'Весь день' : (appointment.time ?? '—')}
                                        </span>

                                        <div class="appointment__body" part="appointment-body">
                                            {/* The name of the client is a link of
                                                its own: the card of the client
                                                opens from here. */}
                                            <button
                                                class="appointment__client"
                                                type="button"
                                                part="appointment-client"
                                                aria-label={`Открыть карточку: ${appointment.client}`}
                                                onClick={() => this.read('onAction')('client', {
                                                    client: appointment.client,
                                                })}
                                            >
                                                {appointment.client}
                                            </button>

                                            <span class="appointment__service">{appointment.service}</span>
                                            <span class="appointment__master">{appointment.master}</span>
                                            <span class="appointment__status">
                                                {STATUS_LABELS[appointment.status]}
                                            </span>

                                            {/* The chat of the client opens from
                                                the record as well. */}
                                            <button
                                                class="appointment__write"
                                                type="button"
                                                part="appointment-write"
                                                aria-label={`Написать: ${appointment.client}`}
                                                onClick={() => this.read('onAction')('write', {
                                                    client: appointment.client,
                                                })}
                                            >
                                                <ui-icon class="icon icon--write" icon="chat-circle-dots" aria-hidden="true" />
                                            </button>

                                            <button
                                                class="appointment__open"
                                                type="button"
                                                part="appointment-open"
                                                aria-label={`Открыть карточку: ${appointment.client}`}
                                                onClick={() => this.read('onAction')('client', {
                                                    client: appointment.client,
                                                })}
                                            >
                                                <ui-icon class="icon icon--open" icon="caret-right" aria-hidden="true" />
                                            </button>
                                        </div>
                                    </li>
                                ))}
                            </>
                        );
                    })}
                </ul>

                <p class="empty" part="empty" hidden={this.visible.length > 0}>
                    На выбранный период записей нет.
                </p>
            </div>
        );
    }
}

define('appointment-list', AppointmentList);
