package com.qili.caldav

import android.Manifest
import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal fun Context.allowed() = listOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
    .all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

private fun SharedPreferences.Editor.persist() {
    if (!commit()) throw SyncFailure("本机存储不可用，请检查剩余空间")
}

/** One per-installation key. The web password and the web session never reach disk. */
private object Vault {
    private const val ALIAS = "qili-device-v1"
    private const val MODE = "AES/GCM/NoPadding"
    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        check(create)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    fun seal(account: Account): String {
        val cipher = Cipher.getInstance(MODE)
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        cipher.updateAAD(account.key.toByteArray())
        return Base64.encodeToString(cipher.iv + cipher.doFinal(account.secret.toByteArray()), Base64.NO_WRAP)
    }
    fun open(account: Account, value: String): Account = try {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(MODE)
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(account.key.toByteArray())
        account.copy(secret = String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8))
    } catch (_: Exception) {
        throw SyncFailure("设备凭据无法解密，请退出后重新登录")
    }
}

/** Checkpoint individual writes. No event titles, bodies or credentials are cached here. */
private class Journal(context: Context) : SQLiteOpenHelper(context, "changes.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) = db.execSQL(
        "CREATE TABLE links(owner TEXT, rowkey TEXT, uid TEXT, phone TEXT, etag TEXT, PRIMARY KEY(owner,rowkey))")
    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) = Unit
    fun links(owner: String): Map<String, Link> = buildMap {
        readableDatabase.rawQuery("SELECT rowkey,uid,phone,etag FROM links WHERE owner=?", arrayOf(owner)).use { c ->
            while (c.moveToNext()) put(c.getString(0), Link(c.getString(1), c.getString(2), c.getString(3)))
        }
    }
    fun write(owner: String, id: String, value: Link) {
        writableDatabase.execSQL("INSERT OR REPLACE INTO links VALUES(?,?,?,?,?)",
            arrayOf(owner, id, value.uid, value.phone, value.etag))
    }
}

internal data class Selection(val ids: Set<Long>, val owner: String, val scope: Set<String>,
                              val stamp: String, val preview: Preview)

internal class SyncService(
    private val context: Context,
    private val client: (Account) -> DavClient = { DavClient(it) }
) {
    private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)
    private val identity get() = Account(prefs.getString("server", "")!!, prefs.getString("user", "")!!, "")
    private val scope get() = prefs.getStringSet("scope", null).orEmpty().toSet()
    private fun Source.identity() = "$id:" + digest(JSONArray(listOf(name, account, local)).toString())
    fun active() = identity.username.isNotEmpty() && prefs.getBoolean("auto", true) && context.allowed()

    fun stateWithoutSources() = state(false)
    fun state(readSources: Boolean = true): UiState {
        val who = identity
        val granted = context.allowed()
        val sources = if (readSources && granted && who.username.isNotEmpty()) PhoneBook(context).sources(who.server) else emptyList()
        val authorized = scope
        val selected = sources.filter { it.identity() in authorized }.map { it.id }.toSet()
        return UiState(who.server, who.username, granted, sources, selected,
            prefs.getBoolean("auto", true), prefs.getLong("last", 0), prefs.getString("summary", "").orEmpty(),
            error = prefs.getString("error", "").orEmpty(), pending = prefs.getInt("pending", 0),
            missingSources = selected.size != authorized.size)
    }

    fun login(server: String, user: String, password: String) {
        rememberAccount(DavClient.login(server, user, password))
        schedule()
    }

    internal fun rememberAccount(account: Account) {
        prefs.edit().clear().putString("server", account.server).putString("user", account.username)
            .putString("device", Vault.seal(account)).putBoolean("auto", true).persist()
    }

    fun logout() {
        val server = identity.server
        prefs.edit().clear().putString("server", server).persist()
        CalendarWorker.schedule(context, false)
    }
    fun automatic(value: Boolean) {
        prefs.edit().putBoolean("auto", value).persist()
        schedule()
    }
    fun schedule() = CalendarWorker.schedule(context, active())
    fun report(error: String) { prefs.edit().putString("error", error).apply() }

    private fun scan(requested: Set<Long>?, confirmed: Selection?, reviewOnly: Boolean,
                     copies: Set<String>): Selection {
        if (!context.allowed()) throw SyncFailure("请先允许读取和写入系统日历")
        val who = identity
        if (who.username.isEmpty()) throw SyncFailure("请先登录栖历")
        val account = Vault.open(who, prefs.getString("device", "").orEmpty())
        val dav = client(account)
        val book = PhoneBook(context)
        val available = book.sources(account.server)
        val configured = scope
        val selected = available.filter { if (requested == null) it.identity() in configured else it.id in requested }
        val actual = selected.map { it.identity() }.toSet()
        if (requested != null && selected.size != requested.size)
            throw SyncFailure("系统日历已变化，请刷新后重新选择")
        val ids = selected.map { it.id }.toSet()
        val remote = dav.list()
        val target = book.ensureTarget(account.key)
        val rows = book.rows(ids + target)
        Journal(context).use { journal ->
            val plan = SyncPlan(target, rows, remote, journal.links(account.key))
            val scanned = Selection(ids, who.key, actual, plan.stamp, plan.preview)
            if (reviewOnly) return scanned
            if (confirmed != null && confirmed != scanned)
                throw SyncFailure("日历或日程已变化，请返回上一步重新预览")
            val result = plan.apply(copies, dav::put,
                { old, event -> book.save(target, old?.id, event, old) },
                { id, link -> journal.write(account.key, id, link) })
            val missing = confirmed == null && configured != actual
            val warning = listOfNotNull(
                result.warning.takeIf { it.isNotEmpty() },
                if (missing) "部分来源已改名或不可用，请重新选择来源" else null
            ).joinToString("\n")
            val editor = prefs.edit().putLong("last", System.currentTimeMillis())
                .putString("summary", result.summary).putInt("pending", result.pending)
                .putString("error", warning)
            if (confirmed != null) editor.putStringSet("scope", actual)
            editor.persist()
            return scanned
        }
    }

    fun preview(ids: Set<Long>) = scan(ids, null, true, emptySet())
    fun sync(plan: Selection? = null, copies: Set<String> = emptySet()) {
        scan(plan?.ids, plan, false, copies)
    }

    companion object {
        // Both work requests and foreground actions use this lock; no overlapping snapshots or account switches.
        val lock = Any()
        fun message(error: Exception) = when (error) {
            is SyncFailure -> error.message ?: "同步失败，请重试"
            is SecurityException -> "系统拒绝访问，请检查日历权限"
            else -> "暂时无法完成，请检查日历权限、存储空间及网络后重试"
        }
    }
}
