package com.qili.caldav

import okhttp3.Credentials
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.helpers.DefaultHandler
import java.io.IOException
import java.io.InputStreamReader
import java.io.Reader
import java.net.URLDecoder
import java.net.URLEncoder
import java.text.Normalizer
import java.time.LocalDate
import java.util.Locale
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import javax.net.ssl.SSLException
import javax.xml.parsers.SAXParserFactory

private const val DAV = "DAV:"
private const val CAL = "urn:ietf:params:xml:ns:caldav"
private const val XML = "application/xml; charset=utf-8"
private const val MAX_ICS = 512 * 1024
private val strongTag = Regex("\"[a-zA-Z0-9._-]{1,128}\"")
private val deviceKey = Regex("[a-f0-9]{32}")
private val token = Regex("urn:qili:sync:personal:[0-9]+")

/** Only connect to the origin the user selected. No redirects for cookies, password proofs or DAV. */
class DavClient internal constructor(
    private val account: Account,
    private val http: OkHttpClient
) {
    constructor(account: Account) : this(account, transport)

    private val origin = originOf(account.server)
    private val collection = "/dav/calendars/${component(account.username)}/personal/"

    companion object {
        private val transport = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .callTimeout(120, TimeUnit.SECONDS)
            .build()

        fun login(server: String, username: String, password: String): Account =
            authorize(server, username, password, transport)

        internal fun authorize(
            server: String, username: String, password: String, http: OkHttpClient
        ): Account = safeCall {
            val origin = originOf(server)
            val user = Normalizer.normalize(username.trim(), Normalizer.Form.NFC)
            if (user in setOf("", ".", "..") || user.codePointCount(0, user.length) > 40 ||
                user.any { it.isISOControl() || it in ":/\\" }) throw SyncFailure("请检查栖历用户名")
            if (password.isEmpty()) throw SyncFailure("请输入网页密码或设备密码")
            // A web password may have the exact same format as a device key. Only a confirmed
            // device key is reusable. In all other successful logins issue a per-device key.
            if (deviceKey.matches(password)) {
                val candidate = Account(origin, user, password)
                if (DavClient(candidate, http).isDeviceKey()) return@safeCall candidate
            }
            fun api(path: String, json: JSONObject? = null, cookie: String? = null): Request {
                val request = Request.Builder().url("$origin/api/$path")
                if (json != null) {
                    request.header("Origin", origin)
                    request.post(json.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
                }
                if (cookie != null) request.header("Cookie", cookie)
                return request.build()
            }
            val salt = http.execute(api("salt"), 200) { it.smallJson().getString("salt") }
            if (!Regex("[0-9a-f]{64}").matches(salt)) throw SyncFailure("服务器未返回有效的登录参数")
            // Match public/password.js, including the NFC + lowercase username inside the salt.
            val spec = PBEKeySpec(
                password.toCharArray(), "qili:v1:$salt:${user.lowercase(Locale.ROOT)}".toByteArray(),
                600_000, 256
            )
            val proof = try {
                SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded.hex()
            } finally {
                spec.clearPassword()
            }
            val login = JSONObject().put("username", user).put("password", proof)
            val cookie = http.execute(api("login", login), 200) { response ->
                response.headers("Set-Cookie").map { it.substringBefore(';') }
                    .singleOrNull { Regex("__Host-qili=[a-f0-9]{64}").matches(it) }
                    ?: throw SyncFailure("登录失败，请确认服务器地址指向栖历")
            }
            try {
                val name = "栖历 Android · ${LocalDate.now()} · ${UUID.randomUUID().toString().take(6)}"
                val create = api("devices", JSONObject().put("name", name), cookie)
                val secret = http.execute(create, 200) { it.smallJson().getString("password") }
                if (!deviceKey.matches(secret)) throw SyncFailure("服务器未返回有效的设备密码")
                Account(origin, user, secret)
            } finally {
                // The session is never persisted. Only the revocable device password is returned.
                try {
                    http.execute(api("logout", JSONObject(), cookie), 200) { }
                } catch (_: Exception) {
                    // A temporary outage during logout must not discard the new device credential.
                }
            }
        }
    }

    private fun request(path: String) = Request.Builder().url(origin + path)
        .header("Authorization", Credentials.basic(account.username, account.secret, Charsets.UTF_8))

    /** An empty sync-token requests all resources, including events arbitrarily far in the past. */
    fun list(): List<Remote> = safeCall {
        http.execute(collectionRequest(verifyOnly = false), 207) { parse(it, verifyOnly = false) }
    }

    private fun isDeviceKey(): Boolean =
        http.execute(collectionRequest(verifyOnly = true), 207, 401) { response ->
            if (response.code == 401) return@execute false
            parse(response, verifyOnly = true)
            // Older releases only accept device passwords for DAV and omit this header.
            when (response.headers("X-Qili-Auth")) {
                emptyList<String>(), listOf("device") -> true
                listOf("web") -> false
                else -> invalidReport()
            }
        }

    private fun collectionRequest(verifyOnly: Boolean): Request {
        val query = if (verifyOnly) {
            """<D:propfind xmlns:D="DAV:"><D:prop><D:sync-token/></D:prop></D:propfind>"""
        } else {
            """<D:sync-collection xmlns:D="DAV:" xmlns:C="$CAL">
                <D:sync-token/><D:sync-level>1</D:sync-level>
                <D:prop><D:getetag/><C:calendar-data/></D:prop>
            </D:sync-collection>"""
        }
        return request(collection).header("Depth", if (verifyOnly) "0" else "1")
            .method(if (verifyOnly) "PROPFIND" else "REPORT", query.toRequestBody(XML.toMediaType()))
            .build()
    }

    private fun parse(response: Response, verifyOnly: Boolean): List<Remote> {
        val handler = ReportReader(collection, verifyOnly)
        val parser = SAXParserFactory.newInstance().apply { isNamespaceAware = true }.newSAXParser()
        parser.parse(InputSource(QiliXml(response)), handler)
        return handler.complete()
    }

    fun put(path: String?, etag: String?, ics: String): Remote = safeCall {
        if (ics.toByteArray().size > MAX_ICS) throw SyncFailure("单条日程超过 512 KiB，未上传", perEvent = true)
        val href = if (path == null && etag == null) {
            // Folded UID lines can occur in long identifiers. Repeating an interrupted creation
            // uses the very same path and can never overwrite the first successful write.
            val uid = ics.replace(Regex("\\r?\\n[ \\t]"), "").lineSequence()
                .dropWhile { !it.equals("BEGIN:VEVENT", ignoreCase = true) }
                .takeWhile { !it.equals("END:VEVENT", ignoreCase = true) }
                .firstOrNull { it.substringBefore(':').substringBefore(';').equals("UID", ignoreCase = true) }
                ?.substringAfter(':', "")?.takeIf { it.isNotBlank() }
                ?: throw SyncFailure("日程没有唯一编号，未上传")
            collection + digest(uid) + ".ics"
        } else {
            if (etag == null || !strongTag.matches(etag) || path == null) {
                throw SyncFailure("缺少日程版本，请重新同步")
            }
            checkHref(path, collection)
            path
        }
        val request = request(href).apply {
            if (etag == null) header("If-None-Match", "*") else header("If-Match", etag)
        }.put(ics.toRequestBody("text/calendar; charset=utf-8".toMediaType())).build()
        http.execute(request, if (etag == null) 201 else 204) {
            val next = it.header("ETag")?.takeIf(strongTag::matches)
                ?: throw SyncFailure("服务器未返回日程版本，请重新同步", true)
            Remote(href, next, ics)
        }
    }
}

private fun originOf(input: String): String {
    val raw = input.trim().let { if (it.contains("://")) it else "https://$it" }
    val url = raw.toHttpUrlOrNull()
    if (url == null || !url.isHttps || !Regex("""(?i)https://[^/?#@\\\s]+/?""").matches(raw)) {
        throw SyncFailure("请填写栖历的 HTTPS 根地址，例如 https://calendar.example.com")
    }
    return url.toString().removeSuffix("/")
}

// Match the Worker's encodeURIComponent for both Chinese names and reserved characters.
private fun component(value: String): String = URLEncoder.encode(value, "UTF-8")
    .replace("+", "%20").replace("%7E", "~").replace("%21", "!")
    .replace("%27", "'").replace("%28", "(").replace("%29", ")")

private fun checkHref(path: String, base: String) {
    if (!path.startsWith(base)) invalidReport()
    val segment = path.substring(base.length)
    val key = URLDecoder.decode(segment, "UTF-8")
    if (key in setOf("", ".", "..") || key.toByteArray().size > 255 ||
        key.any { it == '/' || it == '\\' || it.isISOControl() } || component(key) != segment) invalidReport()
}

private fun ByteArray.hex() = joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }

private fun Response.smallJson(): JSONObject {
    val source = body?.source() ?: throw SyncFailure("服务器未返回数据")
    if (source.request(64 * 1024L + 1)) throw SyncFailure("服务器响应过大，请检查栖历地址")
    return JSONObject(source.readUtf8())
}

private inline fun <T> OkHttpClient.execute(request: Request, vararg expected: Int, block: (Response) -> T): T {
    newCall(request).execute().use { response ->
        if (response.code !in expected) throw when (response.code) {
            400 -> SyncFailure("服务器拒绝了该日程格式（400）", perEvent = request.method == "PUT")
            401 -> SyncFailure(if (request.method == "POST") "用户名或密码不正确" else "设备授权无效，请重新登录")
            403 -> SyncFailure("服务器拒绝访问或写入，请检查授权、日程格式和站点防护")
            409, 412 -> SyncFailure("其他设备已更改日程，未覆盖，请重新同步", true)
            413 -> SyncFailure("日程过大，未上传", perEvent = request.method == "PUT")
            429 -> SyncFailure("请求过于频繁，请稍后再试", true)
            in 300..399 -> SyncFailure("服务器发生重定向，请直接填写最终的 HTTPS 地址")
            in 500..599 -> SyncFailure("服务器暂时不可用，请稍后重试", true)
            else -> SyncFailure("服务器响应异常（${response.code}），请检查栖历地址")
        }
        return block(response)
    }
}

// Don't expose server-supplied text, private URLs, ICS contents or exception details in work logs.
private inline fun <T> safeCall(block: () -> T): T = try {
    block()
} catch (e: SyncFailure) {
    throw e
} catch (_: SSLException) {
    throw SyncFailure("无法验证 HTTPS 连接，请检查证书和系统时间")
} catch (_: IOException) {
    throw SyncFailure("连接中断，请检查网络和服务器地址", true)
} catch (_: Exception) {
    throw SyncFailure("栖历响应无效或不完整，请核对地址后重试")
}

private fun invalidReport(): Nothing = throw SyncFailure("日历清单不完整或格式异常，已停止同步")

// A Qili response uses escaped text and no declarations other than the XML prolog. Reject
// markup declarations, including DTDs, before parsing even on Android SAX implementations
// that do not implement the optional disallow-doctype-decl feature.
private class QiliXml(response: Response) : Reader() {
    private val input = InputStreamReader(response.body?.byteStream() ?: invalidReport(), Charsets.UTF_8.newDecoder())
    private var afterLt = false
    private var count = 0
    override fun read(dst: CharArray, off: Int, len: Int): Int {
        val n = input.read(dst, off, len)
        if (n <= 0) return n
        count += n
        if (count > 64 * 1024 * 1024) throw SyncFailure("日历清单超过本机处理上限，已停止同步")
        for (i in off until off + n) {
            if (afterLt && dst[i] == '!') invalidReport()
            afterLt = dst[i] == '<'
        }
        return n
    }
    override fun close() = input.close()
}

/** Parse a complete snapshot incrementally. Never treat a partial/failed DAV response as deletion. */
private class ReportReader(private val base: String, private val verifyOnly: Boolean) : DefaultHandler() {
    private val rows = mutableListOf<Remote>()
    private val seen = HashSet<String>()
    private val stack = mutableListOf<String>()
    private val text = StringBuilder()
    private val fields = mutableMapOf<String, String>()
    private var finished = false

    override fun startElement(uri: String, name: String, qName: String, attributes: Attributes) {
        val parent = stack.lastOrNull()
        if (finished || uri != (if (name == "calendar-data") CAL else DAV)) invalidReport()
        val valid = when (name) {
            "multistatus" -> parent == null
            "response" -> parent == "multistatus"
            "href", "propstat" -> parent == "response"
            "prop", "status" -> parent == "propstat"
            "sync-token" -> parent == (if (verifyOnly) "prop" else "multistatus")
            "getetag", "calendar-data" -> !verifyOnly && parent == "prop"
            else -> false
        }
        if (!valid) invalidReport()
        stack.add(name)
        text.setLength(0)
    }

    override fun characters(ch: CharArray, start: Int, length: Int) {
        if (text.length + length > MAX_ICS) invalidReport()
        text.append(ch, start, length)
    }

    override fun endElement(uri: String, name: String, qName: String) {
        stack.removeAt(stack.lastIndex)
        when (name) {
            "response" -> {
                val path = fields["href"] ?: invalidReport()
                if (!seen.add(path) || fields["status"] != "HTTP/1.1 200 OK") invalidReport()
                if (verifyOnly) {
                    if (path != base || fields["sync-token"]?.matches(token) != true) invalidReport()
                    finished = true
                } else {
                    checkHref(path, base)
                    val tag = fields["getetag"]?.takeIf(strongTag::matches) ?: invalidReport()
                    val data = fields["calendar-data"]?.takeIf { it.isNotBlank() } ?: invalidReport()
                    rows.add(Remote(path, tag, data))
                }
                fields.clear()
            }
            "multistatus", "propstat", "prop" -> Unit
            else -> {
                val value = text.toString()
                if (name == "sync-token" && !verifyOnly) {
                    if (!token.matches(value)) invalidReport()
                    finished = true
                } else if (fields.put(name, value) != null) invalidReport()
            }
        }
        text.setLength(0)
    }

    fun complete(): List<Remote> {
        if (!finished || stack.isNotEmpty()) invalidReport()
        return rows
    }
}
