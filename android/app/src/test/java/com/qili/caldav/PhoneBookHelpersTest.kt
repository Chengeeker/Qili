package com.qili.caldav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneBookHelpersTest {
    @Test fun excludesSelfReferentialQiliSubscriptions() {
        assertTrue(isSelfSubscription("https://qili.infinitycm.top/", "https://qili.infinitycm.top/dav/calendars/alice/personal/"))
        assertTrue(isSelfSubscription("https://qili.infinitycm.top", "https://QILI.INFINITYCM.TOP/dav/calendars/alice/google/"))
        assertFalse(isSelfSubscription("https://qili.infinitycm.top", "https://other.example.com/dav/calendars/alice/personal/"))
        assertFalse(isSelfSubscription("", "https://qili.infinitycm.top/dav/calendars/alice/personal/"))
        assertFalse(isSelfSubscription("https://qili.infinitycm.top", "oplus_new_birthday_default_calendar"))
    }

    @Test fun labelsBareTitlesFromSpecialCalendarsWithoutDuplicating() {
        assertEquals("的生日", calendarSuffix("birthday@localhost"))
        assertEquals("的生日", calendarSuffix("oplus_new_birthday_default_calendar"))
        assertEquals("纪念日", calendarSuffix("oplus_anniversary_default_calendar"))
        assertEquals("倒数日", calendarSuffix("oplus_countdown_default_calendar"))
        assertNull(calendarSuffix("local account"))

        assertEquals("张三的生日", enrichTitle("张三", "的生日"))
        assertEquals("妈妈的生日", enrichTitle("妈妈的生日", "的生日"))
        assertEquals("Alice birthday", enrichTitle("Alice birthday", "的生日"))
        assertEquals("结婚纪念日", enrichTitle("结婚", "纪念日"))
        assertEquals("结婚十周年", enrichTitle("结婚十周年", "纪念日"))
        assertEquals("高考倒数日", enrichTitle("高考", "倒数日"))
        assertEquals("普通会议", enrichTitle("普通会议", null))
        assertEquals("   ", enrichTitle("   ", "的生日"))
    }

    @Test fun stripsRedundantUntilOnlyWhenCountIsAlsoPresent() {
        assertEquals(
            "FREQ=WEEKLY;COUNT=7;INTERVAL=1;WKST=MO",
            normalizeRule("FREQ=WEEKLY;UNTIL=20260314T015500Z;COUNT=7;INTERVAL=1;WKST=MO")
        )
        assertEquals(
            "FREQ=WEEKLY;UNTIL=20260314T015500Z;INTERVAL=1",
            normalizeRule("FREQ=WEEKLY;UNTIL=20260314T015500Z;INTERVAL=1")
        )
        assertEquals("FREQ=YEARLY;INTERVAL=1;WKST=SU", normalizeRule("FREQ=YEARLY;INTERVAL=1;WKST=SU"))
        assertEquals("", normalizeRule(""))
    }

    @Test fun mapsCommonColorOsCalendarNames() {
        assertEquals("本地日历", friendlyCalendarName("local account"))
        assertEquals("生日（系统）", friendlyCalendarName("birthday@localhost"))
        assertEquals("生日（系统）", friendlyCalendarName("oplus_new_birthday_default_calendar"))
        assertEquals("纪念日（系统）", friendlyCalendarName("oplus_anniversary_default_calendar"))
        assertEquals("倒数日（系统）", friendlyCalendarName("oplus_countdown_default_calendar"))
        assertEquals("工作日历", friendlyCalendarName("工作日历"))
    }
}
