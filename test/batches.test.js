import test from "node:test";
import assert from "node:assert/strict";
import { batches } from "../public/batches.js";
import { splitCalendar } from "../src/ical.js";

const zone = [
  "BEGIN:VTIMEZONE", "TZID:Asia/Shanghai", "BEGIN:STANDARD", "DTSTART:19700101T000000",
  "TZOFFSETFROM:+0800", "TZOFFSETTO:+0800", "END:STANDARD", "END:VTIMEZONE",
].join("\r\n");
const event = (name, moved = false) => [
  "BEGIN:VEVENT", moved ? "UID;VALUE=TEXT:" + name : "UID:" + name,
  ...(moved ? ["RECURRENCE-ID;TZID=Asia/Shanghai:20260210T120000"] : ["RRULE:FREQ=MONTHLY;COUNT=2"]),
  "DTSTART;TZID=Asia/Shanghai:20260110T120000", "SUMMARY:测试", " 日程",
  "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:提醒", "TRIGGER:-PT30M", "END:VALARM",
  "END:VEVENT",
].join("\r\n");
const fixture = count => {
  const names = Array.from({length: count}, (_, i) => i + "@example.org");
  return [
    "\ufeffBEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", "METHOD:PUBLISH",
    "X-WR-CALNAME:我的日历", ...names.map(id => event(id)), zone,
    ...names.reverse().map(id => event(id.replace("@", "\r\n\t@"), true)), "END:VCALENDAR", "",
  ].join("\r\n");
};

test("small calendars pass through byte-for-byte even with many detached exceptions", () => {
  for (const count of [0, 1, 80]) {
    const text = fixture(count);
    assert.deepEqual(batches(text), [text]);
  }
});

test("Google calendar batches contain complete UID series and preserve timezone and header", () => {
  const chunks = batches(fixture(163));
  assert.equal(chunks.length, 3);
  const ids = new Set();
  for (const [i, part] of chunks.entries()) {
    assert.ok(part.startsWith("\ufeffBEGIN:VCALENDAR\r\nVERSION:2.0"));
    assert.ok(part.includes(zone));
    assert.ok(part.includes("X-WR-CALNAME:我的日历"));
    assert.ok(part.includes("SUMMARY:测试\r\n 日程"));
    assert.ok(part.endsWith("END:VCALENDAR\r\n"));
    const resources = splitCalendar(part);
    assert.equal(resources.length, i < 2 ? 80 : 3);
    for (const {uid, ics} of resources) {
      assert.ok(!ids.has(uid));
      ids.add(uid);
      assert.equal(ics.match(/BEGIN:VEVENT/g).length, 2);
      assert.equal(ics.match(/BEGIN:VALARM/g).length, 2);
      assert.match(ics, /RECURRENCE-ID/);
    }
  }
  assert.equal(ids.size, 163);
});

test("LF-only input and case-insensitive component names remain intact", () => {
  const text = fixture(81).trim().replaceAll("\r\n", "\n").replaceAll("BEGIN:VEVENT", "begin:vevent");
  const chunks = batches(text);
  assert.equal(chunks.length, 2);
  assert.ok(chunks.every(c => !c.includes("\r") && c.endsWith("END:VCALENDAR")));
});

test("unsupported syntax, missing UID or malformed nesting falls back to the intact original", () => {
  const text = fixture(82);
  for (const bad of [
    text.replace("UID:0@", "X-NAME:0@"),
    text.replace("UID:0@", "UID:duplicate\r\nUID:0@"),
    text.replace("UID:0@", "UID:0\\,@"),
    text.replace("END:VALARM", "END:VTODO"),
    text.replace("END:VEVENT", "END:VEVENT\r\nBEGIN:VTODO\r\nEND:VTODO"),
    text.replace("END:VCALENDAR", ""),
    text.replace("VERSION:2.0\r\n", "VERSION:2.0\n"),
  ]) assert.deepEqual(batches(bad), [bad]);
});
