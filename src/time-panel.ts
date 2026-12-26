const TIMEZONES_KEY = "cwsp-calendar-timezones";
const ALARMS_KEY = "cwsp-calendar-alarms";

interface AlarmRecord {
    id: string;
    time: string;
    label: string;
    enabled: boolean;
}

function readJson<T>(key: string, fallback: T): T {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
}

function writeJson(key: string, value: unknown): void {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        /* private mode / quota */
    }
}

function pad(value: number): string {
    return String(value).padStart(2, "0");
}

function localTimeKey(date: Date): string {
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Internal "Время" tab of the calendar: clock, time zones, alarms. */
export class TimePanel {
    #host: HTMLElement | null = null;
    #timeZones: string[] = [];
    #alarms: AlarmRecord[] = [];
    #lastAlarmKey = "";
    #timer = 0;
    #message = "";
    #visible = false;
    #zonesSig = "";
    #alarmsSig = "";

    mount(host: HTMLElement): void {
        this.#host = host;
        host.innerHTML = `<div class="cw-time">
    <div class="cw-time__clock">
        <div class="cw-time__now" data-time-now>--:--</div>
        <div class="cw-time__date" data-time-date></div>
        <div class="cw-time__zone" data-time-zone></div>
    </div>
    <div class="cw-card">
        <h3 class="cw-card__title">Часовые пояса</h3>
        <form class="cw-card__form" data-tz-form>
            <select data-tz-select aria-label="Часовой пояс"></select>
            <button type="submit">Добавить</button>
        </form>
        <ul class="cw-card__list" data-tz-list></ul>
        <p class="cw-card__empty" data-tz-empty>Добавьте часовой пояс, чтобы видеть время рядом.</p>
    </div>
    <div class="cw-card">
        <h3 class="cw-card__title">Будильники</h3>
        <form class="cw-card__form" data-alarm-form>
            <input type="time" data-alarm-time aria-label="Время будильника" required />
            <input type="text" data-alarm-label placeholder="Название" maxlength="80" />
            <button type="submit">Добавить</button>
        </form>
        <ul class="cw-card__list" data-alarm-list></ul>
        <p class="cw-card__empty" data-alarm-empty>Будильников пока нет.</p>
        <p class="cw-card__notice" data-alarm-notice hidden></p>
    </div>
</div>`;

        this.#timeZones = readJson<string[]>(TIMEZONES_KEY, ["UTC"]);
        if (!Array.isArray(this.#timeZones)) this.#timeZones = ["UTC"];
        this.#alarms = readJson<AlarmRecord[]>(ALARMS_KEY, []);
        if (!Array.isArray(this.#alarms)) this.#alarms = [];

        this.#populateTimezones();
        host.querySelector<HTMLFormElement>("[data-tz-form]")?.addEventListener("submit", (event) => {
            event.preventDefault();
            const select = host.querySelector<HTMLSelectElement>("[data-tz-select]");
            const zone = String(select?.value || "").trim();
            if (!zone || this.#timeZones.includes(zone)) return;
            this.#timeZones = [...this.#timeZones, zone];
            writeJson(TIMEZONES_KEY, this.#timeZones);
            this.#paintTime();
        });

        host.querySelector<HTMLFormElement>("[data-alarm-form]")?.addEventListener("submit", (event) => {
            event.preventDefault();
            const time = host.querySelector<HTMLInputElement>("[data-alarm-time]");
            const label = host.querySelector<HTMLInputElement>("[data-alarm-label]");
            if (!time?.value) return;
            this.#alarms = [
                ...this.#alarms,
                {
                    id: `alarm-${Date.now()}-${Math.random().toString(16).slice(2)}`,
                    time: time.value.slice(0, 5),
                    label: String(label?.value || "").trim() || "Будильник",
                    enabled: true,
                },
            ];
            writeJson(ALARMS_KEY, this.#alarms);
            time.value = "";
            if (label) label.value = "";
            this.#paintTime();
        });

        host.querySelector("[data-tz-list]")?.addEventListener("click", (event) => {
            const button = (event.target as Element | null)?.closest<HTMLElement>("[data-remove-zone]");
            if (!button) return;
            const zone = button.dataset.removeZone;
            this.#timeZones = this.#timeZones.filter((item) => item !== zone);
            writeJson(TIMEZONES_KEY, this.#timeZones);
            this.#paintTime();
        });

        host.querySelector("[data-alarm-list]")?.addEventListener("click", (event) => {
            const remove = (event.target as Element | null)?.closest<HTMLElement>("[data-remove-alarm]");
            if (!remove) return;
            this.#alarms = this.#alarms.filter((item) => item.id !== remove.dataset.removeAlarm);
            writeJson(ALARMS_KEY, this.#alarms);
            this.#paintTime();
        });

        host.querySelector("[data-alarm-list]")?.addEventListener("change", (event) => {
            const input = (event.target as Element | null)?.closest<HTMLInputElement>("[data-alarm-enabled]");
            if (!input) return;
            const id = input.dataset.alarmEnabled;
            this.#alarms = this.#alarms.map((item) =>
                item.id === id ? { ...item, enabled: input.checked } : item
            );
            writeJson(ALARMS_KEY, this.#alarms);
        });
        this.#paintTime();
    }

    start(): void {
        if (!this.#host) return;
        if (this.#visible) this.#paintTime();
        if (!this.#timer) this.#timer = window.setInterval(() => this.#tick(), 1000);
    }

    stop(): void {
        if (this.#timer) clearInterval(this.#timer);
        this.#timer = 0;
    }

    refresh(): void {
        if (this.#visible) this.#paintTime();
    }

    setVisible(visible: boolean): void {
        this.#visible = visible;
        if (visible) this.#paintTime();
    }

    #populateTimezones(): void {
        const host = this.#host;
        const select = host?.querySelector<HTMLSelectElement>("[data-tz-select]");
        if (!select) return;
        let zones: string[] = [];
        try {
            const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
            zones = typeof supported === "function" ? supported("timeZone") : [];
        } catch {
            zones = [];
        }
        if (!zones.length) {
            zones = [
                "UTC",
                "Europe/Moscow",
                "Europe/Berlin",
                "Europe/London",
                "America/New_York",
                "America/Los_Angeles",
                "Asia/Tokyo",
                "Asia/Shanghai",
                "Australia/Sydney",
            ];
        }
        select.replaceChildren(
            ...zones.map((zone) => {
                const option = document.createElement("option");
                option.value = zone;
                option.textContent = zone;
                return option;
            })
        );
    }

    #tick(): void {
        if (this.#visible) this.#paintTime();
        this.#checkAlarms();
    }

    #setText(el: Element | null, text: string): void {
        if (el && el.textContent !== text) el.textContent = text;
    }

    #checkAlarms(): void {
        const now = new Date();
        const key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${localTimeKey(now)}`;
        for (const alarm of this.#alarms) {
            if (!alarm.enabled || alarm.time !== localTimeKey(now)) continue;
            const fired = `${alarm.id}:${key}`;
            if (this.#lastAlarmKey === fired) continue;
            this.#lastAlarmKey = fired;
            this.#message = `Будильник: ${alarm.label} (${alarm.time})`;
            this.#paintTime();
            this.#host?.dispatchEvent(
                new CustomEvent("cw-calendar-alarm", {
                    bubbles: true,
                    composed: true,
                    detail: { alarm },
                })
            );
            try {
                if (typeof Notification !== "undefined" && Notification.permission === "granted") {
                    new Notification(alarm.label, { body: `Будильник на ${alarm.time}` });
                }
            } catch {
                /* notifications optional */
            }
        }
    }

    #paintTime(): void {
        const host = this.#host;
        if (!host || !this.#visible) return;
        const now = new Date();
        const locale = navigator.language || "ru-RU";
        const timeNow = host.querySelector<HTMLElement>("[data-time-now]");
        this.#setText(
            timeNow,
            new Intl.DateTimeFormat(locale, {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hourCycle: "h23",
            }).format(now)
        );
        this.#setText(
            host.querySelector<HTMLElement>("[data-time-date]"),
            new Intl.DateTimeFormat(locale, { dateStyle: "full" }).format(now)
        );
        let zone = "UTC";
        try {
            zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        } catch {
            /* ignore */
        }
        this.#setText(host.querySelector<HTMLElement>("[data-time-zone]"), `Локальный пояс: ${zone}`);

        const tzList = host.querySelector<HTMLElement>("[data-tz-list]");
        const tzEmpty = host.querySelector<HTMLElement>("[data-tz-empty]");
        const zonesSig = JSON.stringify(this.#timeZones);
        if (tzList && zonesSig !== this.#zonesSig) {
            this.#zonesSig = zonesSig;
            tzList.replaceChildren(
                ...this.#timeZones.map((timeZone) => {
                    const item = document.createElement("li");
                    item.className = "cw-card__row";
                    item.dataset.zoneRow = timeZone;
                    const main = document.createElement("div");
                    main.className = "cw-card__row-main";
                    const title = document.createElement("span");
                    title.className = "cw-card__row-title";
                    title.textContent = timeZone;
                    const sub = document.createElement("span");
                    sub.className = "cw-card__row-sub";
                    sub.dataset.zoneSub = timeZone;
                    main.append(title, sub);
                    const time = document.createElement("span");
                    time.className = "cw-card__row-time";
                    time.dataset.zoneTime = timeZone;
                    const remove = document.createElement("button");
                    remove.type = "button";
                    remove.className = "cw-card__icon-btn";
                    remove.dataset.removeZone = timeZone;
                    remove.setAttribute("aria-label", `Удалить ${timeZone}`);
                    remove.innerHTML = '<ui-icon icon="x" aria-hidden="true"></ui-icon>';
                    item.append(main, time, remove);
                    return item;
                })
            );
        }
        if (tzList) {
            for (const timeZone of this.#timeZones) {
                const sub = tzList.querySelector<HTMLElement>(`[data-zone-sub="${CSS.escape(timeZone)}"]`);
                try {
                    this.#setText(
                        sub,
                        new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" }).format(now)
                    );
                } catch {
                    this.#setText(sub, "");
                }
                const time = tzList.querySelector<HTMLElement>(`[data-zone-time="${CSS.escape(timeZone)}"]`);
                try {
                    this.#setText(
                        time,
                        new Intl.DateTimeFormat(locale, {
                            timeZone,
                            hour: "2-digit",
                            minute: "2-digit",
                            hourCycle: "h23",
                        }).format(now)
                    );
                } catch {
                    this.#setText(time, "—");
                }
            }
        }
        if (tzEmpty) {
            const hidden = this.#timeZones.length > 0;
            if (tzEmpty.hidden !== hidden) tzEmpty.hidden = hidden;
        }

        const alarmList = host.querySelector<HTMLElement>("[data-alarm-list]");
        const alarmEmpty = host.querySelector<HTMLElement>("[data-alarm-empty]");
        const alarmsSig = JSON.stringify(this.#alarms.map(({ id, time, label }) => [id, time, label]));
        if (alarmList && alarmsSig !== this.#alarmsSig) {
            this.#alarmsSig = alarmsSig;
            alarmList.replaceChildren(
                ...this.#alarms.map((alarm) => {
                    const item = document.createElement("li");
                    item.className = "cw-card__row";
                    const checkbox = document.createElement("input");
                    checkbox.type = "checkbox";
                    checkbox.checked = alarm.enabled;
                    checkbox.dataset.alarmEnabled = alarm.id;
                    checkbox.setAttribute("aria-label", `Включить будильник ${alarm.label}`);
                    const main = document.createElement("div");
                    main.className = "cw-card__row-main";
                    const title = document.createElement("span");
                    title.className = "cw-card__row-title";
                    title.textContent = alarm.label;
                    main.append(title);
                    const time = document.createElement("span");
                    time.className = "cw-card__row-time";
                    time.textContent = alarm.time;
                    const remove = document.createElement("button");
                    remove.type = "button";
                    remove.className = "cw-card__icon-btn";
                    remove.dataset.removeAlarm = alarm.id;
                    remove.setAttribute("aria-label", `Удалить будильник ${alarm.label}`);
                    remove.innerHTML = '<ui-icon icon="trash" aria-hidden="true"></ui-icon>';
                    item.append(checkbox, main, time, remove);
                    return item;
                })
            );
        }
        if (alarmEmpty) {
            const hidden = this.#alarms.length > 0;
            if (alarmEmpty.hidden !== hidden) alarmEmpty.hidden = hidden;
        }
        const notice = host.querySelector<HTMLElement>("[data-alarm-notice]");
        if (notice) {
            const hidden = !this.#message;
            if (notice.hidden !== hidden) notice.hidden = hidden;
            this.#setText(notice, this.#message);
        }
    }
}
