import test from "node:test";
import assert from "node:assert/strict";
import { splitCalendar, singleEvent, mergeCalendar, makeEvent, occurrences, overlaps, summary } from "../src/ical.js";

const wrap = (...entries) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", ...entries, "END:VCALENDAR", ""].join("\r\n");
const event = (uid, ...lines) =>
  ["BEGIN:VEVENT", "UID:" + uid, "DTSTAMP:20260101T000000Z", ...lines, "END:VEVENT"].join("\r\n");
const jan = Date.parse("2026-01-01");
const feb = Date.parse("2026-02-01");
const zone = [
  "BEGIN:VTIMEZONE", "TZID:Custom", "BEGIN:STANDARD", "DTSTART:19700101T000000",
  "TZOFFSETFROM:+0300", "TZOFFSETTO:+0300", "END:STANDARD", "END:VTIMEZONE"
].join("\r\n");
const recurring = event("abc", "SUMMARY:晨会", "DTSTART;TZID=Custom:20260101T090000",
  "DURATION:PT30M", "RRULE:FREQ=DAILY;COUNT=5", "EXDATE;TZID=Custom:20260102T090000",
  "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT5M", "DESCRIPTION:提醒", "END:VALARM");
const changes = [
  event("abc", "SUMMARY:改期", "RECURRENCE-ID:20260103T060000Z",
    "DTSTART:20260120T100000Z", "DTEND:20260120T110000Z"),
  event("abc", "STATUS:CANCELLED", "RECURRENCE-ID;TZID=Custom:20260104T090000",
    "DTSTART;TZID=Custom:20260104T090000"),
];

test("Google export groups exceptions by UID and keeps alarms and timezone definitions", () => {
  const text = wrap("METHOD:PUBLISH", zone, recurring, event("b", "DTSTART:20260120T100000Z"), ...changes);
  const entries = splitCalendar("\ufeff" + text);
  assert.deepEqual(entries.map(e => e.uid), ["abc", "b"]);
  const [first, second] = entries;
  assert.match(first.ics, /BEGIN:VTIMEZONE/);
  assert.match(first.ics, /BEGIN:VALARM/);
  assert.doesNotMatch(first.ics, /METHOD:|UID:b/);
  assert.equal(singleEvent(first.ics).ics, first.ics);
  assert.throws(() => singleEvent(text));
  const exported = mergeCalendar([first.ics, second.ics]);
  assert.equal(exported.match(/BEGIN:VTIMEZONE/g).length, 1);
  assert.equal(splitCalendar(exported).length, 2);
  assert.deepEqual(splitCalendar(mergeCalendar([])), []);
});

test("UTC and local RECURRENCE-ID overrides, cancellation and EXDATE survive date filters", () => {
  const ics = wrap(zone, recurring, ...changes);
  const result = occurrences(ics, jan, feb);
  assert.deepEqual(result.map(v => v.start), [
    "2026-01-01T06:00:00.000Z", "2026-01-05T06:00:00.000Z", "2026-01-20T10:00:00.000Z"
  ]);
  assert.ok(result.every(v => v.recurring));
  assert.equal(result[0].end, "2026-01-01T06:30:00.000Z");
  assert.equal(result[2].title, "改期");
  assert.equal(overlaps(ics, Date.parse("2026-01-02"), Date.parse("2026-01-05")), false);
  assert.equal(overlaps(ics, Date.parse("2026-01-19"), feb), true);
  assert.equal(overlaps(ics, -Infinity, jan), false);
  assert.equal(overlaps(ics, feb, Infinity), false);
  assert.throws(() => makeEvent({ title: "改期", ...result[0] }, ics));
});

test("date-only event uses Shanghai midnight with a one-day default duration", () => {
  const ics = wrap(event("date", "DTSTART;VALUE=DATE:20260102"));
  const from = Date.parse("2026-01-01T16:00:00Z");
  assert.equal(overlaps(ics, jan, from), false);
  assert.equal(overlaps(ics, from, from + 1), true);
  assert.equal(overlaps(ics, from + 86400000, Infinity), false);
  const [item] = occurrences(ics, jan, feb);
  assert.equal(item.start, "2026-01-02");
  assert.equal(item.end, "2026-01-03");
  assert.ok(item.allDay);
});

test("floating start times, zero duration, RDATE and IANA timezone without VTIMEZONE", () => {
  const item = wrap(event("a", "DTSTART:20260101T080000", "RDATE:20260102T080000,20260103T080000"));
  assert.equal(occurrences(item, jan, feb).length, 3);
  assert.equal(overlaps(item, jan - 1, jan), false);
  assert.equal(overlaps(item, jan, jan + 1), true);
  const dst = wrap(event("b", "DTSTART;TZID=America/New_York:20260307T090000", "RRULE:FREQ=DAILY;COUNT=2"));
  assert.deepEqual(occurrences(dst, jan, Date.parse("2026-04-01")).map(e => e.start),
    ["2026-03-07T14:00:00.000Z", "2026-03-08T13:00:00.000Z"]);
});

test("inclusive UTC UNTIL compares real instants for unembedded TZIDs", () => {
  const ics = wrap(event("a", "DTSTART;TZID=Asia/Shanghai:20260101T090000",
    "RRULE:FREQ=DAILY;UNTIL=20260103T010000Z", "EXDATE;VALUE=DATE:20260102"));
  assert.deepEqual(occurrences(ics, jan, feb).map(e => e.start),
    ["2026-01-01T01:00:00.000Z", "2026-01-03T01:00:00.000Z"]);
  const ny = wrap(event("b", "DTSTART;TZID=America/New_York:20260101T090000",
    "RRULE:FREQ=DAILY;UNTIL=20260102T120000Z"));
  assert.equal(occurrences(ny, jan, feb).length, 1);
});

test("new and edited events escape text and retain metadata", () => {
  const data = { title: "午休,☕;\nUID:bad", location: "A\\B", description: "一\n二",
    start: "2026-01-25T15:00:00Z", end: "2026-01-25T16:00:00Z", allDay: false };
  const made = makeEvent(data);
  const [item] = occurrences(made.ics, jan, feb);
  for (const key of ["title", "location", "description"]) assert.equal(item[key], data[key]);
  assert.equal(singleEvent(made.ics).uid, made.uid);
  const original = wrap(event("id", "DTSTART:20260102T050000Z", "DURATION:PT2H", "SEQUENCE:3",
    "SUMMARY;VALUE=URI:old", "X-FOO:retained", "BEGIN:VALARM", "ACTION:DISPLAY",
    "TRIGGER:-PT5M", "DESCRIPTION:提醒", "END:VALARM"));
  const edited = makeEvent({ ...data, start: "2026-01-02", end: "2026-01-04", allDay: true }, original);
  assert.equal(edited.uid, "id");
  assert.equal(singleEvent(edited.ics).uid, "id");
  assert.equal(summary(edited.ics).title, data.title);
  assert.match(edited.ics, /SEQUENCE:4/);
  assert.match(edited.ics, /X-FOO:retained/);
  assert.match(edited.ics, /BEGIN:VALARM/);
  assert.doesNotMatch(edited.ics, /DURATION:PT2H/);
  assert.equal(occurrences(edited.ics, jan, feb)[0].end, "2026-01-04");
});

test("reject malformed dates, mixed resources and invalid recurrence rules", () => {
  const a = event("a", "DTSTART:20260101T120000Z");
  for (const text of ["<html>bad</html>", wrap(a, a), wrap("BEGIN:VTODO", "END:VTODO"),
    wrap(event("x", "DTSTART;VALUE=DATE:20260231")), wrap(event("x", "DTSTART:20260101T250000Z")),
    wrap(event("x", "DTSTART:20260101T010000Z", "RRULE:FREQ=DAILY;INTERVAL=0")),
    wrap(event("x", "DTSTART:20260102T010000Z", "DTEND:20260101T010000Z"))]) {
    assert.throws(() => splitCalendar(text));
  }
  assert.throws(() => singleEvent(wrap(a, event("b", "DTSTART:20260101T120000Z"))));
  for (const [start, end] of [["2026-02-30", "2026-03-02"], ["2026-01-02", "2026-01-02"]]) {
    assert.throws(() => makeEvent({title: "a", start, end, allDay: true}));
  }
});

test("seek a long-running daily rule without exhausting the Worker", () => {
  const ics = wrap(event("id", "DTSTART:19700101T000000Z", "RRULE:FREQ=DAILY"));
  assert.equal(occurrences(ics, jan, feb).length, 31);
  assert.equal(overlaps(ics, jan, Infinity), true);
});

test("index only simple active events", () => {
  const simple = wrap(event("id", "DTSTART:20260101T000000Z"));
  assert.deepEqual(summary(simple), occurrences(simple, jan, feb)[0]);
  assert.equal(summary(wrap(event("id", "DTSTART:20260101T000000Z", "STATUS:CANCELLED"))), null);
  assert.equal(summary(wrap(zone, recurring, ...changes)), null);
  assert.equal(summary("invalid"), null);
});

test("do not interpret cancellation messages or bad snapshots as empty calendars", () => {
  assert.throws(() => splitCalendar(wrap("METHOD:CANCEL", event("old", "STATUS:CANCELLED"))));
  assert.throws(() => splitCalendar(wrap("BEGIN:VEVENT", "END:VTODO")));
  assert.deepEqual(splitCalendar(wrap("METHOD:PUBLISH"), true), []);
  const rows = splitCalendar(wrap("METHOD:PUBLISH", zone, recurring,
    event("cancelled", "STATUS:CANCELLED"), event("active", "DTSTART;TZID=Custom:20260102T100000")), true);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].summary, null);
  assert.equal(rows[1].summary, null);
  assert.deepEqual(rows[2].summary, summary(rows[2].ics));
  assert.equal(rows[2].summary.start, "2026-01-02T07:00:00.000Z");
});
