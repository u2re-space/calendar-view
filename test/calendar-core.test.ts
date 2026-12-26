import test from "node:test";
import assert from "node:assert/strict";
import {
    addDays,
    addMonths,
    dateKey,
    isoWeekNumber,
    normalizeEvent,
    packIntervals,
    parseDay,
    timelineInterval,
} from "../src/core.ts";

test("calendar date helpers use civil dates", () => {
    const date = parseDay("2026-03-29");
    assert.ok(date);
    assert.equal(dateKey(addDays(date, 1)), "2026-03-30");
    assert.equal(dateKey(addMonths(parseDay("2026-01-31")!, 1)), "2026-02-28");
    assert.equal(isoWeekNumber(parseDay("2026-01-01")!), 1);
});

test("normalizeEvent accepts all-day and timed ISO records", () => {
    const allDay = normalizeEvent({ id: "a", title: "All day", start: "2026-05-01" });
    assert.equal(allDay.value.allDay, true);
    assert.equal(allDay.endMs! - allDay.startMs, 86_400_000);

    const timed = normalizeEvent({
        id: "b",
        title: "Meet",
        start: "2026-05-01T10:00:00+03:00",
        end: "2026-05-01T11:30:00+03:00",
    });
    assert.equal(timed.value.allDay, false);
    assert.equal(timed.endMs! - timed.startMs, 90 * 60_000);
    assert.throws(() => normalizeEvent({ id: "c", title: "Bad", start: "2026-05-01T10:00:00" }));
});

test("timeline intervals pack overlapping events into lanes", () => {
    const day = parseDay("2026-05-01")!;
    const from = day.getTime();
    const to = from + 86_400_000;
    const records = [
        normalizeEvent({ id: "1", title: "A", start: "2026-05-01T09:00:00+00:00", end: "2026-05-01T10:00:00+00:00" }),
        normalizeEvent({ id: "2", title: "B", start: "2026-05-01T09:30:00+00:00", end: "2026-05-01T10:30:00+00:00" }),
        normalizeEvent({ id: "3", title: "C", start: "2026-05-01T10:00:00+00:00", end: "2026-05-01T11:00:00+00:00" }),
    ];
    const groups = packIntervals(records.map((record) => timelineInterval(record, from, to)));
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.ends.length, 2);
    assert.deepEqual(
        groups[0]!.items.map((item) => [item.record.value.id, item.lane]),
        [
            ["1", 0],
            ["2", 1],
            ["3", 0],
        ]
    );
});
