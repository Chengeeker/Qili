package com.qili.caldav

import java.text.Normalizer
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs

/** The phone and server baselines are independent. Android can normalize the saved representation. */
internal data class Link(val uid: String, val phone: String, val etag: String)
internal data class Write(val row: PhoneRow, val event: Entry, val prior: Remote? = null)
internal data class Cloud(val item: Remote, val event: Entry)
internal data class Result(val summary: String, val pending: Int, val warning: String = "")
private val spaces = Regex("\\s+")
private fun String.normal() = Normalizer.normalize(trim(), Normalizer.Form.NFC)
    .replace("\r\n", "\n")
private fun Entry.subject() = title.normal().replace(spaces, " ").lowercase(Locale.ROOT)
private fun StringBuilder.canonical(item: Entry) {
    fun part(value: Any?) { val v = value.toString(); append(v.length).append(':').append(v) }
    part(item.title.normal()); part(item.start / 1000); part(item.end / 1000); part(item.allDay)
    part(item.location.normal()); part(item.notes.normal()); part(item.cancelled); part(item.originalStart)
    part(item.rule.split(';').sorted()); part(item.exdates); part(item.rdates)
    if (!item.allDay && (item.rule.isNotEmpty() || item.rdates.isNotEmpty())) part(item.zone)
    part(item.alarms.distinct().sorted())
    part(item.overrides.size)
    item.overrides.sortedBy { it.originalStart }.forEach { canonical(it) }
}
internal fun Entry.fingerprint() = digest(buildString { canonical(this@fingerprint) })
internal fun PhoneRow.key() = "$calendar:$id:" + digest(event.uid)

private fun Entry.whenLabel(): String {
    val zoneId = if (allDay) ZoneId.of("UTC") else ZoneId.systemDefault()
    val pattern = if (allDay) "yyyy-MM-dd 全天" else "yyyy-MM-dd HH:mm"
    return DateTimeFormatter.ofPattern(pattern, Locale.CHINA).format(Instant.ofEpochMilli(start).atZone(zoneId))
}

/**
 * Plan first, then apply only the reviewed snapshot. A missing row is never interpreted as a
 * deletion request. Source calendars are input only; cloud changes go to the dedicated target.
 */
internal class SyncPlan(
    private val target: Long,
    rows: List<PhoneRow>,
    remote: List<Remote>,
    private val links: Map<String, Link>
) {
    private val cloud = linkedMapOf<String, Cloud>()
    private val uploads = mutableListOf<Write>()
    private val options = linkedMapOf<String, Write>()
    private val review = mutableListOf<ReviewItem>()
    private val aliases = linkedMapOf<String, Pair<PhoneRow, String>>()
    private val targets = linkedMapOf<String, PhoneRow>()
    private val blocked = hashSetOf<String>()
    private val existing = mutableMapOf<String, String>()
    private val near = mutableMapOf<Pair<String, Long>, MutableList<Entry>>()
    private val byUid = mutableMapOf<String, Entry>()
    private val phones = rows.sortedWith(compareBy<PhoneRow> { it.calendar != target }.thenBy { it.calendar }.thenBy { it.id })
    private val changed = hashSetOf<String>()
    private var duplicates = 0
    private val cache = java.util.IdentityHashMap<Entry, String>()
    private fun hash(item: Entry) = cache.getOrPut(item) { item.fingerprint() }

    private fun index(event: Entry) {
        existing[hash(event)] = event.uid
        byUid[event.uid] = event
        near.getOrPut(event.subject() to (event.start / WINDOW)) { mutableListOf() }.add(event)
    }

    private fun similar(row: Entry): Entry? {
        val bucket = row.start / WINDOW
        for (i in bucket - 1..bucket + 1) {
            near[row.subject() to i]?.firstOrNull {
                it.allDay == row.allDay && abs(it.start - row.start) <= WINDOW
            }?.let { return it }
        }
        return null
    }

    private fun problem(row: PhoneRow, reason: String, offer: Boolean = true) {
        val id = row.key()
        val entry = row.event
        val details = listOfNotNull(
            entry.location.takeIf { it.isNotBlank() }?.take(60),
            if (entry.end > entry.start && !entry.allDay) "时长 ${(entry.end-entry.start)/60_000} 分钟" else null,
            if (entry.rule.isNotEmpty()) "重复日程" else null,
            if (entry.alarms.isNotEmpty()) "提前 ${entry.alarms.joinToString("/")} 分钟提醒" else null
        ).joinToString(" · ")
        val other = byUid[links[id]?.uid ?: entry.uid] ?: similar(entry)
        val differences = if (offer && other != null) buildList {
            if (other.title != entry.title) add("另一条 · " + other.title.take(60))
            if (other.start != entry.start || other.end != entry.end) {
                val duration = (other.end - other.start) / 60_000
                add("另一条 · ${other.whenLabel()} · ${duration} 分钟")
            }
            if (other.location != entry.location) add("另一条地点 · " + other.location.take(60).ifBlank { "未填" })
            if (other.notes != entry.notes) {
                add("本机备注 · " + entry.notes.take(80).ifBlank { "未填" })
                add("另一条备注 · " + other.notes.take(80).ifBlank { "未填" })
            }
            if (other.alarms != entry.alarms) add("另一条提醒 · " +
                if (other.alarms.isEmpty()) "无" else "提前 ${other.alarms.joinToString("/")} 分钟")
            if (other.rule != entry.rule || other.overrides != entry.overrides) add("两条日程的重复规则或例外不同")
        } else emptyList()
        review += ReviewItem(id, entry.title.ifBlank { "无标题日程" }, entry.whenLabel(),
            (listOf(reason, details) + differences).filter { it.isNotEmpty() }.joinToString("\n"), offer)
        if (offer) {
            val newUid = digest(id + hash(row.event)) + "@copy.qili"
            options[id] = Write(row, row.event.copy(uid = newUid))
        }
    }

    private fun consider(row: PhoneRow) {
        val cur = row.event
        val mine = row.calendar == target
        val old = links[row.key()]
        val uid = old?.uid ?: cur.uid
        val saved = cloud[uid]
        if (mine) {
            if (uid in targets) {
                problem(row, "本机存在相同编号，已保护第一条记录。", false)
                return
            }
            targets[uid] = row
        }
        fun pause(why: String, offer: Boolean = true) {
            if (mine) blocked += uid
            problem(row, why, offer)
        }
        if (cur.cancelled) {
            if (mine) blocked += uid
            return
        }
        if (old != null && old.phone == hash(cur)) {
            // A stable source never overwrites later edits made on the web or another device.
            if (saved != null && old.etag != saved.item.etag && hash(cur) == hash(saved.event))
                aliases[row.key()] = row to uid
            return
        }
        if (saved != null && hash(cur) == hash(saved.event)) {
            aliases[row.key()] = row to uid
            if (!mine) duplicates++
            return
        }
        if (old != null) {
            if (saved == null) return pause("云端记录已移除或无法读取，不会自动重新上传。")
            if (old.etag != saved.item.etag || uid in changed) return pause("两边都发生了修改，云端版本已保留。")
            if (!mine && uid != cur.uid && !uid.endsWith("@copy.qili"))
                return pause("曾与另一来源重合，现在内容有变化。")
            if (!mine && uid in blocked) return pause("栖历日历中有待处理的修改。")
            uploads += Write(row, cur.copy(uid = uid), saved.item)
            changed += uid
            index(cur.copy(uid = uid))
            return
        }
        if (uid in byUid && hash(byUid.getValue(uid)) != hash(cur))
            return pause("日程编号相同，内容有差异。")
        val exact = existing[hash(cur)]
        if (exact != null) {
            duplicates++
            aliases[row.key()] = row to exact
            if (mine && exact != uid && exact !in targets) {
                targets.remove(uid)
                targets[exact] = row
            }
            return
        }
        val match = similar(cur)
        if (match != null) return pause("与同名日程时间相近，请核对差异。")
        uploads += Write(row, cur)
        changed += uid
        index(cur)
    }

    val stamp: String
    val preview: Preview
    init {
        for (item in remote) {
            val event = try { Ical.read(item.ics) } catch (_: Exception) {
                review += ReviewItem(digest(item.path), "云端日程", "", "暂不支持此时间格式或重复规则，原件仍在云端。", false)
                continue
            }
            if (cloud.put(event.uid, Cloud(item, event)) != null)
                throw SyncFailure("云端返回了重复编号，请先检查日历数据")
            if (event.cancelled) blocked += event.uid else index(event)
        }
        phones.forEach(::consider)
        val restores = cloud.count { (uid, item) ->
            val row = targets[uid]
            uid !in blocked && uid !in changed && (row == null ||
                hash(row.event) != hash(item.event) && links[row.key()]?.etag != item.item.etag)
        }
        preview = Preview(rows.size, uploads.size, duplicates,
            restores + uploads.count { it.row.calendar != target }, review)
        stamp = digest(buildString {
            append(target)
            for (row in phones) append('|').append(row.key()).append(hash(row.event))
            remote.sortedBy { it.path }.forEach { append('|').append(it.path).append(':').append(it.etag) }
            review.forEach { append('|').append(it.id) }
            uploads.forEach { append('|').append(it.row.key()).append(it.event.uid) }
        })
    }

    private fun conversionReason(event: Entry, error: Exception): String {
        val text = listOf(event.title, event.location, event.notes, event.uid)
        return when {
            event.allDay && (event.start % DAY != 0L || event.end % DAY != 0L || event.end <= event.start) ->
                "全天日程时间未对齐整天"
            event.end < event.start -> "结束时间早于开始时间"
            text.any { s -> s.any { it.code < 32 && it != '\n' && it != '\r' && it != '\t' } } ->
                "包含不支持的控制字符"
            error is java.time.DateTimeException -> "时区或日期格式无法识别（${event.zone.take(32)}）"
            event.exdates.isNotBlank() || event.rdates.isNotBlank() -> "例外/附加日期格式无法识别"
            event.rule.isNotBlank() -> "重复规则无法识别"
            else -> "格式校验未通过（${error.javaClass.simpleName}）"
        }
    }

    fun apply(
        copies: Set<String>,
        put: (String?, String?, String) -> Remote,
        save: (PhoneRow?, Entry) -> PhoneRow,
        checkpoint: (String, Link) -> Unit
    ): Result {
        if (!options.keys.containsAll(copies)) throw SyncFailure("预览已变化，请重新预览")
        var sent = 0
        var received = 0
        val skipped = mutableListOf<String>()
        val skippedUids = hashSetOf<String>()
        val writes = uploads + copies.map { options.getValue(it) }
        fun bind(row: PhoneRow, item: Cloud) {
            checkpoint(row.key(), Link(item.event.uid, hash(row.event), item.item.etag))
        }
        for ((row, event, prior) in writes) {
            val already = cloud[event.uid]
            if (prior == null && already != null && hash(already.event) != hash(event))
                throw SyncFailure("副本已被修改，请刷新后核对")
            val fresh = if (prior == null && already != null) already else {
                val ics = try {
                    Ical.write(event, prior?.ics).also { Ical.read(it) }
                } catch (e: Exception) {
                    val label = event.title.ifBlank { "无标题日程" }.take(30)
                    skipped += "「$label」(${event.whenLabel()}) · ${conversionReason(event, e)}"
                    skippedUids += event.uid
                    continue
                }
                val result = try {
                    put(prior?.path, prior?.etag, ics)
                } catch (e: SyncFailure) {
                    if (!e.perEvent) throw e
                    val label = event.title.ifBlank { "无标题日程" }.take(30)
                    skipped += "「$label」(${event.whenLabel()}) · ${e.message ?: "服务器拒收"}"
                    skippedUids += event.uid
                    continue
                }
                sent++
                Cloud(result, event).also { cloud[event.uid] = it }
            }
            if (row.calendar == target && row.key() in copies) {
                // Preserve a conflicting phone edit as a new cloud resource before restoring
                // the authoritative version over the original. Never edit a source calendar.
                val original = links[row.key()]?.uid ?: row.event.uid
                if (original in cloud) {
                    blocked.remove(original)
                    targets[original] = row
                    continue
                }
                targets.remove(original)
                targets[event.uid] = row
            }
            bind(row, fresh)
        }
        aliases.values.forEach { (row, uid) -> cloud[uid]?.let { bind(row, it) } }
        for ((uid, item) in cloud) {
            if (uid in blocked || uid in skippedUids || item.event.cancelled) continue
            val row = targets[uid]
            if (row != null) {
                val old = links[row.key()]
                if (hash(row.event) == hash(item.event) ||
                    (old?.phone == hash(row.event) && old.etag == item.item.etag)) continue
            }
            val updated = save(row, item.event)
            bind(updated, item)
            received++
        }
        val pending = review.size - copies.size + skipped.size
        val summary = buildString {
            append("上传 $sent 条 · 恢复或更新 $received 条 · 跳过重复 $duplicates 条")
            if (skipped.isNotEmpty()) append(" · 无法转换 ${skipped.size} 条")
        }
        val warning = if (skipped.isEmpty()) "" else buildString {
            append("${skipped.size} 条日程无法转换，已保留原件并继续同步其余日程：\n")
            skipped.take(3).forEachIndexed { i, line ->
                if (i > 0) append('\n')
                append(line)
            }
            if (skipped.size > 3) append("\n另有 ${skipped.size - 3} 条未显示")
        }
        return Result(summary, pending, warning)
    }
    companion object {
        private const val WINDOW = 15L * 60 * 1000
        private const val DAY = 86_400_000L
    }
}
