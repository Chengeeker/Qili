package com.qili.caldav

import java.time.*
import java.time.format.DateTimeFormatter
import java.time.format.ResolverStyle
import java.util.Locale

/** One DAV resource is one UID, including modified/cancelled occurrences. */
internal object Ical {
    private val dayFormat = DateTimeFormatter.BASIC_ISO_DATE
    private val clock = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss", Locale.ROOT)
        .withResolverStyle(ResolverStyle.STRICT)
    private val utc = ZoneId.of("UTC")
    private val floating = ZoneId.of("Asia/Shanghai")
    private const val DAY = 86_400_000L

    private fun decode(text: String) = buildString {
        var escaped = false
        for (c in text) {
            if (escaped) {
                append(if (c == 'n' || c == 'N') '\n' else c)
                escaped = false
            } else if (c == '\\') escaped = true else append(c)
        }
        if (escaped) append('\\')
    }
    private fun escape(text: String) = text.replace("\\", "\\\\").replace(",", "\\,")
        .replace(";", "\\;").replace("\r\n", "\n").replace('\r', '\n').replace("\n", "\\n")

    // Android sometimes stores P3600S. RFC 5545 day/week durations advance calendar
    // dates before adding clock time, so P1D can span 23 or 25 hours across DST.
    private fun endByDuration(start: Long, zone: ZoneId, raw: String): Long {
        val nominal = Regex("""\+?P(\d+)([WD])(T.+)?""").matchEntire(raw)
        val begin = Instant.ofEpochMilli(start).atZone(zone)
        val finish = if (nominal != null) {
            val (amount, unit, tail) = nominal.destructured
            val date = if (unit == "W") begin.plusWeeks(amount.toLong()) else begin.plusDays(amount.toLong())
            if (tail.isEmpty()) date else date.plus(Duration.parse("P" + tail))
        } else {
            val iso = if (Regex("P[0-9]+S").matches(raw)) "PT" + raw.drop(1) else raw
            begin.plus(Duration.parse(iso))
        }
        return finish.toInstant().toEpochMilli().also { require(it > start) }
    }

    // The provider only represents minute offsets before the start. Keep unsupported
    // alarms, including EMAIL and absolute triggers, in the original DAV resource.
    private fun reminder(alarm: List<Field>): Int? {
        val action = alarm.firstOrNull { it.name == "ACTION" }?.value
        if (action != null && !action.equals("DISPLAY", true)) return null
        val trigger = alarm.firstOrNull { it.name == "TRIGGER" } ?: return null
        if (trigger.params.contains("RELATED=END", true)) return null
        val raw = trigger.value
        val duration = runCatching {
            if (raw.startsWith("-P") && raw.endsWith("W"))
                Duration.ofDays(Math.multiplyExact(raw.drop(2).dropLast(1).toLong(), -7L))
            else Duration.parse(raw)
        }.getOrNull() ?: return null
        if (duration.seconds % 60 != 0L || duration.nano != 0) return null
        return (-duration.toMinutes()).takeIf { it in 0..Int.MAX_VALUE.toLong() }?.toInt()
    }

    private data class Field(val raw: String) {
        private val colon = run {
            var quoted = false
            raw.indexOfFirst { if (it == '"') quoted = !quoted; it == ':' && !quoted }
        }
        val params = if (colon < 0) "" else raw.take(colon)
        val name = params.substringBefore(';').uppercase(Locale.ROOT)
        val value = if (colon < 0) "" else raw.substring(colon + 1)
        fun zone(fallback: ZoneId): ZoneId {
            if (value.endsWith('Z') || value.length == 8) return utc
            val id = params.split(';').firstOrNull { it.startsWith("TZID=", true) }
                ?.substringAfter('=')?.trim('"') ?: return fallback
            return ZoneId.of(id.removePrefix("/"))
        }
        fun time(fallback: ZoneId = floating): Long = if (value.length == 8) {
            LocalDate.parse(value, dayFormat).atStartOfDay(utc).toInstant().toEpochMilli()
        } else LocalDateTime.parse(value.removeSuffix("Z"), clock).atZone(zone(fallback)).toInstant().toEpochMilli()
    }

    private data class Block(val props: List<Field>, val alarms: List<List<Field>>) {
        fun field(key: String) = props.firstOrNull { it.name == key }
        fun text(key: String) = decode(field(key)?.value.orEmpty())
        fun occurrence() = field("RECURRENCE-ID")?.time()

        fun event(): Entry {
            val origin = occurrence()
            val startField = field("DTSTART") ?: field("RECURRENCE-ID") ?: error("Missing start")
            val start = startField.time()
            val allDay = startField.value.length == 8
            val zone = startField.zone(floating)
            val end = field("DTEND")?.let {
                require((it.value.length == 8) == allDay && field("DURATION") == null)
                it.time(zone)
            } ?: field("DURATION")?.let { endByDuration(start, zone, it.value) }
                ?: if (allDay) start + DAY else start
            require(end >= start && (!allDay || (end > start && end % DAY == 0L)))
            fun dates(key: String) = props.filter { it.name == key }.flatMap { prop ->
                prop.value.split(',').map { token ->
                    val ms = Field(prop.params + ":" + token).time(zone)
                    stamp(ms, allDay, utc)
                }
            }.joinToString(",")
            val minutes = alarms.mapNotNull(::reminder).distinct().sorted()
            return Entry(text("UID"), text("SUMMARY"), start, end, allDay, zone.id,
                text("LOCATION"), text("DESCRIPTION"), field("RRULE")?.value.orEmpty(),
                dates("EXDATE"), dates("RDATE"), minutes, originalStart = origin,
                cancelled = text("STATUS").equals("CANCELLED", true))
        }
    }

    private class CalendarData(val extra: List<String>, val events: List<Block>)

    private fun parse(ics: String): CalendarData {
        val extra = mutableListOf<String>()
        val events = mutableListOf<Block>()
        var fields: MutableList<Field>? = null
        var alarms = mutableListOf<List<Field>>()
        var alarm: MutableList<Field>? = null
        val unfolded = ics.removePrefix("\uFEFF").replace(Regex("\\r?\\n[ \\t]"), "").trim()
        val lines = unfolded.lineSequence().filter { it.isNotBlank() }.toList()
        require(lines.first().equals("BEGIN:VCALENDAR", true) && lines.last().equals("END:VCALENDAR", true))
        for (line in lines.subList(1, lines.lastIndex)) {
            when (line.uppercase(Locale.ROOT)) {
                "BEGIN:VCALENDAR", "END:VCALENDAR" -> error("Unexpected nested calendar")
                "BEGIN:VEVENT" -> {
                    require(fields == null)
                    fields = mutableListOf()
                    alarms = mutableListOf()
                }
                "END:VEVENT" -> {
                    require(alarm == null)
                    val props = requireNotNull(fields)
                    require(props.count { it.name == "UID" } == 1)
                    events += Block(props, alarms)
                    fields = null
                }
                "BEGIN:VALARM" -> {
                    require(fields != null && alarm == null)
                    alarm = mutableListOf()
                }
                "END:VALARM" -> { alarms += requireNotNull(alarm); alarm = null }
                else -> {
                    val target = alarm ?: fields
                    if (target == null) extra += line else target += Field(line)
                }
            }
        }
        require(events.isNotEmpty() && fields == null && alarm == null)
        require(events.map { it.occurrence() }.distinct().size == events.size)
        return CalendarData(extra, events)
    }

    fun read(ics: String): Entry {
        val rows = parse(ics).events.map { it.event() }
        val master = rows.single { it.originalStart == null }
        require(master.uid.isNotBlank() && rows.all { it.uid == master.uid })
        return master.copy(overrides = rows.filter { it.originalStart != null }.sortedBy { it.originalStart })
    }

    private fun stamp(ms: Long, day: Boolean, zone: ZoneId): String {
        val time = Instant.ofEpochMilli(ms).atZone(zone)
        if (day) return dayFormat.format(time.toLocalDate())
        return clock.format(time) + if (zone == utc) "Z" else ""
    }

    private fun fold(line: String): String = buildString {
        var bytes = 0
        var i = 0
        while (i < line.length) {
            val cp = line.codePointAt(i)
            val len = when { cp <= 127 -> 1; cp <= 2047 -> 2; cp <= 65535 -> 3; else -> 4 }
            if (bytes + len > 75) { append("\r\n "); bytes = 1 }
            appendCodePoint(cp)
            bytes += len
            i += Character.charCount(cp)
        }
    }

    private val changed = setOf("UID", "DTSTAMP", "LAST-MODIFIED", "DTSTART", "DTEND", "DURATION",
        "SUMMARY", "LOCATION", "DESCRIPTION", "RRULE", "EXDATE", "RDATE", "RECURRENCE-ID")

    private fun providerDates(key: String, values: String, allDay: Boolean): List<String> {
        if (values.isBlank()) return emptyList()
        // CalendarContract uses [zoneId;]date,date and permits multiple groups separated
        // by newlines. Resolve each date independently; a trailing Z always means UTC.
        return values.lines().filter { it.isNotBlank() }.mapNotNull { group ->
            val prefix = group.substringBefore(';', "")
            val zone = if (prefix.isEmpty()) utc else ZoneId.of(prefix)
            val tokens = group.substringAfter(';').split(',').filter { it.isNotBlank() }
            if (tokens.isEmpty()) return@mapNotNull null
            val dates = tokens.joinToString(",") { value ->
                val ms = Field("DATE:" + value).time(zone)
                if (allDay) value.take(8) else stamp(ms, false, utc)
            }
            key + (if (allDay) ";VALUE=DATE:" else ":") + dates
        }
    }

    /** Retain unrelated calendar metadata, participants and custom fields when editing a resource. */
    fun write(event: Entry, previous: String? = null): String {
        require(event.uid.isNotBlank() && event.uid.length <= 1024 && event.uid.none { it.isISOControl() })
        require(event.originalStart == null && event.overrides.all { it.originalStart != null })
        require(event.overrides.distinctBy { it.originalStart }.size == event.overrides.size)
        val old = previous?.let(::parse)
        require(old == null || old.events.all { it.text("UID") == event.uid })
        val originals = old?.events?.associateBy { it.occurrence() }
        val lines = mutableListOf("BEGIN:VCALENDAR")
        lines += old?.extra?.filterNot { it.startsWith("METHOD:", true) }
            ?: listOf("VERSION:2.0", "PRODID:-//Qili//Android//ZH")
        val now = stamp(System.currentTimeMillis(), false, utc)
        for (row in listOf(event) + event.overrides) {
            require(row.end >= row.start && (!row.allDay ||
                (row.end > row.start && row.start % DAY == 0L && row.end % DAY == 0L)))
            val before = originals?.get(row.originalStart)
            val original = before?.event()
            lines += "BEGIN:VEVENT"
            lines += before?.field("UID")?.raw ?: "UID:" + escape(event.uid)
            lines += "DTSTAMP:$now"
            lines += "LAST-MODIFIED:$now"
            before?.props?.filter { it.name !in changed && it.name != "STATUS" }?.forEach { lines += it.raw }
            fun date(key: String, ms: Long, base: Entry) {
                val zone = if (base.allDay) utc else ZoneId.of(base.zone).let {
                    if (it.rules.isFixedOffset || it == utc) utc else it
                }
                val param = when { base.allDay -> ";VALUE=DATE"; zone == utc -> ""; else -> ";TZID=" + zone.id }
                lines += key + param + ":" + stamp(ms, base.allDay, zone)
            }
            row.originalStart?.let {
                val recurrence = before?.field("RECURRENCE-ID")
                if (recurrence != null && (recurrence.value.length == 8) == event.allDay) lines += recurrence.raw
                else date("RECURRENCE-ID", it, event)
            }
            if (before != null && original != null && original.start == row.start && original.end == row.end &&
                original.allDay == row.allDay && original.zone == row.zone && original.cancelled == row.cancelled) {
                // Keep independent arrival zones, floating time and nominal week/day durations.
                before.props.filter { it.name in setOf("DTSTART", "DTEND", "DURATION") }.forEach { lines += it.raw }
            } else {
                date("DTSTART", row.start, row)
                if (row.end > row.start) date("DTEND", row.end, row)
            }
            fun text(key: String, value: String) {
                val field = before?.field(key)
                if (field != null && decode(field.value) == value) lines += field.raw
                else if (value.isNotEmpty()) lines += (field?.params ?: key) + ":" + escape(value)
            }
            text("SUMMARY", row.title)
            text("LOCATION", row.location)
            text("DESCRIPTION", row.notes)
            if (row.cancelled) lines += "STATUS:CANCELLED"
            else before?.field("STATUS")?.takeUnless { it.value.equals("CANCELLED", true) }?.let { lines += it.raw }
            if (row.rule.isNotBlank()) lines += "RRULE:" + row.rule
            fun dates(key: String, values: String, previousValues: String?) {
                if (values == previousValues && original != null && original.allDay == row.allDay && original.zone == row.zone) {
                    before?.props?.filter { it.name == key }?.forEach { lines += it.raw }
                } else lines += providerDates(key, values, row.allDay)
            }
            dates("EXDATE", row.exdates, original?.exdates)
            dates("RDATE", row.rdates, original?.rdates)
            val requested = row.alarms.filter { it >= 0 }.toSet()
            val preserved = mutableSetOf<Int>()
            before?.alarms?.forEach { alarm ->
                val offset = reminder(alarm)
                if (offset == null || offset in requested) {
                    if (offset != null) preserved.add(offset)
                    lines += "BEGIN:VALARM"
                    lines += alarm.map { it.raw }
                    lines += "END:VALARM"
                }
            }
            for (minutes in requested - preserved) {
                lines += listOf("BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT${minutes}M",
                    "DESCRIPTION:" + escape(row.title.ifEmpty { "日程提醒" }), "END:VALARM")
            }
            lines += "END:VEVENT"
        }
        lines += "END:VCALENDAR"
        require(lines.none { line -> line.any { it.code < 32 && it != '\t' } })
        return lines.joinToString("\r\n", postfix = "\r\n", transform = ::fold)
    }
}
