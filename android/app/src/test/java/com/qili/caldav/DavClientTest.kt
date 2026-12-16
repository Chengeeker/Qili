package com.qili.caldav

import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.net.Proxy

class DavClientTest {
    private val site = "https://calendar.example"
    private val user = "青禾 A"
    private val key = "a".repeat(32)
    private val account = Account(site, user, key)
    private val base = "/dav/calendars/%E9%9D%92%E7%A6%BE%20A/personal/"
    private val token = "<D:sync-token>urn:qili:sync:personal:86</D:sync-token>"
    private val data = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:abc\r\nSUMMARY:早茶 & <家>\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    private val tag = "\"old\""
    private val props = "<D:getetag>$tag</D:getetag><C:calendar-data>" +
        data.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\r", "&#13;") +
        "</C:calendar-data>"

    // All requests terminate at this application interceptor. No live server or personal data.
    private fun http(block: (Request) -> Response) = OkHttpClient.Builder()
        .addInterceptor { chain -> block(chain.request()) }.build()

    private fun Request.reply(code: Int, body: String = "", vararg pairs: Pair<String, String>): Response =
        Response.Builder().request(this).protocol(Protocol.HTTP_1_1).code(code).message("test")
            .body(body.toResponseBody()).apply { pairs.forEach { (k, v) -> header(k, v) } }.build()

    private fun Request.payload() = Buffer().apply { requireNotNull(this@payload.body).writeTo(this) }.readUtf8()

    private fun multi(body: String) =
        """<?xml version="1.0" encoding="utf-8"?>
            <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">$body</D:multistatus>"""

    private fun row(path: String, fields: String = props) =
        """<D:response><D:href>$path</D:href><D:propstat><D:prop>$fields</D:prop>
            <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"""

    @Test fun webLoginUsesBrowserProofAndOnlyKeepsDeviceKey() {
        val steps = mutableListOf<String>()
        val session = "__Host-qili=" + "b".repeat(64)
        val password = "  日历!🌅密钥  "
        val client = http { req ->
            val path = req.url.encodedPath
            steps.add(path)
            assertNull(req.header("Authorization"))
            if (req.method == "POST") {
                assertEquals(site, req.header("Origin"))
                assertFalse(req.payload().contains(password))
            }
            when (path) {
                "/api/salt" -> req.reply(200, """{"salt":"${"a".repeat(64)}"}""")
                "/api/login" -> {
                    val json = JSONObject(req.payload())
                    assertEquals(user, json.getString("username"))
                    // Produced by the web client's public/password.js stretch() with these inputs.
                    assertEquals("fd7c7310f8a4db3a33ba5b5deeae8a9276258ce54f72ca264b17d406947dcec9",
                        json.getString("password"))
                    req.reply(200, "{}", "Set-Cookie" to "$session; Path=/; HttpOnly; Secure; SameSite=Strict")
                }
                "/api/devices" -> {
                    assertEquals(session, req.header("Cookie"))
                    assertTrue(JSONObject(req.payload()).getString("name").length in 1..50)
                    req.reply(200, """{"password":"$key"}""")
                }
                "/api/logout" -> {
                    assertEquals(session, req.header("Cookie"))
                    req.reply(200, "{}")
                }
                else -> error("Unexpected endpoint")
            }
        }
        assertEquals(account, DavClient.authorize(" calendar.example/ ", " $user ", password, client))
        assertEquals(listOf("/api/salt", "/api/login", "/api/devices", "/api/logout"), steps)
    }

    @Test fun deviceLoginProbesOnlyThePersonalCollection() {
        val client = http { req ->
            assertEquals("PROPFIND", req.method)
            assertEquals("0", req.header("Depth"))
            assertEquals(base, req.url.encodedPath)
            assertEquals(Credentials.basic(user, key, Charsets.UTF_8), req.header("Authorization"))
            assertNull(req.header("Cookie"))
            req.reply(207, multi(row(base, token)))
        }
        assertEquals(account, DavClient.authorize(site, user, key, client))
        val current = http {
            assertEquals("PROPFIND", it.method)
            it.reply(207, multi(row(base, token)), "X-Qili-Auth" to "device")
        }
        assertEquals(account, DavClient.authorize(site, user, key, current))
        assertThrows(SyncFailure::class.java) {
            DavClient.authorize(site, user, key, http { it.reply(207, multi("")) })
        }
    }

    @Test fun hexWebPasswordAlwaysGetsItsOwnDeviceCredential() {
        val input = "b".repeat(32)
        val session = "__Host-qili=" + "d".repeat(64)
        for (davStatus in listOf(207, 401)) {
            val steps = mutableListOf<String>()
            val client = http { req ->
                val path = req.url.encodedPath
                steps.add(path)
                if (path != base) assertNull(req.header("Authorization"))
                when (path) {
                    base -> {
                        assertEquals("PROPFIND", req.method)
                        assertEquals(Credentials.basic(user, input, Charsets.UTF_8), req.header("Authorization"))
                        if (davStatus == 207) req.reply(207, multi(row(base, token)), "X-Qili-Auth" to "web")
                        else req.reply(401)
                    }
                    "/api/salt" -> req.reply(200, """{"salt":"${"a".repeat(64)}"}""")
                    "/api/login" -> {
                        assertEquals("efac05307f9907b772cf7967196b527baabaaebb43161b74aef8441bf70140a2",
                            JSONObject(req.payload()).getString("password"))
                        req.reply(200, "{}", "Set-Cookie" to "$session; Path=/; HttpOnly; Secure")
                    }
                    "/api/devices" -> {
                        assertEquals(session, req.header("Cookie"))
                        req.reply(200, """{"password":"$key"}""")
                    }
                    "/api/logout" -> req.reply(200, "{}")
                    else -> error("Unexpected endpoint")
                }
            }
            assertEquals(account, DavClient.authorize(site, user, input, client))
            assertEquals(listOf(base, "/api/salt", "/api/login", "/api/devices", "/api/logout"), steps)
        }
    }

    @Test fun malformedProbeNeverFallsBackToWebOrPersistsAnAmbiguousPassword() {
        val success = multi(row(base, token))
        for ((body, auth) in listOf(multi("") to "web", success to "other", success to "device,web")) {
            val probe = http {
                assertEquals("PROPFIND", it.method)
                it.reply(207, body, "X-Qili-Auth" to auth)
            }
            assertThrows(SyncFailure::class.java) { DavClient.authorize(site, user, key, probe) }
        }
    }

    @Test fun fullHistoryHandlesEscapedXmlAndEmptyCalendars() {
        val path = base + "%E4%BA%8B%20a.ics"
        val client = DavClient(account, http { req ->
            assertEquals("REPORT", req.method)
            assertEquals("1", req.header("Depth"))
            assertTrue(req.payload().contains("<D:sync-token/>"))
            assertFalse(req.payload().contains("time-range"))
            req.reply(207, multi(row(path) + row(base + "b.ics") + token))
        })
        assertEquals(listOf(Remote(path, tag, data), Remote(base + "b.ics", tag, data)), client.list())
        assertTrue(DavClient(account, http { it.reply(207, multi(token)) }).list().isEmpty())
    }

    @Test fun incompleteOrInjectedReportsNeverLookLikeEmptyCalendars() {
        val row = row(base + "a.ics")
        for (xml in listOf(
            multi(""), multi(row), multi(row + token).dropLast(2), multi(row + row + token),
            multi(row.replace("200 OK", "404 Not Found") + token), multi(row.replace(props, "") + token),
            multi(token.replace("personal", "google")), multi(token + row), "<html/>",
            multi(token).replace("<D:multistatus", "<!DOCTYPE x><D:multistatus")
        )) {
            assertThrows(SyncFailure::class.java) { DavClient(account, http { it.reply(207, xml) }).list() }
        }
    }

    @Test fun onlyCanonicalInCollectionPathsAreAccepted() {
        for (path in listOf(
            "https://other.example/$base", "//other.example/event.ics", "/dav/calendars/user/google/item",
            base + "../a", base + "%2E%2E", base + "%2F", base + "%5C", base + "a.ics?extra=1",
            base + "a.ics#x", base + ".", base + "%ZZ"
        )) {
            val client = DavClient(account, http {
                assertEquals("REPORT", it.method)
                it.reply(207, multi(row(path) + token))
            })
            assertThrows(SyncFailure::class.java) { client.list() }
            assertThrows(SyncFailure::class.java) { client.put(path, tag, data) }
        }
    }

    @Test fun createsAreIdempotentAndUpdatesRequireVersions() {
        val paths = mutableListOf<String>()
        val client = DavClient(account, http { req ->
            assertEquals("PUT", req.method)
            paths.add(req.url.encodedPath)
            if (paths.size < 3) {
                assertEquals("*", req.header("If-None-Match"))
                assertNull(req.header("If-Match"))
                req.reply(201, "", "ETag" to tag)
            } else {
                assertNull(req.header("If-None-Match"))
                assertEquals(tag, req.header("If-Match"))
                req.reply(204, "", "ETag" to "\"new\"")
            }
        })
        val created = client.put(null, null, data)
        client.put(null, null, data.replace("UID:abc", "UID:ab\r\n c"))
        val changed = client.put(created.path, created.etag, data)
        assertEquals("\"new\"", changed.etag)
        assertEquals(3, paths.size)
        assertEquals(1, paths.toSet().size)
        assertTrue(created.path.startsWith(base))
        assertThrows(SyncFailure::class.java) { client.put(created.path, null, data) }
        assertThrows(SyncFailure::class.java) { client.put(created.path, "*", data) }
        val stale = DavClient(account, http { it.reply(412, "private event") })
        val error = assertThrows(SyncFailure::class.java) { stale.put(created.path, tag, data) }
        assertFalse(error.message.orEmpty().contains("private event"))
    }

    @Test fun rejectsNonHttpsUserInfoRedirectsAndErrorBodies() {
        for (bad in listOf("http://calendar.example", "$site/folder", "https://user:pw@calendar.example",
            "$site/../", "$site/?a", "$site#x", "$site\\path")) {
            assertThrows(SyncFailure::class.java) {
                DavClient.authorize(bad, user, key, http { throw AssertionError("invalid site contacted") })
            }
        }
        for (status in listOf(301, 307, 401, 403, 429, 502)) {
            val failure = assertThrows(SyncFailure::class.java) {
                DavClient.authorize(site, user, key, http {
                    if (status != 401) assertEquals("PROPFIND", it.method)
                    it.reply(status, "sensitive")
                })
            }
            assertFalse(failure.message.orEmpty().contains("sensitive"))
            assertFalse(failure.message.orEmpty().contains(key))
        }
    }

    @Test fun actualWorkerRoutesRoundTripWithPrivateInMemoryCalendar() {
        val rawPort = System.getenv("QILI_CI_PORT")
        assumeTrue("Run android/ci/fake-server.mjs to exercise the Worker routes", rawPort != null)
        val port = requireNotNull(rawPort).toInt()
        require(port in 1024..65535)
        // The test bridge exists only in this JVM source set; all requests stay on loopback.
        val loopback = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).followRedirects(false)
            .followSslRedirects(false).addInterceptor { chain ->
                val req = chain.request()
                check(req.url.host == "calendar.example" && req.url.isHttps)
                val local = req.url.newBuilder().scheme("http").host("127.0.0.1").port(port).build()
                chain.proceed(req.newBuilder().url(local).build())
            }.build()
        val signedIn = DavClient.authorize(site, user, "日历!🌅密钥", loopback)
        assertEquals(signedIn, DavClient.authorize(site, user, signedIn.secret, loopback))
        val dav = DavClient(signedIn, loopback)
        val oldEvent = data.replace("UID:abc", "UID:abc\r\nDTSTART;VALUE=DATE:20010315")
            .replace("BEGIN:VCALENDAR", "BEGIN:VCALENDAR\r\nVERSION:2.0")
        assertTrue(dav.list().isEmpty())
        val published = dav.put(null, null, oldEvent)
        assertEquals(listOf(published), dav.list())
        assertThrows(SyncFailure::class.java) { dav.put(null, null, oldEvent) }
        val changed = dav.put(published.path, published.etag, oldEvent.replace("早茶", "晚饭"))
        assertThrows(SyncFailure::class.java) { dav.put(published.path, published.etag, oldEvent) }
        assertEquals(listOf(changed), DavClient(signedIn, loopback).list())
    }
}
