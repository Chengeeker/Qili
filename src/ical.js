import ICAL from "ical.js";

const DAY = 86_400_000;
const SHANGHAI = 8 * 3_600_000;
const header = [
  ["version", {}, "text", "2.0"],
  ["prodid", {}, "text", "-//Qili//Personal Calendar//ZH"],
];

function check(ok, message = "无效的 iCalendar 日历，请检查文件格式和日期") {
  if (!ok) throw new Error(message);
}

function validDate(value, dateOnly) {
  if (typeof value !== "string") return false;
  if (dateOnly ? !/^\d{4}-\d\d-\d\d$/.test(value) :
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ?$/.test(value)) return false;
  const normalized = dateOnly ? value + "T00:00:00" : value.slice(0, 19);
  const ms = Date.parse(normalized + "Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === normalized;
}

// Validate the original dates before ICAL.Time can normalize e.g. February 31.
function validateEvent(component) {
  const fields = new Map();
  for (const prop of component[1]) {
    const [key, , type, value] = prop;
    if (["uid", "dtstart", "dtend", "recurrence-id", "duration", "rrule"].includes(key)) {
      check(!fields.has(key), "日程包含重复的必填字段或重复规则");
    }
    fields.set(key, prop);
    if (["dtstart", "dtend", "recurrence-id", "exdate", "rdate"].includes(key)) {
      if (type === "period" && key === "rdate") continue;
      check(type === "date" || type === "date-time");
      for (let i = 3; i < prop.length; i++) check(validDate(prop[i], type === "date"));
    }
    if (key === "rrule") {
      check(value.freq && (!("count" in value) || value.count > 0) && !(value.until && value.count));
    }
  }
  const uid = fields.get("uid")?.[3];
  check(typeof uid === "string" && uid.trim() && uid.length <= 1024 && !/[\x00-\x1f]/.test(uid),
    "日程缺少有效的 UID");
  const start = fields.get("dtstart");
  const end = fields.get("dtend");
  const recurrence = fields.get("recurrence-id")?.[3];
  check(start || fields.get("status")?.[3]?.toUpperCase() === "CANCELLED", "日程缺少开始时间");
  if (end) {
    check(start && start[2] === end[2] && !fields.has("duration"));
    if (start[1].tzid === end[1].tzid && start[3].endsWith("Z") === end[3].endsWith("Z")) {
      check(start[3] < end[3], "日程结束时间必须晚于开始时间");
    }
  }
  if (fields.has("duration")) {
    const seconds = ICAL.Duration.fromString(fields.get("duration")[3]).toSeconds();
    check(Number.isFinite(seconds) && seconds > 0 && seconds < 1e12);
  }
  return { uid, recurrence };
}

function parseCalendar(text) {
  check(typeof text === "string" && !/[\x00-\x08\x0b\x0c\x0e-\x1f]|\r(?!\n)/.test(text));
  const source = text.trim();
  check(/^BEGIN:VCALENDAR\r?\n/i.test(source) && /\nEND:VCALENDAR$/i.test(source));
  // ical.js treats END as a pop without checking its component name.
  const stack = [];
  for (const [, kind, name] of source.matchAll(/^(BEGIN|END):([\w-]+)\r?$/gim)) {
    if (kind.toUpperCase() === "BEGIN") {
      check(stack.length < 8);
      stack.push(name.toUpperCase());
    } else check(stack.pop() === name.toUpperCase());
  }
  check(!stack.length && !/^RRULE:(?:[^\r\n]*;)?(?:INTERVAL|COUNT)=[+-]?0(?:;|$)/im.test(source));
  let cal;
  try {
    cal = ICAL.parse(source);
  } catch {
    throw new Error("无法解析 iCalendar 文件");
  }
  check(cal[0] === "vcalendar" && cal[1].some(p => p[0] === "version" && p[3] === "2.0"));
  return cal;
}

function group(text, importing) {
  const cal = parseCalendar(text);
  for (const prop of cal[1]) {
    if (prop[0] === "method") {
      check(importing && prop[3]?.toUpperCase() === "PUBLISH", "仅支持普通日历或整份发布的日历");
    }
  }
  const groups = new Map();
  const zones = new Map();
  for (const component of cal[2]) {
    if (component[0] === "vtimezone") {
      const id = component[1].find(p => p[0] === "tzid")?.[3];
      check(id && !zones.has(id), "日历时区缺失或重复");
      for (const transition of component[2]) {
        check(["standard", "daylight"].includes(transition[0]));
        for (const prop of transition[1]) {
          if (prop[0] === "rrule") check(prop[3].freq === "YEARLY", "不支持该时区的转换规则");
        }
      }
      zones.set(id, component);
      continue;
    }
    check(component[0] === "vevent", "当前仅支持 VEVENT 日程");
    const { uid, recurrence } = validateEvent(component);
    if (!groups.has(uid)) groups.set(uid, new Map());
    const series = groups.get(uid);
    check(!series.has(recurrence), "存在相同 UID 且重复实例相同的日程");
    series.set(recurrence, component);
  }
  return { groups, zones };
}

export function splitCalendar(text, includeSummary = false) {
  const { groups, zones } = group(text, true);
  const results = [];
  const millis = clock();
  const timezoneContext = new ICAL.Component(["vcalendar", header, [...zones.values()]]);
  let size = 0;
  for (const [uid, series] of groups) {
    const used = new Set();
    for (const [, props] of series.values()) {
      for (const [, params] of props) {
        if (zones.has(params.tzid)) used.add(zones.get(params.tzid));
      }
    }
    const ics = ICAL.stringify(["vcalendar", header, [...used, ...series.values()]]);
    size += ics.length;
    check(size <= 24 * 1024 * 1024, "拆分后的日历过大，请分批导入");
    const entry = { uid, ics };
    if (includeSummary) {
      // Share timezone definitions and formatters only within this import.
      const master = series.get(undefined);
      entry.summary = series.size === 1 && master
        ? summarize(new ICAL.Component(master, timezoneContext), millis)
        : null;
    }
    results.push(entry);
  }
  return results;
}

export function singleEvent(text) {
  const { groups } = group(text, false);
  check(groups.size === 1, "每个 CalDAV 资源只能包含一个 UID");
  // Return the original bytes so GET and a successful PUT share the same ETag.
  return { uid: groups.keys().next().value, ics: text };
}

export function mergeCalendar(icsArray) {
  const zones = new Map();
  const events = [];
  for (const ics of icsArray) {
    for (const item of parseCalendar(ics)[2]) {
      if (item[0] === "vtimezone") {
        const id = item[1].find(p => p[0] === "tzid")[3];
        zones.set(id, item);
      } else events.push(item);
    }
  }
  return ICAL.stringify(["vcalendar", header, [...zones.values(), ...events]]);
}

function field(value, max) {
  check(typeof value === "string" && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value),
    "日程文字过长或包含无效字符");
  return value.replace(/\r\n?/g, "\n");
}

function inputTime(text, allDay) {
  check(typeof text === "string");
  if (!allDay) {
    check(/T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(text), "请输入 UTC 日期时间");
    text = text.replace(/\.\d+Z$/, "Z");
  }
  check(validDate(text, allDay), "无效的日程日期");
  return ICAL.Time.fromString(text);
}

export function makeEvent(data, previousIcs = null) {
  const title = field(data?.title, 512).trim();
  check(title, "请输入日程标题");
  const allDay = data.allDay === true;
  const start = inputTime(data.start, allDay);
  const end = inputTime(data.end, allDay);
  check(start.compare(end) < 0, "日程结束时间必须晚于开始时间");
  const cal = new ICAL.Component(previousIcs ? parseCalendar(previousIcs) : ["vcalendar", header, []]);
  const events = cal.getAllSubcomponents("vevent");
  const event = new ICAL.Event(events[0]);
  check(events.length < 2 && !event.isRecurring() && !event.isRecurrenceException(),
    "请使用 CalDAV 客户端编辑重复日程");
  const now = ICAL.Time.fromJSDate(new Date(), true);
  if (!previousIcs) {
    cal.addSubcomponent(event.component);
    event.uid = crypto.randomUUID() + "@qili";
    event.component.addPropertyWithValue("created", now);
  }
  // Force TEXT escaping even if an imported property incorrectly declared
  // VALUE=URI. Newlines from the form must never turn into new ICS properties.
  for (const name of ["summary", "location", "description"]) {
    event.component.getFirstProperty(name)?.resetType("text");
  }
  event.summary = title;
  event.location = field(data.location ?? "", 2048);
  event.description = field(data.description ?? "", 65_536);
  event.startDate = start;
  event.endDate = end;
  event.component.updatePropertyWithValue("dtstamp", now);
  event.component.updatePropertyWithValue("last-modified", now);
  const seq = event.component.getFirstPropertyValue("sequence") || 0;
  event.component.updatePropertyWithValue("sequence", previousIcs ? seq + 1 : 0);
  return { uid: event.uid, ics: ICAL.stringify(cal.toJSON()) };
}

// Resolve embedded VTIMEZONE in its own calendar. Never register a timezone
// globally in a shared Worker isolate. Some phones send only an IANA name.
function clock() {
  const formatters = new Map();
  return function millis(time, prop) {
    const local = time.toUnixTime() * 1000;
    if (!time.isDate && time.zone !== ICAL.Timezone.localTimezone) return local;
    const zone = (!time.isDate && prop?.getParameter("tzid")) || "Asia/Shanghai";
    if (zone === "Asia/Shanghai" && time.year >= 1992) return local - SHANGHAI;
    if (!formatters.has(zone)) {
      formatters.set(zone, new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "longOffset" }));
    }
    let instant = local;
    for (let pass = 0; pass < 2; pass++) {
      const parts = formatters.get(zone).formatToParts(instant);
      const offset = parts.find(p => p.type === "timeZoneName").value;
      const match = offset.match(/^GMT([+-])(\d\d):(\d\d)/);
      if (!match) return local;
      instant = local - (match[1] === "+" ? 1 : -1) * (+match[2] * 60 + +match[3]) * 60_000;
    }
    return instant;
  };
}

function span(event, millis) {
  const prop = event.component.getFirstProperty("dtstart");
  const from = millis(event.startDate, prop);
  const to = millis(event.endDate, event.component.getFirstProperty("dtend") || prop);
  return { event, from, duration: to - from, allDay: event.startDate.isDate, prop };
}

function display(item, at, recurring) {
  const { event, duration, allDay } = item;
  const iso = ms => allDay
    // Use local midday for formatting to keep the date during historical DST.
    ? new Date(ms + DAY / 2).toISOString().slice(0, 10)
    : new Date(ms).toISOString();
  return {
    title: event.summary || "无标题日程",
    location: event.location || "",
    description: event.description || "",
    start: iso(at),
    end: iso(at + duration),
    allDay,
    recurring,
  };
}

function* ruleDates(item, start, end, millis) {
  const rule = item.event.component.getFirstPropertyValue("rrule");
  if (!rule || item.from >= end) return;
  const keys = Object.keys(rule.parts);
  const days = rule.freq === "DAILY" ? 1 : rule.freq === "WEEKLY" ? 7 : 0;
  const time = item.event.startDate.clone();
  const until = rule.until ? millis(rule.until, item.prop) : Infinity;
  if (until + item.duration < start) return;
  // Without an embedded VTIMEZONE the iterator compares wall time to UTC.
  // Widen its stop condition by a day and test the actual instant below.
  if (time.zone === ICAL.Timezone.localTimezone && rule.until?.zone === ICAL.Timezone.utcTimezone) {
    rule.until.adjust(1, 0, 0, 0);
  }
  if (rule.freq === "YEARLY" && Number.isFinite(end) && end < until) {
    rule.until = ICAL.Time.fromJSDate(new Date(end + DAY), true);
  }
  // Jump whole periods without changing BYDAY phase. COUNT is adjusted only
  // when each period is known to produce exactly one occurrence.
  if (days && Number.isFinite(start) && (!keys.length ||
      (!rule.count && keys.length === 1 && keys[0] === "BYDAY"))) {
    const period = days * rule.interval;
    const skip = Math.floor((start - item.duration - item.from) / (DAY * period)) - 1;
    if (skip > 0) {
      if (rule.count && rule.count <= skip) return;
      if (rule.count) rule.count -= skip;
      const date = new Date(Date.UTC(time.year, time.month - 1, time.day + skip * period));
      time.day = 1;
      time.year = date.getUTCFullYear();
      time.month = date.getUTCMonth() + 1;
      time.day = date.getUTCDate();
    }
  }
  // Do not let high-frequency or impossible contracting filters monopolize
  // an isolate. DAV still serves the original data even when preview is limited.
  const limited = "重复规则过于密集或复杂，请使用 CalDAV 客户端查看";
  check(!["SECONDLY", "MINUTELY", "HOURLY"].includes(rule.freq) || !keys.length, limited);
  check(!days || keys.every(key => ["BYDAY", "BYHOUR", "BYMINUTE", "BYSECOND"].includes(key)), limited);
  if (days && rule.parts.BYDAY) {
    check(rule.parts.BYDAY.every(day => /^[A-Z]{2}$/.test(day)), limited);
    if (days === 1 && rule.interval % 7 === 0) {
      check(rule.parts.BYDAY.includes(ICAL.Recur.numericDayToIcalDay(time.dayOfWeek())), limited);
    }
  }
  if (rule.freq === "MONTHLY") {
    check(!rule.parts.BYMONTH && !(rule.interval > 1 && rule.parts.BYDAY?.some(day => /5/.test(day))), limited);
  }
  const iterator = rule.iterator(time);
  for (let i = 0; i < 4096; i++) {
    const date = iterator.next();
    if (!date) return;
    const at = millis(date, item.prop);
    if (at >= end || at > until) return;
    yield at;
  }
  throw new Error(limited);
}

function* matching(ics, start, end) {
  const cal = new ICAL.Component(parseCalendar(ics));
  const parts = cal.getAllSubcomponents("vevent");
  const millis = clock();
  const excluded = new Set();
  const ranges = [];
  const hits = (item, at) => at < end && (item.duration ? at + item.duration > start : at >= start);
  let master;
  for (const part of parts) {
    const event = new ICAL.Event(part, { exceptions: [] });
    const cancelled = part.getFirstPropertyValue("status")?.toUpperCase() === "CANCELLED";
    const id = part.getFirstProperty("recurrence-id");
    if (!id) {
      if (!cancelled) master = span(event, millis);
      continue;
    }
    // Check detached instances separately: a move may cross either edge of
    // the requested range even if the original start is far outside it.
    const original = millis(event.recurrenceId, id);
    excluded.add(original);
    const item = cancelled ? null : span(event, millis);
    if (event.modifiesFuture()) ranges.push({ original, item });
    if (item && hits(item, item.from)) yield display(item, item.from, true);
  }
  if (!master) return;
  const recurring = parts.length > 1 || master.event.isRecurring();
  const component = master.event.component;
  for (const prop of component.getAllProperties("exdate")) {
    for (const date of prop.getValues()) {
      if (date.isDate && !master.allDay) {
        // Some exporters omit the time from the exception date.
        const time = master.event.startDate.clone();
        time.day = 1;
        time.year = date.year;
        time.month = date.month;
        time.day = date.day;
        excluded.add(millis(time, master.prop));
      } else excluded.add(millis(date, prop));
    }
  }
  ranges.sort((a, b) => b.original - a.original);
  let lower = start, upper = end;
  for (const { item, original } of ranges) {
    if (!item) continue;
    lower = Math.min(lower, start - item.duration - (item.from - original));
    upper = Math.max(upper, end - (item.from - original));
  }
  function instance(at, item) {
    if (excluded.has(at)) return;
    excluded.add(at);
    const range = ranges.find(r => at > r.original);
    if (range) {
      if (!range.item) return;
      item = range.item;
      at += item.from - range.original;
    }
    if (hits(item, at)) return display(item, at, recurring);
  }
  for (const prop of component.getAllProperties("rdate")) {
    for (const value of prop.getValues()) {
      const item = value.start ? { ...master, duration: value.getDuration().toSeconds() * 1000 } : master;
      const found = instance(millis(value.start || value, prop), item);
      if (found) yield found;
    }
  }
  const first = instance(master.from, master);
  if (first) yield first;
  for (const at of ruleDates(master, lower, upper, millis)) {
    const found = instance(at, master);
    if (found) yield found;
  }
}

export function occurrences(ics, start, end) {
  return [...matching(ics, start, end)].sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
}

function summarize(part, millis) {
  try {
    if (part.hasProperty("recurrence-id") || part.hasProperty("exdate") ||
        part.getFirstPropertyValue("status")?.toUpperCase() === "CANCELLED") return null;
    const event = new ICAL.Event(part, { exceptions: [] });
    if (event.isRecurring()) return null;
    const item = span(event, millis);
    return item.duration >= 0 ? display(item, item.from, false) : null;
  } catch {
    return null;
  }
}

export function summary(ics) {
  try {
    const parts = new ICAL.Component(parseCalendar(ics)).getAllSubcomponents("vevent");
    return parts.length === 1 ? summarize(parts[0], clock()) : null;
  } catch {
    return null;
  }
}

export function overlaps(ics, start, end) {
  try {
    return !matching(ics, start, end).next().done;
  } catch {
    // A client can apply a complex recurrence or an unknown timezone locally.
    return true;
  }
}
