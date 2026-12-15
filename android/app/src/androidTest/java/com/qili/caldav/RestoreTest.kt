package com.qili.caldav

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars as C
import android.provider.CalendarContract.Events as E
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

/** Real Android provider, Keystore, journal and DAV client. Only the wire response is synthetic. */
@RunWith(AndroidJUnit4::class)
class RestoreTest {
    @Test fun consentThenAutomaticChangesAndFreshDeviceRestore() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val prefs = ctx.getSharedPreferences("session", Context.MODE_PRIVATE)
        assumeTrue(ctx.packageName == "com.qili.caldav.debug" && !prefs.contains("user"))
        val resolver = ctx.contentResolver
        val owner = UUID.randomUUID().toString()
        val account = Account("https://calendar.example", owner, UUID.randomUUID().toString().replace("-", ""))
        val local = "test-$owner"
        val target = "com.qili.caldav." + UUID.nameUUIDFromBytes(account.key.toByteArray())
        fun uri(name: String) = C.CONTENT_URI.buildUpon()
            .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
            .appendQueryParameter(C.ACCOUNT_NAME, name)
            .appendQueryParameter(C.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build()
        fun removeFixture(name: String) = resolver.delete(uri(name),
            "${C.ACCOUNT_TYPE}=? AND ${C.ACCOUNT_NAME}=? AND ${C.NAME}=?",
            arrayOf(CalendarContract.ACCOUNT_TYPE_LOCAL, name, name))

        val cloud = linkedMapOf<String, Remote>()
        var writes = 0
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            assertEquals(Credentials.basic(owner, account.secret, Charsets.UTF_8), req.header("Authorization"))
            val reply = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("test")
            if (req.method == "REPORT") {
                val body = buildString {
                    append("""<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">""")
                    for ((path, item) in cloud) {
                        val text = item.ics.replace("&", "&amp;").replace("<", "&lt;").replace("\r", "&#13;")
                        append("<D:response><D:href>$path</D:href><D:propstat><D:prop>")
                        append("<D:getetag>${item.etag}</D:getetag><C:calendar-data>$text</C:calendar-data>")
                        append("</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>")
                    }
                    append("<D:sync-token>urn:qili:sync:personal:$writes</D:sync-token></D:multistatus>")
                }
                reply.code(207).body(body.toResponseBody())
            } else {
                assertEquals("PUT", req.method)
                val path = req.url.encodedPath
                val old = cloud[path]
                if (old == null) assertEquals("*", req.header("If-None-Match"))
                else assertEquals(old.etag, req.header("If-Match"))
                val ics = Buffer().also { req.body!!.writeTo(it) }.readUtf8()
                val tag = "\"v${++writes}\""
                cloud[path] = Remote(path, tag, ics)
                reply.code(if (old == null) 201 else 204).header("ETag", tag).body("".toResponseBody())
            }
            reply.build()
        }.build()
        fun service() = SyncService(ctx) { DavClient(it, http) }
        val first = service()
        try {
            val source = ContentUris.parseId(requireNotNull(resolver.insert(uri(local), ContentValues().apply {
                put(C.ACCOUNT_NAME, local)
                put(C.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
                put(C.NAME, local)
                put(C.OWNER_ACCOUNT, local)
                put(C.CALENDAR_DISPLAY_NAME, "迁移测试")
                put(C.CALENDAR_ACCESS_LEVEL, C.CAL_ACCESS_OWNER)
                put(C.CALENDAR_COLOR, 0xff185846.toInt())
                put(C.VISIBLE, 1)
                put(C.SYNC_EVENTS, 1)
                put(C.CALENDAR_TIME_ZONE, "Asia/Shanghai")
            })))
            fun insert(title: String, time: Long) = requireNotNull(resolver.insert(E.CONTENT_URI, ContentValues().apply {
                put(E.CALENDAR_ID, source)
                put(E.TITLE, title)
                put(E.DTSTART, time)
                put(E.DTEND, time + 3_600_000L)
                put(E.EVENT_TIMEZONE, "Asia/Shanghai")
            }))
            val old = insert("早茶 & 读书", 980_000_000_000L)
            first.rememberAccount(account)
            assertFalse(prefs.all.values.contains(account.secret))
            first.sync()
            assertEquals(0, writes)
            val stale = first.preview(setOf(source))
            assertEquals(1, stale.preview.uploads)
            assertEquals(0, writes)
            resolver.update(old, ContentValues().apply { put(E.TITLE, "早茶 & 散步") }, null, null)
            assertTrue(runCatching { first.sync(stale) }.exceptionOrNull() is SyncFailure)
            assertEquals(0, writes)
            first.sync(first.preview(setOf(source)))
            assertEquals(1, writes)
            val restart = service()
            assertTrue(restart.active())
            assertEquals(setOf(source), restart.state().selected)
            insert("下一次约会", 2_000_000_000_000L)
            restart.sync()
            restart.sync()
            assertEquals(2, writes)
            restart.logout()
            // Emulate an empty phone with no target rows and no saved source selections.
            assertEquals(1, removeFixture(target))
            val fresh = service()
            fresh.rememberAccount(account)
            fresh.sync()
            val book = PhoneBook(ctx)
            val rows = book.rows(setOf(book.ensureTarget(account.key)))
            assertEquals(setOf("早茶 & 散步", "下一次约会"), rows.map { it.event.title }.toSet())
            assertTrue(fresh.state().selected.isEmpty())
            assertEquals(2, writes)
            assertEquals(2, book.rows(setOf(source)).size)
        } finally {
            first.logout()
            removeFixture(local)
            removeFixture(target)
        }
    }
}
