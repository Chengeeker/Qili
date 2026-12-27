package com.qili.caldav

import java.security.MessageDigest

fun digest(value: String): String {
    val hex = "0123456789abcdef"
    val bytes = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
    return buildString(64) {
        for (b in bytes) {
            append(hex[(b.toInt() ushr 4) and 15])
            append(hex[b.toInt() and 15])
        }
    }
}

data class Account(val server: String, val username: String, val secret: String) {
    val key get() = digest("$server\n$username")
    override fun toString() = "Account(…)"
}
data class Remote(val path: String, val etag: String, val ics: String)
class SyncFailure(message: String, val retryable: Boolean = false, val perEvent: Boolean = false) : Exception(message)

data class Entry(
    val uid: String, val title: String, val start: Long, val end: Long,
    val allDay: Boolean = false, val zone: String = "UTC",
    val location: String = "", val notes: String = "", val rule: String = "",
    val exdates: String = "", val rdates: String = "", val alarms: List<Int> = emptyList(),
    val overrides: List<Entry> = emptyList(), val originalStart: Long? = null, val cancelled: Boolean = false
)
data class Source(val id: Long, val name: String, val account: String, val local: Boolean, val displayName: String = name)
data class PhoneRow(val id: Long, val calendar: Long, val event: Entry)
data class ReviewItem(val id: String, val title: String, val whenText: String, val detail: String, val canCopy: Boolean)
data class Preview(val total: Int, val uploads: Int, val duplicates: Int, val restores: Int, val review: List<ReviewItem>)

data class UiState(
    val server: String = "", val username: String = "", val permission: Boolean = false,
    val sources: List<Source> = emptyList(), val selected: Set<Long> = emptySet(),
    val auto: Boolean = true, val lastSync: Long = 0L, val summary: String = "",
    val busy: String = "", val error: String = "", val preview: Preview? = null, val pending: Int = 0,
    val missingSources: Boolean = false
) {
    val connected get() = username.isNotEmpty()
}

interface UiActions {
    fun login(server: String, username: String, password: String)
    fun grant()
    fun logout()
    fun automatic(enabled: Boolean)
    fun preview(ids: Set<Long>)
    fun applyMigration(copies: Set<String>)
    fun cancelPreview()
    fun sync()
    fun refresh()
    fun settings()
}
