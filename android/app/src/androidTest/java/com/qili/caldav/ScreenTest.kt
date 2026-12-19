package com.qili.caldav

import android.graphics.Bitmap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File

class ScreenTest {
    @get:Rule val compose = createComposeRule()

    private class Demo : UiActions {
        var state by mutableStateOf(UiState())
        var chosen = emptySet<Long>()
        var copied = emptySet<String>()

        override fun login(server: String, username: String, password: String) {
            state = UiState(server = server, username = username)
        }

        override fun grant() {
            state = state.copy(
                permission = true, lastSync = System.currentTimeMillis(),
                summary = "已恢复 36 条日程，跳过 2 条重复日程",
                sources = listOf(
                    Source(8, "我的日历", "此设备", true),
                    Source(9, "工作", "demo@example.com", false),
                ),
            )
        }

        override fun automatic(enabled: Boolean) { state = state.copy(auto = enabled) }
        override fun preview(ids: Set<Long>) {
            chosen = ids
            state = state.copy(preview = Preview(42, 35, 5, 1, listOf(
                ReviewItem("a", "周会", "12 月 16 日  10:00", "标题和时间相同，地点不同。", true),
            )))
        }

        override fun applyMigration(copies: Set<String>) {
            copied = copies
            state = state.copy(selected = chosen, preview = null)
        }

        override fun logout() { state = UiState() }
        override fun cancelPreview() { state = state.copy(preview = null) }
        override fun sync() = Unit
        override fun refresh() = Unit
        override fun settings() = Unit
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.waitForIdleSync()
        val folder = File(instrumentation.targetContext.getExternalFilesDir(null), "screens")
        folder.mkdirs()
        val image = requireNotNull(instrumentation.uiAutomation.takeScreenshot())
        File(folder, "$name.png").outputStream().use { assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        image.recycle()
    }

    @Test fun documentsCanBeReadBeforeSignIn() {
        val demo = Demo()
        compose.setContent { QiliScreen(demo.state, demo) }
        for (entry in listOf("检查更新", "关于应用", "开放源代码许可", "隐私政策")) {
            compose.onNodeWithText(entry).performScrollTo().assertIsDisplayed()
        }
        capture("app-info")
        compose.onNodeWithText("隐私政策").performClick()
        fun waitFor(text: String) {
            try {
                compose.waitUntil(10000) {
                    compose.waitForIdle()
                    compose.onAllNodesWithText(text, substring = true, useUnmergedTree = true)
                        .fetchSemanticsNodes().isNotEmpty()
                }
            } catch (e: ComposeTimeoutException) {
                capture("document-timeout")
                throw AssertionError("Missing $text in " + compose.onAllNodes(isRoot(), useUnmergedTree = true).printToString(), e)
            }
        }
        waitFor("1. 信息与用途")
        capture("privacy")
        compose.onNodeWithText("7. 政策变更与联系", useUnmergedTree = true).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("返回").performClick()
        compose.onNodeWithText("开放源代码许可").performScrollTo().performClick()
        waitFor("AndroidX · Jetpack Compose")
        capture("licenses")
        compose.onNodeWithText("AndroidX · Jetpack Compose · Material 3").performClick()
        waitFor("TERMS AND CONDITIONS")
        compose.onNodeWithText("返回").performClick()
        compose.onNodeWithText("OkHttp · Okio").assertExists()
        compose.onNodeWithText("返回").performClick()
        compose.onNodeWithText("登录栖历").assertIsNotEnabled()
    }

    @Test fun loginRestoreAndApproveOneCopy() {
        val demo = Demo()
        compose.setContent { QiliScreen(demo.state, demo) }
        capture("signin")
        compose.onNodeWithText("网页密码或设备密码").assertExists()
        compose.onNodeWithText("改用设备密码").assertDoesNotExist()
        compose.onNodeWithText("改用网页密码").assertDoesNotExist()
        compose.onNodeWithText("登录栖历").assertIsNotEnabled()
        compose.onNodeWithTag("server").performTextInput("calendar.example.com")
        compose.onNodeWithTag("username").performTextInput("青禾")
        compose.onNodeWithTag("password").performTextInput("synthetic")
        compose.onNodeWithTag("password").performImeAction()
        compose.onNodeWithText("允许访问并恢复").performScrollTo().performClick()
        compose.runOnIdle { assertEquals("https://calendar.example.com", demo.state.server) }
        capture("dashboard")
        compose.onNodeWithText("后台自动同步").performScrollTo().performClick()
        compose.runOnIdle { assertTrue(!demo.state.auto) }
        compose.onNodeWithText("迁移本机日程").performScrollTo().performClick()
        compose.onNodeWithText("预览同步结果").assertIsNotEnabled()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("我的日历"))
        compose.onNodeWithText("我的日历").assertIsOff().performClick()
        capture("sources")
        compose.onNodeWithText("预览同步结果").performClick()
        compose.runOnIdle { assertEquals(setOf(8L), demo.chosen) }
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("周会"))
        compose.onNodeWithText("周会").assertIsOff().performClick()
        capture("review")
        compose.onNodeWithText("确认同步并另存 1 条").performClick()
        compose.runOnIdle { assertEquals(setOf("a"), demo.copied) }
        compose.onNodeWithText("退出登录").performScrollTo().performClick()
        compose.onNodeWithText("取消").performClick()
        compose.onNodeWithText("立即同步").assertExists()
    }

    @Test fun devicePasswordUsesTheSameLoginForm() {
        val demo = Demo()
        compose.setContent { QiliScreen(demo.state, demo) }
        compose.onNodeWithTag("server").performTextInput("calendar.example.com")
        compose.onNodeWithTag("username").performTextInput("青禾")
        compose.onNodeWithTag("password").performTextInput("f".repeat(32))
        compose.onNodeWithTag("password").performImeAction()
        compose.onNodeWithText("允许访问并恢复").assertExists()
        compose.runOnIdle { assertEquals("青禾", demo.state.username) }
    }

    @OptIn(ExperimentalTestApi::class)
    @Test fun largeTextInDarkLandscapeKeepsSelectionsWhenGoingBack() {
        val demo = Demo()
        demo.login("https://calendar.example.com", "青禾", "")
        demo.grant()
        demo.state = demo.state.copy(selected = setOf(8L), pending = 1)
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(960.dp, 560.dp))) {
                DeviceConfigurationOverride(DeviceConfigurationOverride.DarkMode(true)) {
                    DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(1.25f)) {
                        QiliScreen(demo.state, demo)
                    }
                }
            }
        }
        capture("dashboard-wide-dark")
        compose.onNodeWithText("迁移本机日程").performScrollTo().performClick()
        compose.onNodeWithText("预览同步结果").performClick()
        capture("review-wide-dark")
        compose.onNodeWithContentDescription("返回").performClick()
        compose.onNodeWithText("我的日历").assertIsOn()
        compose.runOnIdle { assertTrue(demo.copied.isEmpty()) }
    }

    @Test fun unavailableSourcesCanBeClearedAfterReview() {
        val demo = Demo()
        demo.login("https://calendar.example.com", "青禾", "")
        demo.grant()
        demo.state = demo.state.copy(sources = emptyList(), missingSources = true)
        compose.setContent { QiliScreen(demo.state, demo) }
        compose.onNodeWithText("迁移本机日程").performScrollTo().performClick()
        compose.onNodeWithText("预览同步结果").assertIsEnabled().performClick()
        compose.onNodeWithText("确认停用来源并同步").performClick()
        compose.runOnIdle {
            assertTrue(demo.chosen.isEmpty() && demo.copied.isEmpty())
            assertEquals(null, demo.state.preview)
        }
    }
}
