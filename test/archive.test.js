import test from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateRawSync } from "node:zlib";
import { readFiles } from "../public/archive.js";
import { splitCalendar } from "../src/ical.js";

const MiB = 1024 * 1024;
const calendar = uid => [
  "BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:PUBLISH", "BEGIN:VEVENT",
  "UID:" + uid, "DTSTART:20260309T090000Z", "SUMMARY:聚会", "END:VEVENT", "END:VCALENDAR", "",
].join("\r\n");
const file = (bytes, name = "calendar.zip") => new File([bytes], name);

// Produce real, independent local headers and central directory entries so
// descriptor-based exports don't accidentally pass using local sizes.
function zip(entries, comment = "") {
  const body = [], directory = [];
  let offset = 0;
  for (const { path, content = "", method = 8, descriptor = false, encrypted = false } of entries) {
    const name = Buffer.from(path);
    const raw = Buffer.from(content);
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const flags = 0x800 | (descriptor ? 8 : 0) | (encrypted ? 1 : 0);
    const checks = Buffer.alloc(12);
    checks.writeUInt32LE(crc32(raw));
    checks.writeUInt32LE(data.length, 4);
    checks.writeUInt32LE(raw.length, 8);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    if (!descriptor) checks.copy(local, 14);
    local.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50);
    header.writeUInt16LE(20, 4);
    local.copy(header, 6, 4, 14);
    checks.copy(header, 16);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    directory.push(header, name);
    body.push(local, name, data);
    offset += local.length + name.length + data.length;
    if (descriptor) {
      body.push(Buffer.from([0x50, 0x4b, 0x07, 0x08]), checks);
      offset += 16;
    }
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Buffer.concat([...body, central, end, Buffer.from(comment)]);
}

function corruptEntry(field, value) {
  const data = zip([{ path: "work.ics", content: calendar("abc") }]);
  const directory = data.readUInt32LE(data.length - 6);
  data.writeUInt32LE(value, directory + field);
  return file(data);
}

test("Google ZIP supports multiple UTF-8 calendars, stored entries and streamed data descriptors", async () => {
  const bytes = zip([
    { path: "Takeout/日历/个人.ICS", content: calendar("personal"), descriptor: true },
    { path: "work.ics", content: calendar("work"), method: 0 },
    { path: "README.txt", content: "not a calendar" },
    { path: "__MACOSX/extra.ics", content: "resource fork" },
    { path: "日历/._个人.ICS", content: "resource fork" },
  ], "Google Calendar");
  const entries = await readFiles(file(bytes, "calendar.ZIP"));
  assert.deepEqual(entries, [
    {name: "个人.ICS", ics: calendar("personal")},
    {name: "work.ics", ics: calendar("work")},
  ]);
  assert.deepEqual(entries.map(item => splitCalendar(item.ics)[0].uid), ["personal", "work"]);
});

test("ZIP CRC, local header, archive truncation and invalid offsets fail closed", async () => {
  const bytes = zip([{ path: "a.ics", method: 0, content: calendar("a") }]);
  await assert.rejects(readFiles(file(bytes.subarray(0, -1))), /损坏/);
  bytes[35] ^= 1;
  await assert.rejects(readFiles(file(bytes)), /校验/);
  bytes[0] ^= 1;
  await assert.rejects(readFiles(file(bytes)), /损坏/);
  await assert.rejects(readFiles(corruptEntry(16, 0)), /校验/);
  await assert.rejects(readFiles(corruptEntry(20, 0xffffffff)), /损坏/);
  await assert.rejects(readFiles(corruptEntry(42, 0xffffffff)), /损坏/);
});

test("reject oversized files, excessive counts, and lying uncompressed sizes", async () => {
  await assert.rejects(readFiles({ name: "x.zip", size: 20 * MiB + 1 }), /20 MiB/);
  await assert.rejects(readFiles({ name: "x.ics", size: 8 * MiB + 1 }), /8 MiB/);
  await assert.rejects(readFiles(corruptEntry(24, 8 * MiB + 1)), /8 MiB/);
  await assert.rejects(readFiles(corruptEntry(24, 1)), /解压失败/);
  await assert.rejects(readFiles(corruptEntry(24, 1024)), /损坏/);
  const extra = Array.from({ length: 129 }, (_, i) => ({ path: i + ".ics", method: 0 }));
  await assert.rejects(readFiles(file(zip(extra))), /128/);
});

test("enforce aggregate uncompressed size before parsing another calendar", async () => {
  const content = Buffer.alloc(8 * MiB, 0x20);
  const entries = Array.from({length: 4}, (_, i) => ({ path: i + ".ics", content }));
  entries.push({path: "overflow.ics", content: "x"});
  await assert.rejects(readFiles(file(zip(entries))), /32 MiB/);
});

test("ignore unrelated files and reject encryption, unsupported methods and invalid encoding", async () => {
  await assert.rejects(readFiles(file(zip([{path: "notes.txt"}]))), /没有找到/);
  await assert.rejects(readFiles(file("ignored", "README.md")), /请选择/);
  await assert.rejects(readFiles(file(zip([{path: "a.ics", encrypted: true}]))), /未加密/);
  await assert.rejects(readFiles(file(zip([{path: "a.ics", method: 99}]))), /标准 ZIP/);
  await assert.rejects(readFiles(file(Uint8Array.of(0xff), "bad.ics")), /UTF-8/);
  const [notCalendar] = await readFiles(file("<html>bad</html>", "bad.ics"));
  assert.throws(() => splitCalendar(notCalendar.ics));
  assert.deepEqual(await readFiles(file("\ufeff" + calendar("a"), "a.ics")),
    [{name: "a.ics", ics: calendar("a")}]);
});
