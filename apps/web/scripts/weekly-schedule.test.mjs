import assert from "node:assert/strict";
import { test } from "node:test";
import { weeklyRulesError } from "../src/lib/api/calendar-contract.mjs";
import {
  applyToDays,
  mondayToFriday,
  rulesFromSchedule,
  scheduleFromRules,
  validateDay,
  validateSchedule,
} from "../src/lib/api/weekly-schedule.mjs";

const split = [
  { weekday: "MONDAY", startTime: "17:00", endTime: "24:00" },
  { weekday: "MONDAY", startTime: "09:00", endTime: "13:00" },
  { weekday: "WEDNESDAY", startTime: "10:00", endTime: "12:00" },
];

test("Monday–Friday preset excludes a weekday source without adding Saturday", () => {
  assert.deepEqual(mondayToFriday("MONDAY"), [
    "TUESDAY",
    "WEDNESDAY",
    "THURSDAY",
    "FRIDAY",
  ]);
  assert.deepEqual(mondayToFriday("WEDNESDAY"), [
    "MONDAY",
    "TUESDAY",
    "THURSDAY",
    "FRIDAY",
  ]);
});

test("Monday–Friday preset keeps all five weekdays for bulk apply or a weekend source", () => {
  const expected = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"];
  assert.deepEqual(mondayToFriday(), expected);
  assert.deepEqual(mondayToFriday("SATURDAY"), expected);
  assert.deepEqual(mondayToFriday("SUNDAY"), expected);
});

test("a saved rule list round-trips through the per-day model", () => {
  const week = scheduleFromRules(split);
  assert.equal(week.TUESDAY.open, false);
  assert.deepEqual(week.MONDAY.ranges, [
    { start: "09:00", end: "13:00" },
    { start: "17:00", end: "24:00" },
  ]);
  const rules = rulesFromSchedule(week);
  assert.deepEqual(rules, [
    { weekday: "MONDAY", startTime: "09:00", endTime: "13:00" },
    { weekday: "MONDAY", startTime: "17:00", endTime: "24:00" },
    { weekday: "WEDNESDAY", startTime: "10:00", endTime: "12:00" },
  ]);
  assert.equal(weeklyRulesError(rules), null);
});

test("a closed day produces no slots even with leftover ranges", () => {
  const week = scheduleFromRules(split);
  week.MONDAY.open = false;
  assert.deepEqual(
    rulesFromSchedule(week).map(({ weekday }) => weekday),
    ["WEDNESDAY"],
  );
});

test("applying a day copies it to the chosen days without sharing state", () => {
  const week = scheduleFromRules(split);
  const next = applyToDays(week, week.MONDAY, ["FRIDAY", "SATURDAY"]);
  assert.deepEqual(next.FRIDAY, week.MONDAY);
  assert.deepEqual(next.SATURDAY.ranges, week.MONDAY.ranges);
  next.FRIDAY.ranges[0].start = "08:00";
  assert.equal(next.SATURDAY.ranges[0].start, "09:00");
  assert.equal(week.MONDAY.ranges[0].start, "09:00");
  assert.equal(next.TUESDAY.open, false);
  assert.equal(weeklyRulesError(rulesFromSchedule(next)), null);
});

test("validation reports Spanish inline errors per range", () => {
  const day = (...ranges) => ({
    open: true,
    ranges: ranges.map(([start, end]) => ({ start, end })),
  });
  assert.deepEqual(validateDay({ open: false, ranges: [] }), {
    day: null,
    ranges: [],
  });
  assert.match(validateDay(day()).day, /al menos una franja/);
  assert.deepEqual(validateDay(day(["09:00", "13:00"], ["17:00", "24:00"])), {
    day: null,
    ranges: [null, null],
  });
  assert.equal(
    validateDay(day(["", "13:00"])).ranges[0],
    "Completá el inicio y el fin.",
  );
  assert.equal(
    validateDay(day(["13:00", "13:00"])).ranges[0],
    "El fin debe ser posterior al inicio.",
  );
  assert.match(validateDay(day(["24:00", "24:00"])).ranges[0], /inicio/);
  assert.equal(
    validateDay(day(["09:00", "13:00"], ["12:00", "18:00"])).ranges[1],
    "La 2.ª franja debe empezar después de que termine la 1.ª.",
  );
  // Back-to-back ranges are allowed by the contract (no overlap).
  assert.equal(
    validateDay(day(["09:00", "13:00"], ["13:00", "18:00"])).ranges[1],
    null,
  );
});

test("whole-week validation lists only the invalid days and caps the total", () => {
  const week = scheduleFromRules(split);
  assert.deepEqual(validateSchedule(week), { days: {}, form: null });
  week.WEDNESDAY.ranges = [{ start: "12:00", end: "10:00" }];
  const { days } = validateSchedule(week);
  assert.deepEqual(Object.keys(days), ["WEDNESDAY"]);
  assert.equal(
    days.WEDNESDAY.ranges[0],
    "El fin debe ser posterior al inicio.",
  );
});
