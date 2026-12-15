package com.qili.caldav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class IcalTest {
    private fun instant(value: String) = Instant.parse(value).toEpochMilli()
    private fun simple(vararg properties: String) = (
        listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:local") +
            properties + listOf("END:VEVENT", "END:VCALENDAR", "")
        ).joinToString("\r\n")

    // Synthetic Google Calendar export with an IANA timezone, DST, a moved
    // instance and a cancellation lacking DTSTART. No personal calendar data.
    private val google = """
        BEGIN:VCALENDAR
        PRODID:-//Google Inc//Google Calendar 70.9054//EN
        VERSION:2.0
        CALSCALE:GREGORIAN
        METHOD:PUBLISH
        X-WR-CALNAME:Test
        BEGIN:VTIMEZONE
        TZID:America/New_York
        BEGIN:DAYLIGHT
        TZOFFSETFROM:-0500
        TZOFFSETTO:-0400
        DTSTART:19700308T020000
        RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
        END:DAYLIGHT
        BEGIN:STANDARD
        TZOFFSETFROM:-0400
        TZOFFSETTO:-0500
        DTSTART:19701101T020000
        RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
        END:STANDARD
        END:VTIMEZONE
        BEGIN:VEVENT
        DTSTART;TZID=America/New_York:20260301T093000
        DTEND;TZID=America/New_York:20260301T103000
        RRULE:FREQ=WEEKLY;BYDAY=SU
        EXDATE;TZID=America/New_York:20260322T093000
        RDATE;TZID=America/New_York:20260323T093000
        DTSTAMP:20260201T083000Z
        UID:recurring-123@example.invalid
        SUMMARY;LANGUAGE=zh:周会
        DESCRIPTION:第一行\n第二行\,甲\;乙
         和丙
        LOCATION:会议室\,三层
        STATUS:CONFIRMED
        ATTENDEE;CN="Doe: Alex";ROLE=REQ-PARTICIPANT:mailto:a@example.invalid
        X-GOOGLE-CONFERENCE:synthetic
        BEGIN:VALARM
        ACTION:DISPLAY
        TRIGGER:-PT30M
        DESCRIPTION:准备资料
        END:VALARM
        END:VEVENT
        BEGIN:VEVENT
        UID:recurring-123@example.invalid
        RECURRENCE-ID;TZID=America/New_York:20260315T093000
        STATUS:CANCELLED
        END:VEVENT
        BEGIN:VEVENT
        UID:recurring-123@example.invalid
        RECURRENCE-ID;TZID=America/New_York:20260308T093000
        DTSTART;TZID=America/New_York:20260309T113000
        DTEND;TZID=America/New_York:20260309T123000
        SUMMARY:改期
        X-LOCAL-DETAIL:preserved
        END:VEVENT
        END:VCALENDAR
    """.trimIndent().replace("\n", "\r\n") + "\r\n"

    @Test fun googleSeriesRetainsIdentityAndDetachedOccurrencesAcrossDst() {
        val entry = Ical.read(google)
        assertEquals("recurring-123@example.invalid", entry.uid)
        assertEquals("周会", entry.title)
        assertEquals("第一行\n第二行,甲;乙和丙", entry.notes)
        assertEquals("会议室,三层", entry.location)
        assertEquals("America/New_York", entry.zone)
        assertEquals(instant("2026-03-01T14:30:00Z"), entry.start)
        assertEquals(instant("2026-03-01T15:30:00Z"), entry.end)
        assertEquals("FREQ=WEEKLY;BYDAY=SU", entry.rule)
        assertEquals("20260322T133000Z", entry.exdates)
        assertEquals("20260323T133000Z", entry.rdates)
        assertEquals(listOf(30), entry.alarms)
        val (moved, removed) = entry.overrides
        assertEquals("改期", moved.title)
        assertEquals(instant("2026-03-08T13:30:00Z"), moved.originalStart!!)
        assertEquals(instant("2026-03-09T15:30:00Z"), moved.start)
        assertTrue(removed.cancelled)
        assertEquals(instant("2026-03-15T13:30:00Z"), removed.originalStart!!)
        assertEquals(entry, Ical.read(Ical.write(entry)))
    }

    @Test fun editingPreservesParametersTimezoneDefinitionsAttendeesAndCustomProperties() {
        val changed = Ical.read(google).copy(title = "周会调整")
        val saved = Ical.write(changed, google)
        assertEquals(changed, Ical.read(saved))
        assertFalse(saved.contains("METHOD:PUBLISH"))
        val plain = saved.replace("\r\n ", "")
        for (line in listOf(
            "X-WR-CALNAME:Test", "BEGIN:VTIMEZONE", "TZOFFSETFROM:-0500",
            "ATTENDEE;CN=\"Doe: Alex\";ROLE=REQ-PARTICIPANT:mailto:a@example.invalid",
            "X-GOOGLE-CONFERENCE:synthetic", "X-LOCAL-DETAIL:preserved", "STATUS:CONFIRMED",
            "SUMMARY;LANGUAGE=zh:周会调整", "DESCRIPTION:准备资料",
            "EXDATE;TZID=America/New_York:20260322T093000"
        )) assertTrue(line, plain.contains(line + "\r\n"))
    }

    @Test fun historicalAllDayEventsUseUtcWithExclusiveEnd() {
        val single = Ical.read(simple("DTSTART;VALUE=DATE:19680704"))
        assertTrue(single.allDay)
        assertEquals(instant("1968-07-04T00:00:00Z"), single.start)
        assertEquals(instant("1968-07-05T00:00:00Z"), single.end)
        val longer = single.copy(end = instant("1968-07-07T00:00:00Z"), rule = "FREQ=YEARLY",
            exdates = "19700704T000000Z", rdates = "19710705,19720706")
        val emitted = Ical.write(longer)
        assertTrue(emitted.contains("DTEND;VALUE=DATE:19680707"))
        assertTrue(emitted.contains("EXDATE;VALUE=DATE:19700704"))
        assertEquals(longer.copy(exdates = "19700704"), Ical.read(emitted))
    }

    @Test fun flightArrivalZoneAndFloatingTimeSurviveEdits() {
        val ics = simple("DTSTART;TZID=\"Asia/Shanghai\":20010403T090000",
            "DTEND;TZID=Europe/London:20010403T130000")
        val flight = Ical.read(ics)
        assertEquals(instant("2001-04-03T01:00:00Z"), flight.start)
        assertEquals(instant("2001-04-03T12:00:00Z"), flight.end)
        assertTrue(Ical.write(flight.copy(title = "航班"), ics).contains("DTEND;TZID=Europe/London:"))
        val floating = Ical.read(simple("DTSTART:20010403T090000", "DURATION:P3600S"))
        assertEquals(flight.start, floating.start)
        assertEquals(3_600_000L, floating.end - floating.start)
    }

    @Test fun dayAndWeekDurationsAccountForClockChanges() {
        val start = "DTSTART;TZID=America/New_York:20260307T093000"
        val oneDay = Ical.read(simple(start, "DURATION:P1D"))
        assertEquals(23 * 3_600_000L, oneDay.end - oneDay.start)
        val oneWeek = Ical.read(simple(start, "DURATION:P1W"))
        assertEquals(instant("2026-03-14T13:30:00Z"), oneWeek.end)
        val elapsed = Ical.read(simple(start, "DURATION:PT24H"))
        assertEquals(24 * 3_600_000L, elapsed.end - elapsed.start)
    }

    @Test fun androidDateListsRespectZonePrefixesUtcAndMultipleGroups() {
        val phone = Entry("phone", "Example", 0, 3600000, zone = "Asia/Shanghai",
            rule = "FREQ=DAILY",
            exdates = "America/New_York;20260301T093000,20260308T093000\n20260315T133000",
            rdates = "Asia/Shanghai;20260401T090000,20260403T080000Z")
        val parsed = Ical.read(Ical.write(phone))
        assertEquals("20260301T143000Z,20260308T133000Z,20260315T133000Z", parsed.exdates)
        assertEquals("20260401T010000Z,20260403T080000Z", parsed.rdates)
    }

    @Test fun changingDisplayRemindersPreservesAbsoluteEmailAndEndRelativeAlarms() {
        val ics = simple("DTSTART:20261202T130000Z",
            "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P1W", "END:VALARM",
            "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT5M", "DESCRIPTION:keep", "END:VALARM",
            "BEGIN:VALARM", "ACTION:EMAIL", "TRIGGER:-PT20M", "END:VALARM",
            "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER;RELATED=END:-PT10M", "END:VALARM",
            "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER;VALUE=DATE-TIME:20261201T130000Z", "END:VALARM")
        val before = Ical.read(ics)
        assertEquals(listOf(5, 10080), before.alarms)
        val edited = Ical.write(before.copy(alarms = listOf(5, 10, 5)), ics)
        assertEquals(listOf(5, 10), Ical.read(edited).alarms)
        assertTrue(edited.contains("DESCRIPTION:keep"))
        assertTrue(edited.contains("ACTION:EMAIL"))
        assertTrue(edited.contains("TRIGGER;VALUE=DATE-TIME:20261201T130000Z"))
        assertTrue(edited.contains("TRIGGER;RELATED=END:-PT10M"))
        assertFalse(edited.contains("TRIGGER:-P1W"))
    }

    @Test fun utf8FoldingAndTextEscapingPreventInjectedComponents() {
        val text = "开会，讨论🌅".repeat(24) + "\r\nEND:VEVENT\r\nBEGIN:VEVENT\nUID:intruder"
        val event = Entry("one,semi;slash\\", text, 0, 1000, notes = "x\\y\nz,;", location = "门口;A,B")
        val ics = Ical.write(event)
        assertTrue(ics.split("\r\n").all { it.toByteArray().size <= 75 })
        assertEquals(1, ics.lines().count { it == "BEGIN:VEVENT" })
        assertEquals(1, ics.lines().count { it.startsWith("UID:") })
        assertEquals(event.copy(title = text.replace("\r\n", "\n")), Ical.read(ics))
    }

    @Test fun refusesInvalidUpdatesAndStructuralInjection() {
        val current = Ical.read(google)
        assertThrows(IllegalArgumentException::class.java) { Ical.write(current.copy(uid = "different"), google) }
        val event = Entry("uid", "test", 0, 1000)
        for (invalid in listOf(
            event.copy(uid = "\nBEGIN:VEVENT"), event.copy(rule = "FREQ=DAILY\r\nSUMMARY:spoof"),
            event.copy(notes = "\u0000"), event.copy(end = -1), event.copy(allDay = true)
        )) assertThrows(IllegalArgumentException::class.java) { Ical.write(invalid) }
        assertThrows(Exception::class.java) { Ical.write(event.copy(rdates = "20260301\nUID:fake")) }
        assertThrows(Exception::class.java) { Ical.read(simple("DTSTART:20260231T090000Z")) }
        assertThrows(Exception::class.java) { Ical.read(simple("DTSTART:20260301T090000Z", "UID:second")) }
        assertThrows(Exception::class.java) { Ical.read(google.replace("20260315T093000", "20260308T093000")) }
        assertThrows(Exception::class.java) { Ical.read(google.substringBeforeLast("END:VCALENDAR")) }
    }
}
