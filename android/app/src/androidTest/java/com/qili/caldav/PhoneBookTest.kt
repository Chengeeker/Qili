package com.qili.caldav

import android.content.ContentValues
import android.content.Context
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars as C
import android.provider.CalendarContract.Events as E
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.util.UUID
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** For the isolated CI emulator. All write operations address test-owned calendars. */
@RunWith(AndroidJUnit4::class)
class PhoneBookTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val book = PhoneBook(context)
    private val created = mutableMapOf<Long, String>()
    private val key = UUID.randomUUID().toString()
    private val day = 86_400_000L
    private val monday = 1_704_067_200_000L // 2024-01-01 UTC

    private fun target(owner: String = key): Long {
        val id = book.ensureTarget(owner)
        created[id] = "com.qili.caldav." + UUID.nameUUIDFromBytes(owner.toByteArray())
        return id
    }

    @After
    fun cleanup() {
        for ((id, name) in created) {
            val uri = C.CONTENT_URI.buildUpon()
                .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
                .appendQueryParameter(C.ACCOUNT_NAME, name)
                .appendQueryParameter(C.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build()
            context.contentResolver.delete(uri, "${C._ID}=? AND ${C.ACCOUNT_NAME}=? AND ${C.NAME}=?",
                arrayOf(id.toString(), name, name))
        }
    }

    @Test
    fun sameAccountReusesCalendarAndCanNeverModifyAnotherCalendar() {
        assertTrue(book.rows(emptySet()).isEmpty())
        val first = target()
        assertEquals(first, PhoneBook(context).ensureTarget(key))
        assertTrue(book.rows(setOf(first)).isEmpty())
        val item = Entry("timed@qili", "出发", monday + day, monday + day + 3_600_000,
            zone = "Asia/Shanghai", location = "虹桥", notes = "一等座\n靠窗", alarms = listOf(0, 15))
        val saved = book.save(first, null, item)
        assertEquals(item, saved.event)
        val updated = item.copy(title = "改签", start = item.start + 60_000, alarms = listOf(10))
        assertEquals(updated, book.save(first, saved.id, updated).event)
        val other = target(UUID.randomUUID().toString())
        assertFalse(book.sources().any { it.id in setOf(first, other) })
        assertTrue(runCatching { book.save(first, null, item) }.exceptionOrNull() is SyncFailure)
        assertTrue(runCatching { book.save(other, saved.id, item) }.exceptionOrNull() is SyncFailure)
        assertTrue(runCatching { book.save(other, saved.id, item, saved) }.exceptionOrNull() is SyncFailure)
        assertTrue(book.rows(setOf(other)).isEmpty())
        assertEquals(saved.copy(event = updated), book.rows(setOf(first)).single())
    }

    @Test
    fun eventsCreatedByCalendarEditorsKeepAStableIdWithoutChangingTheSource() {
        val calendar = target()
        val uri = checkNotNull(context.contentResolver.insert(E.CONTENT_URI, ContentValues().apply {
            put(E.CALENDAR_ID, calendar)
            put(E.TITLE, "本机新增")
            put(E.DTSTART, monday)
            put(E.DTEND, monday + 1_800_000)
            put(E.EVENT_TIMEZONE, "Asia/Shanghai")
        }))
        val available = setOf(calendar)
        val first = book.rows(available).single()
        assertTrue(first.event.uid.isNotBlank())
        val edited = ContentValues().apply { put(E.TITLE, "本机修改") }
        assertEquals(1, context.contentResolver.update(uri, edited, null, null))
        val updated = PhoneBook(context).rows(available).single()
        assertEquals(first.event.copy(title = "本机修改"), updated.event)
        checkNotNull(context.contentResolver.query(uri, arrayOf(E.UID_2445), null, null, null)).use {
            assertTrue(it.moveToFirst())
            assertTrue(it.getString(0).isNullOrEmpty())
        }
        val cloud = first.event.copy(title = "云端修改")
        val stale = runCatching { book.save(calendar, first.id, cloud, first) }.exceptionOrNull()
        assertTrue(stale is SyncFailure && stale.retryable)
        assertEquals(updated, book.rows(available).single())
        // A fresh baseline permits writing the cloud edit in place, even if the
        // system editor left the original UID column empty.
        val saved = book.save(calendar, updated.id, cloud, updated)
        assertEquals(first.copy(event = cloud), saved)
        assertEquals(saved, book.rows(available).single())
    }

    @Test
    fun restoresAllDayHistoryAndEntireSeriesIncludingExceptions() {
        val target = target()
        val first = Entry("weekly@qili", "每周例会", monday, monday + day, allDay = true)
        val newTime = first.copy(title = "第二次推迟", start = monday + 8 * day, end = monday + 9 * day,
            originalStart = monday + 7 * day, alarms = listOf(60))
        val cancelled = first.copy(start = monday + 14 * day, end = monday + 15 * day,
            originalStart = monday + 14 * day, cancelled = true)
        val series = first.copy(rule = "FREQ=WEEKLY;COUNT=6", alarms = listOf(30),
            overrides = listOf(newTime, cancelled))
        val saved = book.save(target, null, series)
        assertEquals(series, saved.event)
        val replacement = first.copy(end = monday + 3 * day)
        val changed = book.save(target, saved.id, series.copy(alarms = listOf(45)), saved)
        assertTrue(runCatching {
            book.save(target, saved.id, replacement, saved)
        }.exceptionOrNull() is SyncFailure)
        assertEquals(changed, book.rows(setOf(target)).single())
        assertEquals(replacement, book.save(target, saved.id, replacement, changed).event)
        assertEquals(saved.copy(event = replacement), book.rows(setOf(target)).single())
    }
}
