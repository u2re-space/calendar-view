<script lang="ts">
  import { onMount, tick } from 'svelte';
  import {
    CalendarDays, CalendarRange, CalendarClock, Rows3,
    ChevronLeft, ChevronRight, X, LoaderCircle, RotateCcw, Calendar1
  } from '@lucide/svelte';
  import AppointmentList from './AppointmentList.svelte';
  import { CalendarGrid, type AvailabilityDayInfo } from '../../lib/calendar-dom';
  import { toast } from '../../lib/toasts.svelte';
  import {
    MODES, NAV_LABELS, RANGE_MAX, RANGE_MIN, addDays, appointmentListFrom, appointmentToEvent,
    boundsOf, clampRange, dateKey, dayTitle, defaultWeekDays, formatters, parseDay, rangeTitle,
    type Appointment, type AppointmentInput, type AppointmentPeriod, type AppointmentStatus,
    type AppointmentStatusFilter, type AvailabilityResponse, type CalendarEvent, type CalendarMode,
    type CalendarResource, type CalendarView,
  } from '../../lib/calendar';

  type Props = {
    events?: CalendarEvent[];
    appointments?: Appointment[];
    resources?: CalendarResource[];
    date?: string;
    mode?: CalendarMode;
    weekStart?: number;
    locale?: string;
    onEventClick?: (event: CalendarEvent, date: string) => void;
    onAppointmentAction?: (action: string, detail: { id?: string; client?: string }) => void;
    onDateChange?: (date: string) => void;
  };

  let {
    events = [],
    appointments = [],
    resources = [],
    date = '',
    mode: initialMode = 'month',
    weekStart = 1,
    locale = 'ru-RU',
    onEventClick = () => {},
    onAppointmentAction = () => {},
    onDateChange = () => {},
  }: Props = $props();

  const modes: { id: CalendarMode; label: string }[] = [
    { id: 'day', label: 'День' },
    { id: 'week', label: 'Неделя' },
    { id: 'month', label: 'Месяц' },
    { id: 'bookings', label: 'Записи' },
  ];

  const dayFormat = $derived(formatters(locale).full);
  const monthFormat = $derived(formatters(locale).month);

  let today = $state(dateKey(new Date()));
  let selected = $state(parseDay(date) ? date : dateKey(new Date()));
  let mode = $state<CalendarMode>(MODES.includes(initialMode) ? initialMode : 'month');
  let view = $state<CalendarView>(mode === 'bookings' ? 'month' : mode);
  let weekRange = $state(0);
  let rangeTouched = $state(false);
  let containerWidth = $state(0);
  let bookingPeriod = $state<AppointmentPeriod>('week');
  let bookingStatus = $state<AppointmentStatusFilter>('all');
  let bookingQuery = $state('');

  let apiAppointments = $state<Appointment[]>([]);
  let apiEvents = $state<CalendarEvent[]>([]);
  let availability = $state<Record<string, AvailabilityDayInfo>>({});
  let slotDuration = $state(60);
  let apiState = $state<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  let apiError = $state('');

  let host = $state<HTMLElement | null>(null);
  let dialog = $state<HTMLDialogElement | null>(null);
  let detailsDialog = $state<HTMLDialogElement | null>(null);
  let grid = $state.raw<CalendarGrid | null>(null);
  let ready = $state(false);
  let loadToken = 0;
  let root: HTMLElement | undefined;
  let dateInput = $state<HTMLInputElement | null>(null);

  let pendingSlot = $state<{ date: string; time: string } | null>(null);
  let form = $state({ service: '', client: '', contact: '', comment: '' });
  let bookingBusy = $state(false);
  let bookingMessage = $state('');
  let details = $state<Appointment | null>(null);

  let rem = 16;
  let effectiveRange = $derived(rangeTouched && weekRange ? weekRange : defaultWeekDays(containerWidth, rem));

  let allAppointments = $derived.by(() => {
    const byId = new Map<string, Appointment>();
    for (const item of appointments) byId.set(item.id, item);
    for (const item of apiAppointments) byId.set(item.id, item);
    return [...byId.values()];
  });

  let allEvents = $derived.by(() => {
    const out: CalendarEvent[] = [];
    const seen = new Set<string>();
    for (const event of events) {
      if (!event?.id || seen.has(event.id)) continue;
      seen.add(event.id);
      out.push(event);
    }
    for (const event of apiEvents) {
      if (!event?.id || seen.has(event.id)) continue;
      seen.add(event.id);
      out.push(event);
    }
    return out;
  });

  let bookings = $derived(allAppointments);
  let selectedDate = $derived(parseDay(selected) ?? parseDay(today) ?? new Date());
  let heading = $derived.by(() => {
    if (mode === 'bookings') return 'Записи';
    const formats = formatters(locale);
    if (view === 'day') return dayTitle(formats, selectedDate);
    if (view === 'week') {
      const { start, end } = boundsOf(selectedDate, 'week', effectiveRange, weekStart);
      return rangeTitle(formats, start, end);
    }
    const text = monthFormat.format(selectedDate);
    return text.charAt(0).toUpperCase() + text.slice(1);
  });

  let navLabels = $derived(NAV_LABELS[view]);

  onMount(() => {
    // Гидратация может перейти через полночь — обновляем локальную дату в браузере.
    today = dateKey(new Date());
    if (!parseDay(date)) selected = today;
    rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    if (window.matchMedia('(max-width: 767px)').matches && initialMode === 'month' && !parseDay(date)) {
      mode = 'day';
      view = 'day';
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      containerWidth = entry ? entry.contentRect.width : (root?.clientWidth ?? 0);
    });
    if (root) observer.observe(root);

    const calendarGrid = new CalendarGrid(host!, {
      onDateChange: (next) => setSelected(next),
      onOpenDay: (next) => openDateView(next, 'day'),
      onOpenWeek: (next) => openDateView(next, 'week'),
      onEventClick: (event, day) => {
        onEventClick(event, day);
        const linked = allAppointments.find((item) => `appointment-${item.id}` === event.id);
        if (linked) openDetails(linked);
      },
      onSlotClick: (day, time) => openBooking(day, time),
    });
    grid = calendarGrid;
    ready = true;
    return () => {
      observer.disconnect();
      calendarGrid.destroy();
      grid = null;
    };
  });

  // Сетка следует состоянию. В режиме записей контейнер скрыт: вход откладывается
  // до возврата к сетке, иначе измерения ширины и высоты были бы нулевыми.
  let hiddenForBookings = false;
  $effect(() => {
    const input = {
      date: selected,
      view,
      weekStart,
      locale,
      range: effectiveRange,
      events: allEvents,
      resources,
      availability,
      today,
    };
    const active = grid;
    if (!active || !ready) return;
    if (mode === 'bookings') {
      hiddenForBookings = true;
      active.pending = input;
      return;
    }
    if (hiddenForBookings) {
      hiddenForBookings = false;
      active.pending = input;
      active.refresh();
      return;
    }
    active.update(input);
  });

  $effect(() => {
    const key = selected;
    if (!parseDay(key)) return;
    void loadRange(key);
  });

  function setSelected(next: string, notify = true) {
    if (!parseDay(next) || next === selected) return;
    selected = next;
    if (notify) onDateChange(next);
  }

  function applyResponse(data: AvailabilityResponse): void {
    const days: Record<string, AvailabilityDayInfo> = {};
    for (const day of Array.isArray(data.days) ? data.days : []) {
      if (!parseDay(day?.date)) continue;
      days[day.date] = {
        working: Boolean(day.working),
        slots: Array.isArray(day.slots) ? day.slots.filter((slot) => typeof slot?.time === 'string').map((slot) => ({ time: slot.time, available: Boolean(slot.available) })) : [],
      };
    }
    availability = days;
    slotDuration = Number.isFinite(Number(data.slotDuration)) ? Number(data.slotDuration) : 60;
    const records = appointmentListFrom(Array.isArray(data.appointments) ? data.appointments : []);
    apiAppointments = records;
    const mapped: CalendarEvent[] = [];
    for (const item of records) {
      if (item.status === 'cancelled') continue;
      const event = appointmentToEvent(item, slotDuration);
      if (event?.id && event.title && event.start) mapped.push(event as CalendarEvent);
    }
    apiEvents = mapped;
    apiState = 'ready';
    apiError = '';
  }

  async function loadRange(center: string): Promise<void> {
    const day = parseDay(center);
    if (!day) return;
    const token = ++loadToken;
    apiState = 'loading';
    // 62 days are the most the API answers in one call: a month back and a month ahead
    // (both ends included).
    const from = dateKey(addDays(day, -30));
    const to = dateKey(addDays(day, 31));
    try {
      const response = await fetch(`/api/appointments/availability?from=${from}&to=${to}`, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as AvailabilityResponse;
      if (token !== loadToken) return;
      if (!data || !Array.isArray(data.days)) throw new Error('Некорректный ответ сервера');
      applyResponse(data);
    } catch (error) {
      if (token !== loadToken) return;
      apiState = 'unavailable';
      apiError = error instanceof Error ? error.message : 'Сервер недоступен';
    }
  }

  function reload(): void {
    void loadRange(selected);
  }

  function selectMode(next: CalendarMode): void {
    mode = next;
    if (next !== 'bookings') view = next;
  }

  function openDateView(value: string, nextView: CalendarView): void {
    if (!parseDay(value)) return;
    selected = value;
    onDateChange(value);
    view = nextView;
    mode = nextView;
    tick().then(() => {
      if (nextView === 'day') {
        const target = host?.querySelector<HTMLElement>('.timeline') ?? host?.querySelector<HTMLElement>('.day-cell[aria-pressed="true"]');
        target?.focus({ preventScroll: true });
      } else {
        const target = host?.querySelector<HTMLElement>('.timeline') ?? host?.querySelector<HTMLElement>('.month-grid');
        target?.focus({ preventScroll: true });
      }
    });
  }

  function navigate(direction: number): void {
    if (mode === 'bookings' || !grid) return;
    grid.navigate(direction);
  }

  function goToday(): void {
    if (mode === 'bookings') return;
    const next = today;
    if (next === selected) {
      grid?.refresh();
      return;
    }
    setSelected(next);
  }

  function pickDate(value: string): void {
    if (parseDay(value)) setSelected(value);
    else if (dateInput) dateInput.value = selected;
  }

  function changeRange(value: number): void {
    if (!Number.isFinite(value)) return;
    weekRange = clampRange(value);
    rangeTouched = true;
  }

  function resetRange(): void {
    rangeTouched = false;
    weekRange = 0;
  }

  function openDetails(appointment: Appointment): void {
    details = appointment;
    onAppointmentAction('client', { id: appointment.id, client: appointment.client });
    queueMicrotask(() => {
      if (detailsDialog && !detailsDialog.open) detailsDialog.showModal();
    });
  }

  function handleAppointmentAction(action: string, detail: { id?: string; client?: string }): void {
    onAppointmentAction(action, detail);
    const found = detail.id ? bookings.find((item) => item.id === detail.id) : bookings.find((item) => item.client === detail.client);
    if (!found) return;
    if (action === 'client') {
      openDetails(found);
      return;
    }
    toast(`Написать клиенту «${found.client || 'без имени'}»: контакты — в разделе «Контакты».`);
  }

  function openBooking(day: string, time: string): void {
    pendingSlot = { date: day, time };
    bookingMessage = '';
    bookingBusy = false;
    form = { ...form, service: form.service || allAppointments[0]?.service || '' };
    queueMicrotask(() => {
      if (dialog && !dialog.open) dialog.showModal();
    });
  }

  function closeBooking(): void {
    pendingSlot = null;
    bookingMessage = '';
    if (dialog?.open) dialog.close();
  }

  async function submitBooking(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!pendingSlot || bookingBusy) return;
    bookingBusy = true;
    bookingMessage = '';
    try {
      const response = await fetch('/api/appointments', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          date: pendingSlot.date,
          time: pendingSlot.time,
          service: form.service,
          client: form.client,
          contact: form.contact,
          comment: form.comment,
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof result?.message === 'string' ? result.message : 'Не удалось создать запись. Попробуйте позже.');
      }
      toast(`Вы записаны: ${dayFormat.format(parseDay(pendingSlot.date)!)} в ${pendingSlot.time}.`);
      closeBooking();
      reload();
    } catch (error) {
      bookingMessage = error instanceof Error ? error.message : 'Не удалось создать запись.';
    } finally {
      bookingBusy = false;
    }
  }

  let slotTitle = $derived.by(() => {
    if (!pendingSlot) return '';
    const day = parseDay(pendingSlot.date);
    return day ? `${dayTitle(formatters(locale), day)}, ${pendingSlot.time}` : pendingSlot.time;
  });

  let apiStatusText = $derived.by(() => {
    if (apiState === 'loading') return 'Загружаем расписание…';
    if (apiState === 'unavailable') return 'Сервер расписания недоступен — показаны только локальные данные.';
    return '';
  });
</script>

<div class="calendar" aria-label="Календарь" bind:this={root}>
  <div class="calendar__toolbar">
    <div class="calendar__modes" role="group" aria-label="Режим календаря">
      {#each modes as item (item.id)}
        <button
          type="button"
          class="calendar__mode"
          aria-label={item.label}
          aria-pressed={mode === item.id}
          title={item.label}
          onclick={() => selectMode(item.id)}
        >
          {#if item.id === 'day'}
            <CalendarClock size={20} aria-hidden="true" />
          {:else if item.id === 'week'}
            <CalendarRange size={20} aria-hidden="true" />
          {:else if item.id === 'month'}
            <CalendarDays size={20} aria-hidden="true" />
          {:else}
            <Rows3 size={20} aria-hidden="true" />
          {/if}
          <span class="calendar__mode-text">{item.label}</span>
        </button>
      {/each}
      <div class="calendar__wrap"></div>
      {#if mode !== 'bookings'}
        <div class="calendar__navigation">
          <button type="button" class="calendar__today" onclick={goToday}><Calendar1 size={20} aria-hidden="true" /></button>
          <button type="button" class="calendar__arrow" aria-label={navLabels[0]} onclick={() => navigate(-1)}>
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          <!--<h3 class="calendar__heading" aria-live="polite">{heading}</h3>-->
          <input
            class="calendar__picker"
            type="date"
            aria-label="Перейти к дате"
            value={selected}
            bind:this={dateInput}
            onchange={(event) => pickDate(event.currentTarget.value)}
          />
          <button type="button" class="calendar__arrow" aria-label={navLabels[1]} onclick={() => navigate(1)}>
            <ChevronRight size={20} aria-hidden="true" />
          </button>
          
        </div>
      {:else}
        <h3 class="calendar__heading calendar__heading--bookings" aria-live="polite">{heading}</h3>
      {/if}
    </div>
  </div>



  <!-- Сетка строится императивно (src/lib/calendar-dom.ts): бесконечный скролл
       требует точных измерений ширины колонок и позиции строк недель. -->
  <div class="calendar__body" class:calendar__body--hidden={mode === 'bookings'} bind:this={host}></div>

  {#if mode === 'month'}
    <div class="calendar__legend" aria-hidden="true">
      <span class="calendar__legend-item calendar__legend-item--free">свободно</span>
      <span class="calendar__legend-item calendar__legend-item--few">мало мест</span>
      <span class="calendar__legend-item calendar__legend-item--busy">занято</span>
      <span class="calendar__legend-item calendar__legend-item--off">нерабочий день</span>
    </div>
  {/if}

  {#if mode === 'bookings'}
    <div class="calendar__bookings">
      <AppointmentList
        appointments={bookings}
        bind:period={bookingPeriod}
        bind:status={bookingStatus}
        bind:query={bookingQuery}
        onAction={handleAppointmentAction}
      />
    </div>
  {/if}

  {#if mode === 'week'}
    <div class="calendar__range">
      <label class="calendar__range-label" for="calendar-range">
        <span>Дней в неделе</span>
        <output class="calendar__range-value" for="calendar-range">{effectiveRange}</output>
      </label>
      <input
        class="calendar__range-input"
        type="range"
        id="calendar-range"
        min={RANGE_MIN}
        max={RANGE_MAX}
        step="1"
        value={effectiveRange}
        aria-label="Количество дней в недельном режиме"
        oninput={(event) => changeRange(Number(event.currentTarget.value))}
      />
      {#if rangeTouched}
        <button type="button" class="calendar__range-reset" onclick={resetRange}>По ширине</button>
      {/if}
    </div>
  {/if}

  {#if apiState === 'unavailable'}
    <div class="calendar__notice" role="status">
      <span>{apiStatusText}</span>
      <button type="button" class="calendar__retry" onclick={reload}>
        <RotateCcw size={16} aria-hidden="true" /> Повторить
      </button>
    </div>
  {/if}

  <dialog class="calendar__dialog" bind:this={dialog} aria-labelledby="calendar-booking-title" onclose={closeBooking}>
    <form class="calendar__form" onsubmit={submitBooking}>
      <header class="calendar__dialog-head">
        <h3 id="calendar-booking-title">Запись на {slotTitle}</h3>
        <button type="button" class="calendar__dialog-close" aria-label="Закрыть" onclick={closeBooking}>
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <label>
        Услуга
        <input type="text" maxlength="200" required bind:value={form.service} placeholder="Например, лендинг" />
      </label>
      <label>
        Имя
        <input type="text" maxlength="100" required autocomplete="name" bind:value={form.client} />
      </label>
      <label>
        Контакт
        <input type="text" maxlength="200" autocomplete="email" bind:value={form.contact} placeholder="Телефон или email" />
      </label>
      <label>
        Комментарий
        <textarea rows="3" maxlength="2000" bind:value={form.comment}></textarea>
      </label>
      {#if bookingMessage}<p class="calendar__form-message" role="alert">{bookingMessage}</p>{/if}
      <div class="calendar__form-actions">
        <button type="button" class="calendar__button calendar__button--ghost" onclick={closeBooking}>Отмена</button>
        <button type="submit" class="calendar__button calendar__button--primary" disabled={bookingBusy}>
          {#if bookingBusy}<LoaderCircle size={16} aria-hidden="true" />{/if}
          Записаться
        </button>
      </div>
    </form>
  </dialog>

  <dialog class="calendar__dialog" bind:this={detailsDialog} aria-labelledby="calendar-details-title">
    {#if details}
      <header class="calendar__dialog-head">
        <h3 id="calendar-details-title">{details.client || 'Клиент'}</h3>
        <button type="button" class="calendar__dialog-close" aria-label="Закрыть" onclick={() => detailsDialog?.close()}>
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <dl class="calendar__details">
        <dt>Дата и время</dt>
        <dd>{dayFormat.format(parseDay(details.date) ?? new Date())}{details.allDay ? ' · весь день' : ` · ${details.time ?? '—'}`}</dd>
        <dt>Услуга</dt>
        <dd>{details.service || '—'}</dd>
        {#if details.master}<dt>Специалист</dt><dd>{details.master}</dd>{/if}
        <dt>Статус</dt>
        <dd>{details.status === 'done' ? 'Выполнена' : details.status === 'cancelled' ? 'Отменена' : 'Предстоит'}</dd>
      </dl>
    {/if}
  </dialog>
</div>

<style lang="scss">
  .calendar {
    display: flex;
    flex-direction: column;
    gap: var(--space-12);
    min-inline-size: 0;
    color: var(--ink);
    container: calendar / inline-size;
    flex-grow: 1;
    max-block-size: 100cqb;
  }

  .calendar__toolbar {
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-12);
  }

  .calendar__modes {
    display: flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: var(--space-4);
    padding: var(--space-4);
    border-radius: var(--radius-chip);
    background: var(--bg);
    justify-content: center;
    min-inline-size: max-content;
    block-size: max-content;

    & > button {
      flex-grow: 1;
    }
  }

  .calendar__mode {
    display: inline-flex;
    align-items: center;
    gap: var(--space-8);
    min-block-size: 2.75rem;
    padding: var(--space-8) var(--space-12);
    border: 0;
    border-radius: var(--radius-chip);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 0.875rem;
    font-weight: 600;
    cursor: pointer;
    transition:
      color var(--dur) var(--ease),
      background-color var(--dur) var(--ease),
      box-shadow var(--dur) var(--ease);

    min-inline-size: fit-content;
    inline-size: max-content;
    max-inline-size: calc(min(100%, 100px) / 4);

    &:hover {
      color: var(--ink);
    }

    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }

    &[aria-pressed='true'] {
      background: var(--surface);
      color: var(--ink);
      box-shadow: var(--shadow-sm);
    }
  }

  
  .calendar__heading {
    min-inline-size: min(310px, 100%, 100cqi);
    min-inline-size: calc-size(stretch, min(310px, size, 100cqi));
    inline-size: stretch;
    margin: 0;
    text-align: center;
    font-size: 1rem;
    font-family: var(--font-body);
    font-weight: 600;
    line-height: 1.3;
    place-content: center;
    place-items: center;
    max-inline-size: stretch;
    block-size: 2rem;
    min-block-size: max-content;
    max-block-size: 2rem;
  }

  .calendar__navigation {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: var(--space-4);
    flex-grow: 1;
    inline-size: auto;
    max-inline-size: min(100%, 100cqi);
    
    & > input {
      min-inline-size: fit-content;
      box-sizing: border-box;
      inline-size: auto;
      max-inline-size: 100%;
      flex-grow: 1;
    }

    .calendar__heading {
      inline-size: max-content;
      min-inline-size: fit-content;
      padding-inline: 0.5rem;
      max-inline-size: stretch;
    }

    & > button {
      place-content: center;
      place-items: center;
      flex-grow: 1;
      min-inline-size: max-content;
      inline-size: stretch;
      flex-wrap: nowrap;
      white-space: nowrap;
      text-wrap: nowrap;
      display: flex;
      gap: 0.5rem;
    }
  }

  .calendar__wrap {
    display: flex;
    flex-grow: 1;
  }

  .calendar__today,
  .calendar__arrow,
  .calendar__picker {
    min-block-size: 2.75rem;
    border: 1px solid var(--line);
    border-radius: var(--radius-chip);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
  }

  .calendar__today {
    padding-inline: var(--space-12);
    cursor: pointer;
    flex-grow: 1;
    max-inline-size: max-content;
    inline-size: stretch;
    flex-wrap: nowrap;
    white-space: nowrap;
    text-wrap: nowrap;
  }

  .calendar__arrow {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-inline-size: 2.75rem;
    padding: 0;
    cursor: pointer;
    aspect-ratio: 1 / 1;
    max-inline-size: 2rem;
  }

  .calendar__picker {
    padding-inline: var(--space-8);
    font-size: 0.875rem;
  }

  .calendar__today,
  .calendar__arrow,
  .calendar__picker {
    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  }


  .calendar__heading--bookings {
    text-align: center;
  }

  .calendar__notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-8);
    padding: var(--space-8) var(--space-12);
    border: 1px solid var(--line);
    border-radius: var(--radius-chip);
    background: var(--surface-pink);
    color: var(--ink-2);
    font-size: 0.875rem;
  }

  .calendar__retry {
    display: inline-flex;
    align-items: center;
    gap: var(--space-4);
    min-block-size: 2.75rem;
    padding-inline: var(--space-12);
    border: 1px solid var(--line);
    border-radius: var(--radius-chip);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 0.875rem;
    cursor: pointer;
  }

  .calendar__body {
    min-inline-size: 0;
    flex-grow: 1;
    block-size: stretch;
  }

  .calendar__body--hidden {
    display: none;
  }

  .calendar__legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-8) var(--space-16);
    color: var(--ink-3);
    font-size: 0.75rem;
    padding-inline: 0.5rem;
  }

  .calendar__legend-item {
    display: inline-flex;
    align-items: center;
    gap: var(--space-4);

    &::before {
      content: '';
      inline-size: 0.5rem;
      block-size: 0.5rem;
      border-radius: 50%;
      background: currentColor;
    }
  }

  .calendar__legend-item--free::before {
    background: var(--ok);
  }

  .calendar__legend-item--few::before {
    background: var(--warn);
  }

  .calendar__legend-item--busy::before {
    background: var(--ink-3);
  }

  .calendar__legend-item--off::before {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--ink-3);
  }

  .calendar__bookings {
    min-block-size: 0;
    flex-grow: 1;
  }

  .calendar__range {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: var(--space-12);
    padding-block: var(--space-4);
    padding-inline: 0.5rem;
  }

  .calendar__range-label {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    color: var(--ink-2);
    font-size: 0.8125rem;
    white-space: nowrap;
  }

  .calendar__range-value {
    min-inline-size: 1.5em;
    color: var(--ink);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    text-align: end;
  }

  .calendar__range-input {
    flex: 1 1 auto;
    min-inline-size: 0;
    min-block-size: 2.75rem;
    padding-inline: var(--space-4);
    border: 0;
    background: transparent;
    accent-color: var(--accent);
    cursor: pointer;

    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  }

  .calendar__range-reset {
    min-block-size: 2.75rem;
    padding-inline: var(--space-12);
    border: 1px solid var(--line);
    border-radius: var(--radius-chip);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 0.8125rem;
    cursor: pointer;
  }

  .calendar__dialog {
    inline-size: min(28rem, calc(100vw - 2rem));
    padding: var(--space-24);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--surface);
    color: var(--ink);
    box-shadow: var(--shadow);

    &::backdrop {
      background: rgb(0 0 0 / 45%);
    }
  }

  .calendar__dialog-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-12);
    margin-block-end: var(--space-16);

    h3 {
      margin: 0;
      font-size: 1.125rem;
    }
  }

  .calendar__dialog-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    inline-size: 2.75rem;
    block-size: 2.75rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius-chip);
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;

    &:hover {
      background: var(--bg);
      color: var(--ink);
    }

    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  }

  .calendar__form {
    display: grid;
    gap: var(--space-12);

    label {
      display: grid;
      gap: var(--space-4);
      color: var(--ink-2);
      font-size: 0.8125rem;
    }

    input,
    textarea {
      padding: var(--space-8) var(--space-12);
      border: 1px solid var(--line);
      border-radius: var(--radius-chip);
      background: var(--bg);
      color: var(--ink);
      font: inherit;
      font-size: 0.9375rem;

      &:focus-visible {
        outline: 3px solid var(--accent);
        outline-offset: 2px;
      }
    }

    textarea {
      resize: vertical;
    }
  }

  .calendar__form-message {
    margin: 0;
    color: var(--danger);
    font-size: 0.875rem;
  }

  .calendar__form-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-8);
  }

  .calendar__button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-8);
    min-block-size: 2.75rem;
    padding-inline: var(--space-16);
    border: 1px solid var(--line);
    border-radius: var(--radius-chip);
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: 0.9375rem;
    font-weight: 600;
    cursor: pointer;

    &:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }

    &:disabled {
      opacity: 0.6;
      cursor: wait;
    }
  }

  .calendar__button--primary {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-ink);
  }

  .calendar__details {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: var(--space-8) var(--space-16);
    margin: 0;

    dt {
      color: var(--ink-3);
      font-size: 0.8125rem;
    }

    dd {
      margin: 0;
      font-size: 0.9375rem;
    }
  }

  @container (max-width: 42rem) {
    .calendar__toolbar {
      align-items: stretch;
    }

    .calendar__modes {
      inline-size: 100%;
      justify-content: space-between;
      flex-wrap: wrap;
      min-inline-size: 0px;
      max-inline-size: stretch;

      & > button {
        min-inline-size: fit-content;
        flex-grow: 1;
      }
    }

    .calendar__mode {
      flex-grow: 1;
      justify-content: center;
      padding-inline: 0.5rem;
      min-inline-size: fit-content;
    }

    .calendar__mode-text {
      display: none;
    }

    .calendar__navigation {
      inline-size: auto;
      flex-wrap: nowrap;
      justify-content: center;
      max-inline-size: min(100%, 100cqi);
      justify-content: stretch;
    }

    .calendar__wrap {
      display: revert-rule;
      inline-size: stretch;
    }

    .calendar__heading {
      min-inline-size: 0;
      flex: 1 1 auto;
      font-size: 0.9rem;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .calendar__mode {
      transition: none;
    }
  }
</style>
