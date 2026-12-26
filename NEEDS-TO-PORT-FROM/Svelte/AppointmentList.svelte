<script lang="ts">
  import { Search, MessageCircleMore, ChevronRight } from '@lucide/svelte';
  import {
    PERIODS_LIST,
    STATUSES_LIST,
    STATUS_LABELS,
    filterAppointments,
    groupAppointments,
    type Appointment,
    type AppointmentPeriod,
    type AppointmentStatusFilter,
  } from '../../lib/calendar';

  type Props = {
    appointments?: Appointment[];
    period?: AppointmentPeriod;
    status?: AppointmentStatusFilter;
    query?: string;
    onAction?: (action: string, detail: { id?: string; client?: string }) => void;
  };

  let {
    appointments = [],
    period = $bindable<AppointmentPeriod>('week'),
    status = $bindable<AppointmentStatusFilter>('all'),
    query = $bindable(''),
    onAction = () => {},
  }: Props = $props();

  let now = $state(new Date());
  let visible = $derived(filterAppointments(appointments, { period, status, query, now }));
  let groups = $derived(groupAppointments(visible));
  let searching = $derived(query.trim().length > 0);
</script>

<div class="appointments" part="screen">
  <label class="appointments__search">
    <span class="visually-hidden">Поиск по записям</span>
    <Search size={16} aria-hidden="true" />
    <input
      class="appointments__input"
      type="search"
      name="query"
      placeholder="Клиент или услуга"
      autocomplete="off"
      bind:value={query}
    />
  </label>

  <div class="appointments__filters">
    <div class="appointments__chips" role="group" aria-label="Период">
      {#each PERIODS_LIST as item (item.id)}
        <button
          class="appointments__chip"
          type="button"
          data-period={item.id}
          aria-pressed={item.id === period ? 'true' : 'false'}
          onclick={() => (period = item.id)}
        >
          {item.label}
        </button>
      {/each}
    </div>
    <div class="appointments__chips" role="group" aria-label="Статус записи">
      {#each STATUSES_LIST as item (item.id)}
        <button
          class="appointments__chip"
          type="button"
          data-status-filter={item.id}
          aria-pressed={item.id === status ? 'true' : 'false'}
          onclick={() => (status = item.id)}
        >
          {item.label}
        </button>
      {/each}
    </div>
  </div>

  <p class="appointments__summary" role="status" aria-live="polite">
    {visible.length ? `Записей: ${visible.length}` : ''}
  </p>

  {#if visible.length}
    <ul class="appointments__list" aria-label="Записи">
      {#each groups as group (group.date)}
        <li class="appointments__day"><span>{group.title}</span></li>
        {#each group.appointments as appointment (appointment.id)}
          <li class="appointments__item" data-status={appointment.status}>
            <span class="appointments__time">{appointment.allDay ? 'Весь день' : (appointment.time ?? '—')}</span>
            <div class="appointments__body">
              <button
                class="appointments__client"
                type="button"
                aria-label={`Открыть карточку: ${appointment.client || 'клиент'}`}
                onclick={() => onAction('client', { id: appointment.id, client: appointment.client })}
              >
                {appointment.client || 'Клиент'}
              </button>
              <span class="appointments__service">{appointment.service || 'Услуга не указана'}</span>
              {#if appointment.master}<span class="appointments__master">{appointment.master}</span>{/if}
              <span class="appointments__status">{STATUS_LABELS[appointment.status]}</span>
              <button
                class="appointments__icon appointments__write"
                type="button"
                aria-label={`Написать: ${appointment.client || 'клиент'}`}
                onclick={() => onAction('write', { id: appointment.id, client: appointment.client })}
              >
                <MessageCircleMore size={18} aria-hidden="true" />
              </button>
              <button
                class="appointments__icon appointments__open"
                type="button"
                aria-label={`Открыть карточку: ${appointment.client || 'клиент'}`}
                onclick={() => onAction('client', { id: appointment.id, client: appointment.client })}
              >
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </div>
          </li>
        {/each}
      {/each}
    </ul>
  {:else}
    <p class="appointments__empty">
      {searching || period !== 'all' || status !== 'all'
        ? 'Записей за выбранный период не найдено.'
        : 'Записей пока нет.'}
    </p>
  {/if}
</div>

<style lang="scss">
  .appointments {
    display: flex;
    flex-direction: column;
    gap: var(--space-16);
    color: var(--ink);
    container-type: inline-size;
  }

  .appointments__search {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: var(--space-8);
    padding-inline: var(--space-12);
    border: 1px solid var(--line);
    border-radius: var(--radius-chip);
    background: var(--surface);
    color: var(--ink-3);

    &:focus-within {
      border-color: var(--accent);
    }
  }

  .appointments__input {
    flex: 1 1 auto;
    min-inline-size: 0;
    min-block-size: 2.75rem;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--ink);
    font: inherit;
  }

  .appointments__filters {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);

    @container (min-width: 32rem) {
      flex-direction: row;
      justify-content: space-between;
    }
  }

  .appointments__chips {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    overflow-x: auto;
    scrollbar-width: none;
  }

  .appointments__chip {
    flex: none;
    min-block-size: 2.75rem;
    padding: var(--space-8) var(--space-16);
    border: 1px solid var(--line);
    border-radius: var(--radius-chip);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 0.875rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      color var(--dur) var(--ease),
      background-color var(--dur) var(--ease),
      border-color var(--dur) var(--ease);

    @media (hover: hover) {
      &:hover {
        color: var(--ink);
      }
    }

    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }

    &[aria-pressed='true'] {
      border-color: var(--accent);
      background: color-mix(in sRGB, var(--accent) 14%, transparent);
      color: var(--ink);
    }
  }

  .appointments__summary {
    margin: 0;
    color: var(--ink-3);
    font-size: 0.8125rem;
  }

  .appointments__list {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .appointments__day {
    padding-block-start: var(--space-12);
    color: var(--ink-3);
    font-size: 0.8125rem;
    font-weight: 600;
  }

  .appointments__item {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: baseline;
    gap: var(--space-12);
    padding: var(--space-12) var(--space-16);
    border: 1px solid var(--line);
    border-inline-start: 3px solid var(--accent);
    border-radius: var(--radius-chip);
    background: var(--surface);
    transition:
      border-color var(--dur) var(--ease),
      background-color var(--dur) var(--ease);

    &[data-status='cancelled'] {
      border-inline-start-color: var(--ink-3);
      opacity: 0.7;
    }

    &[data-status='done'] {
      border-inline-start-color: var(--ink-3);
    }
  }

  .appointments__time {
    flex: none;
    color: var(--ink);
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }

  .appointments__body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto auto;
    align-items: baseline;
    gap: var(--space-4) var(--space-12);
    min-block-size: 0;
    text-align: start;
  }

  .appointments__client {
    grid-column: 1;
    justify-self: start;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink);
    font: inherit;
    font-size: 1rem;
    font-weight: 600;
    text-align: start;
    text-decoration: underline;
    text-decoration-color: transparent;
    text-underline-offset: 0.25em;
    cursor: pointer;
    transition:
      color var(--dur) var(--ease),
      text-decoration-color var(--dur) var(--ease);

    @media (hover: hover) {
      &:hover {
        color: var(--accent);
        text-decoration-color: currentColor;
      }
    }

    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
      border-radius: var(--radius-chip);
    }
  }

  .appointments__service {
    grid-column: 1;
    color: var(--ink-2);
    font-size: 0.875rem;
  }

  .appointments__master {
    grid-column: 1;
    color: var(--ink-3);
    font-size: 0.8125rem;
  }

  .appointments__status {
    grid-column: 2;
    grid-row: 1 / span 3;
    align-self: center;
    padding: var(--space-4) var(--space-12);
    border-radius: var(--radius-chip);
    background: color-mix(in sRGB, var(--accent) 14%, transparent);
    color: var(--ink);
    font-size: 0.8125rem;
    font-weight: 600;
    white-space: nowrap;

    [data-status='cancelled'] &,
    [data-status='done'] & {
      background: transparent;
      color: var(--ink-3);
    }
  }

  .appointments__icon {
    grid-row: 1 / span 3;
    align-self: center;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: 2.75rem;
    block-size: 2.75rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius-chip);
    background: none;
    color: var(--ink-2);
    cursor: pointer;
    transition:
      color var(--dur) var(--ease),
      background-color var(--dur) var(--ease);

    @media (hover: hover) {
      &:hover {
        background: color-mix(in sRGB, var(--accent) 12%, transparent);
        color: var(--ink);
      }
    }

    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  }

  .appointments__write {
    grid-column: 3;
  }

  .appointments__open {
    grid-column: 4;
  }

  .appointments__empty {
    margin: 0;
    padding: var(--space-32) var(--space-16);
    color: var(--ink-2);
    text-align: center;
  }

  @container (max-width: 24rem) {
    .appointments__item {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-4);
    }

    .appointments__body {
      grid-column: 1;
      grid-template-columns: minmax(0, 1fr) auto auto;
    }

    .appointments__status {
      grid-column: 1;
      grid-row: auto;
      justify-self: start;
    }

    .appointments__write {
      grid-column: 2;
    }

    .appointments__open {
      grid-column: 3;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .appointments__chip,
    .appointments__client,
    .appointments__icon,
    .appointments__item {
      transition: none;
    }
  }
</style>
