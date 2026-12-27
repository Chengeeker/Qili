package com.qili.caldav

import android.content.ContentProviderOperation as Op
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars as C
import android.provider.CalendarContract.Events as E
import android.provider.CalendarContract.Reminders as R
import java.time.Duration
import java.util.TimeZone
import java.util.UUID

/**
 * Reads the selected calendars, never changing their rows (including missing UIDs).
 * Restores into one LOCAL calendar per Qili account. The sync engine, not Android's
 * account manager, owns network access. All calls run off the main thread.
 */
class PhoneBook(context: Context) {
    private val resolver = context.contentResolver
    private val prefs = context.getSharedPreferences("calendar-identity", Context.MODE_PRIVATE)
    private val seed by lazy {
        prefs.getString("seed", null) ?: UUID.randomUUID().toString().also {
            if (!prefs.edit().putString("seed", it).commit()) throw SyncFailure("无法保存本机日历标识")
        }
    }
    private var targetId: Long? = null
    private var account = ""

    fun sources(serverOrigin: String = ""): List<Source> = calendarCall {
        query(C.CONTENT_URI, arrayOf(C._ID, C.CALENDAR_DISPLAY_NAME, C.ACCOUNT_NAME,
            C.ACCOUNT_TYPE, C.NAME), "${C.DELETED}=0 AND ${C.CALENDAR_ACCESS_LEVEL}>=?",
            arrayOf(C.CAL_ACCESS_READ.toString())) {
            val local = string(C.ACCOUNT_TYPE) == CalendarContract.ACCOUNT_TYPE_LOCAL
            val internalName = string(C.NAME)
            val accountName = string(C.ACCOUNT_NAME)
            if (local && (internalName.startsWith(PREFIX) || accountName.startsWith(PREFIX))) {
                null
            } else if (isSelfSubscription(serverOrigin, internalName)) {
                null
            } else {
                val rawName = string(C.CALENDAR_DISPLAY_NAME).ifBlank {
                    internalName.ifBlank { "未命名日历" }
                }
                Source(long(C._ID), rawName, accountName, local, friendlyCalendarName(rawName, internalName))
            }
        }.filterNotNull().sortedWith(compareByDescending<Source> { it.local }.thenBy { it.displayName })
    }

    fun ensureTarget(key: String): Long = calendarCall {
        if (key.isBlank()) throw SyncFailure("请重新登录栖历")
        targetId = null
        account = PREFIX + UUID.nameUUIDFromBytes(key.toByteArray())
        val current = query(C.CONTENT_URI, arrayOf(C._ID), TARGET,
            arrayOf(CalendarContract.ACCOUNT_TYPE_LOCAL, account, account)) { long(C._ID) }
        if (current.size > 1) throw SyncFailure("系统中存在多个同账号栖历日历，请检查日历设置")
        val id = current.firstOrNull() ?: run {
            val values = ContentValues().apply {
                put(C.ACCOUNT_NAME, account)
                put(C.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
                put(C.OWNER_ACCOUNT, account)
                put(C.NAME, account)
                put(C.CALENDAR_DISPLAY_NAME, "栖历 · 个人日历")
                put(C.CALENDAR_COLOR, 0xff185846.toInt())
                put(C.CALENDAR_ACCESS_LEVEL, C.CAL_ACCESS_OWNER)
                put(C.CALENDAR_TIME_ZONE, TimeZone.getDefault().id)
                put(C.VISIBLE, 1)
                put(C.SYNC_EVENTS, 1)
                put(C.MAX_REMINDERS, 10)
                put(C.ALLOWED_REMINDERS, "${R.METHOD_DEFAULT},${R.METHOD_ALERT}")
                put(C.ALLOWED_AVAILABILITY, "${E.AVAILABILITY_BUSY},${E.AVAILABILITY_FREE}")
            }
            val uri = resolver.insert(adapter(C.CONTENT_URI), values)
                ?: throw SyncFailure("系统拒绝创建栖历日历，请检查日历权限")
            ContentUris.parseId(uri)
        }
        targetId = id
        id
    }

    fun rows(ids: Set<Long>): List<PhoneRow> = calendarCall {
        ids.chunked(200).flatMap { calendars ->
            read("${E.CALENDAR_ID} IN (${marks(calendars.size)})",
                calendars.map { it.toString() }.toTypedArray())
        }
    }

    private data class Raw(
        val id: Long, val calendar: Long, val syncId: String, val parent: Long?,
        val parentSync: String, val event: Entry
    )

    // Query Events, not Instances. One row per series plus its overrides gives
    // unbounded history without expanding infinite recurrences or losing exceptions.
    private fun read(selection: String, args: Array<String>): List<PhoneRow> {
        val suffixes = calendarSuffixes()
        val raw = query(E.CONTENT_URI, COLUMNS, "($selection) AND ${E.DELETED}=0", args) {
            val calendar = long(E.CALENDAR_ID)
            val id = long(E._ID)
            val day = long(E.ALL_DAY) == 1L
            val start = optionalLong(E.DTSTART) ?: throw SyncFailure("日程缺少开始时间，请检查源日历")
            val rawDuration = string(E.DURATION)
            val rawEnd = optionalLong(E.DTEND)
            val end = if (rawEnd == null || (rawEnd == 0L && rawDuration.isNotBlank())) {
                start + duration(rawDuration, day)
            } else rawEnd
            val uid = string(E.UID_2445).ifBlank {
                UUID.nameUUIDFromBytes("$seed:$calendar:$id".toByteArray()).toString() + "@qili"
            }
            val zone = if (day) "UTC" else string(E.EVENT_TIMEZONE).ifBlank { TimeZone.getDefault().id }
            val rawTitle = string(E.TITLE)
            val title = if (calendar == targetId) rawTitle else enrichTitle(rawTitle, suffixes[calendar])
            val entry = Entry(uid = uid, title = title, start = start, end = end,
                allDay = day, zone = zone, location = string(E.EVENT_LOCATION),
                notes = string(E.DESCRIPTION), rule = normalizeRule(string(E.RRULE)), exdates = string(E.EXDATE),
                rdates = string(E.RDATE), originalStart = optionalLong(E.ORIGINAL_INSTANCE_TIME),
                cancelled = optionalLong(E.STATUS) == E.STATUS_CANCELED.toLong())
            Raw(id, calendar, string(E._SYNC_ID), optionalLong(E.ORIGINAL_ID),
                string(E.ORIGINAL_SYNC_ID), entry)
        }
        val alarms = mutableMapOf<Long, MutableSet<Int>>()
        for (chunk in raw.chunked(250)) {
            query<Unit>(R.CONTENT_URI, arrayOf(R.EVENT_ID, R.MINUTES, R.METHOD),
                "${R.EVENT_ID} IN (${marks(chunk.size)})", chunk.map { it.id.toString() }.toTypedArray()) {
                val method = long(R.METHOD).toInt()
                val minutes = long(R.MINUTES).toInt()
                if ((method == R.METHOD_ALERT || method == R.METHOD_DEFAULT) && minutes >= 0) {
                    alarms.getOrPut(long(R.EVENT_ID)) { mutableSetOf() }.add(minutes)
                }
            }
        }
        fun Raw.withAlarms() = event.copy(alarms = alarms[id]?.sorted().orEmpty())
        val (masters, children) = raw.partition {
            it.parent == null && it.parentSync.isEmpty() && it.event.originalStart == null
        }
        val bySync = masters.filter { it.syncId.isNotEmpty() }.associateBy { it.calendar to it.syncId }
        val exceptions = children.groupBy {
            it.calendar to (it.parent ?: bySync[it.calendar to it.parentSync]?.id)
        }
        return masters.map { row ->
            val changes = exceptions[row.calendar to row.id].orEmpty()
                .filter { it.event.originalStart != null }
                .sortedBy { it.event.originalStart }
                .map { it.withAlarms().copy(uid = row.event.uid) }
            PhoneRow(row.id, row.calendar, row.withAlarms().copy(overrides = changes))
        }
    }

    /**
     * One guarded provider transaction per UID. Only the series being updated can
     * lose superseded reminders or exceptions. Never delete an entire calendar,
     * a master event, or any original source event.
     */
    fun save(target: Long, id: Long?, event: Entry, expected: PhoneRow? = null): PhoneRow = calendarCall {
        if (targetId != target || event.uid.isBlank() || event.originalStart != null) {
            throw SyncFailure("日程或目标日历无效，请重新同步")
        }
        val ops = arrayListOf<Op>()
        ops += Op.newAssertQuery(C.CONTENT_URI)
            .withSelection("${C._ID}=? AND $TARGET", arrayOf(target.toString(),
                CalendarContract.ACCOUNT_TYPE_LOCAL, account, account))
            .withValue(C._ID, target).withExpectedCount(1).build()
        val events = adapter(E.CONTENT_URI)
        val reminders = adapter(R.CONTENT_URI)
        val values = valuesFor(event, event.uid)
        val insertIndex: Int
        if (id == null) {
            // A previous sync may have been interrupted right after its provider commit.
            ops += Op.newAssertQuery(E.CONTENT_URI)
                .withSelection("${E.CALENDAR_ID}=? AND ${E.UID_2445}=? AND ${E.DELETED}=0 " +
                    "AND ${E.ORIGINAL_INSTANCE_TIME} IS NULL", arrayOf(target.toString(), event.uid))
                .withExpectedCount(0).build()
            insertIndex = ops.size
            ops += Op.newInsert(events).withValues(values).withValue(E.CALENDAR_ID, target).build()
        } else {
            insertIndex = ops.size
            ops += Op.newUpdate(events).withValues(values)
                .withSelection("${E._ID}=? AND ${E.CALENDAR_ID}=? AND ${E.DELETED}=0 " +
                    "AND ${E.ORIGINAL_INSTANCE_TIME} IS NULL", arrayOf(id.toString(), target.toString()))
                .withExpectedCount(1).build()
            ops += Op.newDelete(reminders)
                .withSelection("${R.EVENT_ID}=?", arrayOf(id.toString())).build()
            ops += Op.newDelete(events).withSelection("${E.CALENDAR_ID}=? AND ${E.ORIGINAL_ID}=?",
                arrayOf(target.toString(), id.toString())).build()
        }
        fun addAlarms(entry: Entry, rowId: Long?, index: Int) {
            if (entry.cancelled) return
            for (minutes in entry.alarms.distinct()) {
                val alarm = Op.newInsert(reminders).withValue(R.MINUTES, minutes)
                    .withValue(R.METHOD, R.METHOD_ALERT)
                if (rowId == null) alarm.withValueBackReference(R.EVENT_ID, index)
                else alarm.withValue(R.EVENT_ID, rowId)
                ops += alarm.build()
            }
        }
        addAlarms(event, id, insertIndex)
        for (change in event.overrides) {
            val original = change.originalStart ?: throw SyncFailure("重复日程例外缺少原始时间")
            val op = Op.newInsert(events).withValue(E.CALENDAR_ID, target)
                .withValues(valuesFor(change.copy(uid = event.uid), "${event.uid}#$original"))
                .withValue(E.ORIGINAL_SYNC_ID, event.uid)
                .withValue(E.ORIGINAL_INSTANCE_TIME, original)
                .withValue(E.ORIGINAL_ALL_DAY, if (event.allDay) 1 else 0)
            if (id == null) op.withValueBackReference(E.ORIGINAL_ID, insertIndex)
            else op.withValue(E.ORIGINAL_ID, id)
            ops += op.build()
            addAlarms(change, null, ops.lastIndex)
        }
        // A calendar editor can change a reminder or a single occurrence while
        // we fetch the server snapshot. Compare the whole series, including the
        // stable UID synthesized for editor-created rows with no UID_2445.
        if (id != null && expected != null && readOne(target, id) != expected) {
            throw SyncFailure("同步期间手机上的日程已发生变化，请重新同步", true)
        }
        val results = resolver.applyBatch(CalendarContract.AUTHORITY, ops)
        val savedId = id ?: results[insertIndex].uri?.let(ContentUris::parseId)
            ?: throw SyncFailure("无法确认系统日历写入结果", true)
        // Save the actual provider representation as the next sync's baseline.
        readOne(target, savedId)
            ?: throw SyncFailure("无法读取刚写入的日程，请检查日历权限", true)
    }

    private fun readOne(target: Long, id: Long): PhoneRow? =
        read("${E.CALENDAR_ID}=? AND (${E._ID}=? OR ${E.ORIGINAL_ID}=?)",
            arrayOf(target.toString(), id.toString(), id.toString()))
            .singleOrNull { it.id == id }

    private fun valuesFor(event: Entry, syncId: String) = ContentValues().apply {
        val length = event.end - event.start
        if (length < 0 || event.allDay && (event.start % DAY != 0L || length % DAY != 0L)) {
            throw SyncFailure("日程时间不符合系统日历要求")
        }
        put(E.UID_2445, event.uid)
        put(E._SYNC_ID, syncId)
        put(E.DIRTY, 0)
        put(E.TITLE, event.title)
        put(E.EVENT_LOCATION, event.location)
        put(E.DESCRIPTION, event.notes)
        put(E.DTSTART, event.start)
        put(E.ALL_DAY, if (event.allDay) 1 else 0)
        put(E.EVENT_TIMEZONE, if (event.allDay) "UTC" else event.zone)
        put(E.EVENT_END_TIMEZONE, if (event.allDay) "UTC" else event.zone)
        put(E.STATUS, if (event.cancelled) E.STATUS_CANCELED else E.STATUS_CONFIRMED)
        put(E.RRULE, event.rule.ifBlank { null })
        put(E.RDATE, event.rdates.ifBlank { null })
        put(E.EXDATE, event.exdates.ifBlank { null })
        if (event.rule.isNotBlank() || event.rdates.isNotBlank()) {
            if (event.originalStart != null) throw SyncFailure("重复日程的例外不能再次重复")
            putNull(E.DTEND)
            put(E.DURATION, if (event.allDay) "P${length / DAY}D" else "PT${length / 1000}S")
        } else {
            putNull(E.DURATION)
            put(E.DTEND, event.end)
        }
    }

    private fun adapter(uri: Uri): Uri = uri.buildUpon()
        .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
        .appendQueryParameter(C.ACCOUNT_NAME, account)
        .appendQueryParameter(C.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build()

    private fun <T> query(uri: Uri, columns: Array<String>, where: String, args: Array<String>,
                          row: Cursor.() -> T): List<T> {
        val cursor = resolver.query(uri, columns, where, args, null)
            ?: throw SyncFailure("无法读取系统日历，请稍后重试", true)
        return cursor.use { buildList { while (it.moveToNext()) add(it.row()) } }
    }

    private fun <T> calendarCall(block: () -> T): T = try {
        block()
    } catch (e: SyncFailure) {
        throw e
    } catch (_: SecurityException) {
        throw SyncFailure("请允许栖历读取和写入系统日历")
    } catch (_: Exception) {
        // Provider exceptions may include private data in values or SQL arguments.
        throw SyncFailure("系统日历操作失败，请检查权限或稍后重试", true)
    }

    private fun Cursor.long(key: String) = getLong(getColumnIndexOrThrow(key))
    private fun Cursor.string(key: String) = getString(getColumnIndexOrThrow(key)).orEmpty()
    private fun Cursor.optionalLong(key: String): Long? =
        getColumnIndexOrThrow(key).let { if (isNull(it)) null else getLong(it) }
    private fun marks(count: Int) = List(count) { "?" }.joinToString(",")

    private fun calendarSuffixes(): Map<Long, String> = buildMap {
        query(C.CONTENT_URI, arrayOf(C._ID, C.CALENDAR_DISPLAY_NAME, C.ACCOUNT_NAME, C.NAME),
            "${C.DELETED}=0", emptyArray()) {
            val id = long(C._ID)
            if (id == targetId) return@query
            val meta = listOf(string(C.CALENDAR_DISPLAY_NAME), string(C.ACCOUNT_NAME), string(C.NAME))
                .joinToString(" ")
            calendarSuffix(meta)?.let { put(id, it) }
        }
    }

    private fun duration(raw: String, day: Boolean): Long {
        if (raw.isBlank()) return if (day) DAY else 0L
        // Android also produces legacy P3600S, while java.time expects PT3600S.
        val iso = if (raw.startsWith("P") && 'T' !in raw && raw.endsWith("S")) {
            "PT" + raw.drop(1)
        } else raw
        return try {
            if (iso.endsWith("W")) Duration.ofDays(7 * iso.drop(1).dropLast(1).toLong()).toMillis()
            else Duration.parse(iso).toMillis()
        } catch (_: Exception) {
            throw SyncFailure("系统日历中存在无法识别的重复日程时长")
        }
    }

    companion object {
        private const val PREFIX = "com.qili.caldav."
        private const val DAY = 86_400_000L
        private val TARGET = "${C.ACCOUNT_TYPE}=? AND ${C.ACCOUNT_NAME}=? AND ${C.NAME}=? AND ${C.DELETED}=0"
        private val COLUMNS = arrayOf(E._ID, E.CALENDAR_ID, E._SYNC_ID, E.UID_2445,
            E.TITLE, E.EVENT_LOCATION, E.DESCRIPTION, E.DTSTART, E.DTEND, E.DURATION, E.ALL_DAY,
            E.EVENT_TIMEZONE, E.RRULE, E.RDATE, E.EXDATE, E.ORIGINAL_INSTANCE_TIME, E.ORIGINAL_ID,
            E.ORIGINAL_SYNC_ID, E.STATUS)
    }
}

internal fun isSelfSubscription(serverOrigin: String, calendarName: String): Boolean {
    val origin = serverOrigin.trim().trimEnd('/').lowercase()
    val name = calendarName.trim().lowercase()
    return origin.isNotEmpty() && name.startsWith("$origin/dav/calendars/")
}

internal fun calendarSuffix(meta: String): String? {
    val lower = meta.lowercase()
    return when {
        "birthday" in lower || "生日" in meta -> "的生日"
        "anniversary" in lower || "纪念日" in meta -> "纪念日"
        "countdown" in lower || "倒数日" in meta -> "倒数日"
        else -> null
    }
}

internal fun enrichTitle(raw: String, suffix: String?): String {
    val title = raw.trim()
    if (title.isEmpty() || suffix == null) return raw
    val lower = title.lowercase()
    val alreadyLabeled = when (suffix) {
        "的生日" -> "生日" in title || "birthday" in lower
        "纪念日" -> "纪念" in title || "周年" in title || "anniv" in lower
        "倒数日" -> "倒数" in title || "countdown" in lower
        else -> false
    }
    return if (alreadyLabeled) raw else title + suffix
}

internal fun normalizeRule(raw: String): String {
    if (raw.isBlank()) return raw
    val parts = raw.split(';').filter { it.isNotBlank() }
    val hasCount = parts.any { it.startsWith("COUNT=", ignoreCase = true) }
    val hasUntil = parts.any { it.startsWith("UNTIL=", ignoreCase = true) }
    return if (hasCount && hasUntil) {
        parts.filterNot { it.startsWith("UNTIL=", ignoreCase = true) }.joinToString(";")
    } else raw
}

internal fun friendlyCalendarName(displayName: String, internalName: String = ""): String {
    val raw = displayName.trim()
    val key = (raw.ifEmpty { internalName.trim() }).lowercase()
    return when {
        key == "local account" -> "本地日历"
        key == "birthday@localhost" || key == "oplus_new_birthday_default_calendar" -> "生日（系统）"
        key == "oplus_anniversary_default_calendar" -> "纪念日（系统）"
        key == "oplus_countdown_default_calendar" -> "倒数日（系统）"
        key == "oplus_course_default_calendar" -> "课程表（系统）"
        key == "service@localhost" -> "系统服务"
        else -> raw
    }
}
