package com.qili.caldav

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncPlanTest {
    private val target = 99L
    private val start = Instant.parse("2024-01-01T09:14:00Z").toEpochMilli()
    private val event = Entry("one@qili", "早茶", start, start + 3_600_000, alarms = listOf(15))

    /** No network or Android provider. A fresh plan sees only committed state. */
    private inner class Fake {
        val phone = linkedMapOf<Long, PhoneRow>()
        val server = linkedMapOf<String, Remote>()
        val links = mutableMapOf<String, Link>()
        var puts = 0
        var saves = 0
        private var version = 0
        private var nextId = 100L

        fun remote(entry: Entry) = store(entry.uid, Ical.write(entry))

        private fun store(uid: String, ics: String): Remote {
            val item = Remote("/personal/$uid.ics", "\"v${++version}\"", ics)
            server[uid] = item
            return item
        }

        fun cloud() = server.values.map { Ical.read(it.ics) }
        fun targets() = phone.values.filter { it.calendar == target }
        fun plan() = SyncPlan(target, phone.values.toList(), server.values.toList(), links.toMap())

        fun run(plan: SyncPlan = this.plan(), copies: Set<String> = emptySet()) = plan.apply(
            copies,
            put = { path, etag, ics ->
                val uid = Ical.read(ics).uid
                val old = server[uid]
                if (old?.path != path || old?.etag != etag) throw SyncFailure("条件写入失败")
                puts++
                store(uid, ics)
            },
            save = { old, entry ->
                if (old != null) {
                    assertEquals("原始日历必须保持只读", target, old.calendar)
                    assertEquals("不能覆盖更新的本机版本", old, phone[old.id])
                }
                saves++
                val id = old?.id ?: nextId++
                PhoneRow(id, target, entry).also { phone[id] = it }
            },
            checkpoint = { id, link -> links[id] = link }
        )

        fun assertIdle() {
            val before = puts to saves
            val next = plan()
            assertEquals(0, next.preview.uploads)
            assertEquals(0, next.preview.restores)
            assertEquals(0, run(next).pending)
            assertEquals(before, puts to saves)
        }
    }

    @Test fun newPhoneRestoresHistoryAndFutureSeriesWithoutEchoingThem() {
        val f = Fake()
        val future = Instant.parse("2034-01-01T09:00:00Z").toEpochMilli()
        val series = event.copy(uid = "future", start = future, end = future + 3_600_000,
            rule = "FREQ=DAILY;COUNT=3")
        val change = series.copy(rule = "", originalStart = future + 86_400_000L,
            start = future + 90_000_000L, end = future + 93_600_000L, title = "改期")
        val expected = listOf(event, series.copy(overrides = listOf(change)))
        expected.forEach { f.remote(it) }
        val first = f.plan()
        assertEquals(2, first.preview.restores)
        assertTrue(f.phone.isEmpty())
        f.run(first)
        assertEquals(expected.toSet(), f.targets().map { it.event }.toSet())
        assertEquals(0, f.puts)
        f.assertIdle()
    }

    @Test fun identicalContentAcrossDifferentUidsIsLinkedWithoutMutatingTheSources() {
        val f = Fake()
        val local = PhoneRow(1, 10, event.copy(uid = "local"))
        val google = PhoneRow(2, 20, event.copy(uid = "google"))
        f.phone[1L] = local
        f.phone[2L] = google
        val first = f.plan()
        assertEquals(1, first.preview.uploads)
        assertEquals(1, first.preview.restores)
        assertEquals(1, first.preview.duplicates)
        f.run(first)
        assertEquals(1, f.puts)
        assertEquals(1, f.cloud().size)
        assertEquals(f.links.getValue(local.key()).uid, f.links.getValue(google.key()).uid)
        assertEquals(local, f.phone[1L])
        assertEquals(google, f.phone[2L])
        f.assertIdle()

        // If a distinct, identical source changes later, it cannot take ownership.
        f.phone[2L] = google.copy(event = google.event.copy(notes = "另一份安排"))
        assertEquals(1, f.run().pending)
        assertEquals(local.event, f.cloud().single())
    }

    @Test fun existingCloudCopyWinsEvenWhenSourceAssignedAnotherUid() {
        val f = Fake()
        f.remote(event)
        f.phone[1L] = PhoneRow(1, 10, event.copy(uid = "phone-id"))
        assertEquals(1, f.plan().preview.duplicates)
        f.run()
        assertEquals(0, f.puts)
        assertEquals(event, f.targets().single().event)
        f.assertIdle()
    }

    @Test fun reviewIncludesBoundaryAcrossTimeBucketsAndNeverSilentlyMergesAlarms() {
        val f = Fake()
        val cloud = event.copy(title = "Team lunch")
        f.remote(cloud)
        val near = cloud.copy(uid = "near", title = "  TEAM   lunch ",
            start = cloud.start + 900_000, end = cloud.end + 900_000)
        f.phone[1L] = PhoneRow(1, 10, near)
        f.phone[2L] = PhoneRow(2, 10, cloud.copy(uid = "alarm", alarms = listOf(60)))
        val out = near.copy(uid = "far", start = cloud.start - 960_000, end = cloud.end - 960_000)
        f.phone[3L] = PhoneRow(3, 10, out)
        val plan = f.plan()
        assertEquals(1, plan.preview.uploads)
        assertEquals(0, plan.preview.duplicates)
        assertEquals(2, plan.preview.review.size)
        assertTrue(plan.preview.review.all { it.canCopy })
        assertThrows(SyncFailure::class.java) { f.run(plan, setOf("stale")) }
        assertEquals(0 to 0, f.puts to f.saves)
        assertEquals(2, f.run(plan).pending)
        assertEquals(setOf(cloud, out), f.cloud().toSet())
    }

    @Test fun simultaneousEditsWaitForExplicitCopyAndKeepBothVersions() {
        val f = Fake()
        f.remote(event)
        f.run()
        val row = f.targets().single()
        val phoneEdit = row.copy(event = row.event.copy(notes = "手机修改"))
        f.phone[row.id] = phoneEdit
        val webEdit = event.copy(notes = "网页修改")
        f.remote(webEdit)
        val plan = f.plan()
        val conflict = plan.preview.review.single()
        assertTrue(conflict.canCopy)
        assertEquals(1, f.run(plan).pending)
        assertEquals(webEdit, f.cloud().single())
        assertEquals(phoneEdit, f.targets().single())
        assertEquals(0, f.puts)
        assertEquals(0, f.run(copies = setOf(conflict.id)).pending)
        assertEquals(1, f.puts)
        val copy = f.cloud().single { it.uid != event.uid }
        assertEquals(phoneEdit.event.copy(uid = copy.uid), copy)
        assertEquals(webEdit, f.phone.getValue(row.id).event)
        assertEquals(setOf(webEdit, copy), f.targets().map { it.event }.toSet())
        f.assertIdle()
    }

    @Test fun disappearingRowsNeverPropagateDeletionOrResurrectCloudTombstones() {
        val f = Fake()
        f.remote(event)
        f.run()
        val original = f.server.toMap()
        f.phone.clear()
        f.run()
        assertEquals(original, f.server)
        assertEquals(event, f.targets().single().event)
        f.server.clear()
        f.run()
        assertTrue(f.server.isEmpty())
        val local = f.targets().single()
        assertEquals(event, local.event)
        f.phone[local.id] = local.copy(event = event.copy(location = "杭州"))
        assertEquals(1, f.run().pending)
        assertTrue(f.server.isEmpty())
        assertEquals(0, f.puts)
    }

    @Test fun sourceEditsUpdateCloudButLaterWebChangesOnlyUpdateTheTarget() {
        val f = Fake()
        val source = PhoneRow(1, 12, event)
        f.phone[1L] = source
        f.run()
        val changed = source.copy(event = event.copy(title = "手机改期"))
        f.phone[1L] = changed
        f.run()
        assertEquals(2, f.puts)
        assertEquals(changed.event, f.cloud().single())
        assertEquals(changed.event, f.targets().single().event)
        val webEdit = changed.event.copy(location = "茶馆")
        f.remote(webEdit)
        f.run()
        assertEquals(changed, f.phone[1L])
        assertEquals(webEdit, f.targets().single().event)
        f.assertIdle()

        val conflict = changed.copy(event = changed.event.copy(location = "咖啡厅"))
        f.phone[1L] = conflict
        val review = f.plan().preview.review.single()
        assertTrue(review.canCopy)
        assertEquals(1, f.run().pending)
        f.run(copies = setOf(review.id))
        assertEquals(conflict, f.phone[1L])
        assertEquals(setOf("茶馆", "咖啡厅"), f.cloud().map { it.location }.toSet())
        f.assertIdle()
    }

    @Test fun changedRemoteBetweenPreviewAndUploadRejectsStaleEtagWithoutAdvancingBaseline() {
        val f = Fake()
        f.remote(event)
        f.run()
        val row = f.targets().single()
        val before = f.plan().stamp
        f.phone[row.id] = row.copy(event = event.copy(title = "出发"))
        val plan = f.plan()
        assertNotEquals(before, plan.stamp)
        val links = f.links.toMap()
        val latest = event.copy(notes = "临时改期")
        f.remote(latest)
        assertNotEquals(plan.stamp, f.plan().stamp)
        assertThrows(SyncFailure::class.java) { f.run(plan) }
        assertEquals(links, f.links)
        assertEquals(latest, f.cloud().single())
        assertEquals("出发", f.targets().single().event.title)
        assertEquals(1, f.plan().preview.review.size)
    }

    @Test fun metadataOnlyChangesAdvanceEtagWithoutOverwritingThePhone() {
        val f = Fake()
        f.remote(event)
        f.run()
        val row = f.targets().single()
        val current = f.remote(event)
        f.assertIdle()
        assertEquals(current.etag, f.links.getValue(row.key()).etag)
        val edit = event.copy(location = "车站")
        f.phone[row.id] = row.copy(event = edit)
        assertEquals(0, f.run().pending)
        assertEquals(edit, f.cloud().single())
        assertEquals(1, f.puts)
        f.assertIdle()
    }

    @Test fun unconvertiblePhoneEventIsSkippedWithDetailsWhileValidEventsSync() {
        val f = Fake()
        val bad = event.copy(uid = "bad@qili", title = "异常时区", zone = "Invalid/Zone")
        val good = event.copy(uid = "good@qili", title = "正常日程", start = start + 7_200_000, end = start + 10_800_000)
        f.phone[1L] = PhoneRow(1, 10, bad)
        f.phone[2L] = PhoneRow(2, 10, good)
        val result = f.run()
        assertEquals(1, f.puts)
        assertEquals(listOf(good), f.cloud())
        assertEquals(1, result.pending)
        assertTrue(result.summary.contains("无法转换 1 条"))
        assertTrue(result.warning.contains("异常时区"))
        assertTrue(result.warning.contains("时区或日期格式无法识别"))
    }

    @Test fun serverPerEventRejectionIsSkippedWhileValidEventsUploadAndFatalErrorStops() {
        val f = Fake()
        val rejected = event.copy(uid = "rejected@qili", title = "被拒日程")
        val ok = event.copy(uid = "ok@qili", title = "正常日程", start = start + 7_200_000, end = start + 10_800_000)
        f.phone[1L] = PhoneRow(1, 10, rejected)
        f.phone[2L] = PhoneRow(2, 10, ok)
        val result = f.plan().apply(
            emptySet(),
            put = { _, _, ics ->
                val uid = Ical.read(ics).uid
                if (uid == rejected.uid) throw SyncFailure("服务器拒绝了该日程格式（400）", perEvent = true)
                f.puts++
                Remote("/personal/$uid.ics", "\"v1\"", ics)
            },
            save = { old, entry -> PhoneRow(old?.id ?: 100L, target, entry) },
            checkpoint = { id, link -> f.links[id] = link }
        )
        assertEquals(1, f.puts)
        assertEquals(1, result.pending)
        assertTrue(result.warning.contains("被拒日程"))
        assertTrue(result.warning.contains("400"))

        val f2 = Fake()
        f2.phone[1L] = PhoneRow(1, 10, ok)
        assertThrows(SyncFailure::class.java) {
            f2.plan().apply(
                emptySet(),
                put = { _, _, _ -> throw SyncFailure("设备授权无效，请重新登录") },
                save = { old, entry -> PhoneRow(old?.id ?: 100L, target, entry) },
                checkpoint = { _, _ -> }
            )
        }
    }
}
