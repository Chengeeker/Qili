package com.qili.caldav

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val UiState.hasSources get() = selected.isNotEmpty() || missingSources

@Composable
fun QiliScreen(state: UiState, actions: UiActions) {
    QiliTheme {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surfaceContainerLow,
            contentColor = MaterialTheme.colorScheme.onSurface) {
            BoxWithConstraints(
                Modifier.safeDrawingPadding().imePadding().padding(horizontal = 16.dp),
                contentAlignment = Alignment.Center,
            ) {
                val wide = maxWidth >= 808.dp && maxWidth > maxHeight
                Box(Modifier.widthIn(max = if (wide) 1040.dp else 540.dp).fillMaxSize()) {
                    if (state.connected) {
                        key(state.server, state.username) { Connected(state, actions, wide) }
                    } else {
                        Login(state, actions, wide)
                    }
                }
            }
        }
    }
}

@Composable
private fun Connected(state: UiState, actions: UiActions, wide: Boolean) {
    var logout by rememberSaveable { mutableStateOf(false) }
    var picking by rememberSaveable { mutableStateOf(false) }
    var selection by rememberSaveable { mutableStateOf(longArrayOf()) }
    val preview = state.preview
    val goBack = {
        if (preview == null) picking = false
        else {
            picking = true
            actions.cancelPreview()
        }
    }
    val migrating = state.permission && (picking || preview != null)
    BackHandler(enabled = migrating) { if (state.busy.isEmpty()) goBack() }
    when {
        !state.permission -> Welcome(wide, "栖历  Qili", "准备恢复个人日历") {
            Heading("允许访问系统日历")
            Note("授权后，栖历会把云端日程恢复到「栖历 · 个人日历」。其他日历需要你选择并确认后才会上传。")
            Feedback(state)
            PrimaryAction("允许访问并恢复", state.busy.isEmpty(), actions::grant)
            TextButton(onClick = actions::settings, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                Text("前往系统设置")
            }
            AccountRow(state) { logout = true }
            ApplicationSettings()
        }
        preview != null -> Review(wide, state, preview, selection.isEmpty(), goBack) { copies ->
            picking = false
            actions.applyMigration(copies)
        }
        picking -> Sources(wide, state, selection.toSet(), goBack, actions) {
            selection = it.toLongArray()
        }
        else -> Home(wide, state, actions, logout = { logout = true }) {
            selection = state.selected.toLongArray()
            picking = true
        }
    }
    if (logout) {
        AlertDialog(
            onDismissRequest = { logout = false },
            title = { Text("退出栖历？") },
            text = { Text("此设备将停止同步。云端和手机上的日程都会保留，切换账号后旧日历仍会显示。需要撤销设备密码时，请在网页「手机同步」中操作。") },
            confirmButton = {
                TextButton(onClick = { logout = false; actions.logout() }, enabled = state.busy.isEmpty()) {
                    Text("退出登录", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { logout = false }) { Text("取消") } },
        )
    }
}

@Composable
private fun Login(state: UiState, actions: UiActions, wide: Boolean) {
    var server by rememberSaveable(state.server) { mutableStateOf(state.server) }
    var username by rememberSaveable { mutableStateOf("") }
    // Keep the password out of saved instance state.
    var password by remember { mutableStateOf("") }
    var visible by remember { mutableStateOf(false) }
    val ready = state.busy.isEmpty()
    val canSubmit = ready && server.isNotBlank() && username.isNotBlank() && password.isNotEmpty()
    val focus = LocalFocusManager.current
    val submit = {
        if (canSubmit) {
            focus.clearFocus()
            visible = false
            val host = server.trim()
            actions.login(if ("://" in host) host else "https://" + host, username.trim(), password)
        }
    }

    Welcome(wide, "栖历  Qili", "日程迁移与同步") {
        Heading("登录")
        Note("直接用网页密码登录，或填写「手机同步」里生成的设备密码。")
        OutlinedTextField(
            value = server, onValueChange = { server = it }, enabled = ready,
            modifier = Modifier.fillMaxWidth().testTag("server"), singleLine = true,
            label = { Text("服务器地址") }, placeholder = { Text("https://calendar.example.com") },
            leadingIcon = { Icon(Icons.Outlined.Language, null) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
        )
        OutlinedTextField(
            value = username, onValueChange = { username = it }, enabled = ready,
            modifier = Modifier.fillMaxWidth().testTag("username"), singleLine = true,
            label = { Text("用户名") }, leadingIcon = { Icon(Icons.Outlined.Person, null) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
        )
        OutlinedTextField(
            value = password, onValueChange = { password = it }, enabled = ready,
            modifier = Modifier.fillMaxWidth().testTag("password"), singleLine = true,
            label = { Text("网页密码或设备密码") },
            leadingIcon = { Icon(Icons.Outlined.Lock, null) },
            trailingIcon = {
                IconButton(enabled = ready, onClick = { visible = !visible }) {
                    Icon(if (visible) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                        if (visible) "隐藏密码" else "显示密码")
                }
            },
            visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
        )
        Feedback(state)
        PrimaryAction("登录栖历", canSubmit, submit)
        ApplicationSettings()
    }
}

@Composable
private fun Welcome(
    wide: Boolean, title: String, subtitle: String,
    form: @Composable ColumnScope.() -> Unit,
) {
    val scroll = rememberScrollState()
    if (wide) {
        Row(Modifier.fillMaxSize().padding(vertical = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(32.dp), verticalAlignment = Alignment.CenterVertically) {
            Landscape(title, subtitle, Modifier.weight(1f).fillMaxHeight())
            Column(Modifier.weight(1f).verticalScroll(scroll).padding(end = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp), content = form)
        }
    } else {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val compact = maxHeight < 640.dp
            Column(
                Modifier.fillMaxSize().verticalScroll(scroll).padding(vertical = if (compact) 8.dp else 16.dp),
                verticalArrangement = Arrangement.spacedBy(if (compact) 8.dp else 16.dp, Alignment.CenterVertically),
            ) {
                Landscape(title, subtitle, Modifier.fillMaxWidth(), compact)
                Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(if (compact) 8.dp else 12.dp), content = form)
            }
        }
    }
}

@Composable
private fun Landscape(title: String, subtitle: String, modifier: Modifier, compact: Boolean = false) {
    Surface(modifier.heightIn(min = if (compact) 126.dp else 168.dp), shape = MaterialTheme.shapes.extraLarge, color = PhotoShade) {
        Box(contentAlignment = Alignment.BottomStart) {
            Image(painterResource(R.drawable.dawn), null, Modifier.matchParentSize(),
                alignment = Alignment.CenterStart, contentScale = ContentScale.Crop)
            // Shade follows the caption height, including wrapped and scaled text.
            Row(Modifier.fillMaxWidth().drawBehind {
                val fade = 64.dp.toPx()
                drawRect(Brush.verticalGradient(
                    0f to PhotoShade.copy(alpha = 0f),
                    fade / (size.height + fade) to PhotoShade.copy(alpha = .58f),
                    1f to PhotoShade.copy(alpha = .86f),
                    startY = -fade, endY = size.height,
                ), Offset(0f, -fade), Size(size.width, size.height + fade))
            }.padding(20.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Image(painterResource(R.drawable.qili), null, Modifier.size(48.dp))
                Column {
                    Text(title, color = PhotoInk, style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() })
                    Text(subtitle, color = PhotoInk, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}

@Composable
private fun Heading(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold,
        modifier = modifier.semantics { heading() })
}

@Composable
private fun Note(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun PrimaryAction(label: String, enabled: Boolean, action: () -> Unit) {
    Button(onClick = action, enabled = enabled, shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) {
        Text(label, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
    }
}

@Composable
private fun Feedback(state: UiState) {
    val busy = state.busy.isNotEmpty()
    if (!busy && state.error.isEmpty()) return
    val colors = MaterialTheme.colorScheme
    Surface(shape = MaterialTheme.shapes.medium, modifier = Modifier.fillMaxWidth().semantics {
        liveRegion = LiveRegionMode.Polite
    }, color = if (busy) colors.primaryContainer else colors.errorContainer) {
        Row(Modifier.padding(14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            else Icon(Icons.Outlined.ErrorOutline, "操作未完成")
            Text(if (busy) state.busy else state.error, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun Home(
    wide: Boolean, state: UiState, actions: UiActions,
    logout: () -> Unit, migrate: () -> Unit,
) {
    val scroll = rememberScrollState()
    val enabled = state.busy.isEmpty()
    val status = @Composable {
        val stamp = if (state.lastSync > 0) {
            val time = Instant.ofEpochMilli(state.lastSync).atZone(ZoneId.systemDefault())
            "上次同步  " + time.format(DateTimeFormatter.ofPattern("yyyy/MM/dd  HH:mm"))
        } else "尚未完成首次同步"
        Surface(shape = MaterialTheme.shapes.extraLarge) {
            Column {
                Landscape("栖历  Qili", stamp, Modifier.fillMaxWidth())
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    if (state.summary.isNotBlank()) {
                        Text(state.summary, style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                    }
                    Feedback(state)
                    PrimaryAction("立即同步", enabled, actions::sync)
                }
            }
        }
    }
    val settings = @Composable {
        Heading("同步设置", Modifier.padding(start = 4.dp))
        Surface(shape = MaterialTheme.shapes.large) {
            Column {
                Setting(Icons.Outlined.CloudSync, "后台自动同步",
                    if (state.auto) "日程变化后同步，约每小时再检查一次" else "仅手动同步",
                    Modifier.toggleable(state.auto, enabled = enabled, role = Role.Switch,
                        onValueChange = actions::automatic)) {
                    Switch(checked = state.auto, enabled = enabled, onCheckedChange = null)
                }
                val count = state.selected.size
                val hint = when {
                    state.missingSources -> "部分日历已更名或不可用，请重新选择"
                    state.pending > 0 -> "有 ${state.pending} 条日程待核对，打开预览处理"
                    count == 0 -> "选择要上传的日历，预览去重结果"
                    else -> "已选 $count 个日历，继续同步新增与修改"
                }
                Setting(Icons.Outlined.CalendarMonth, "迁移本机日程", hint,
                    Modifier.clickable(enabled = enabled, role = Role.Button, onClick = migrate),
                    attention = state.pending > 0 || state.missingSources) {
                    Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null)
                }
            }
        }
        Note("在系统日历中新建日程时，选择「栖历 · 个人日历」即可参与同步。为防误删，删除操作不会同步到另一端。",
            Modifier.padding(horizontal = 4.dp))
        AccountRow(state, logout)
        ApplicationSettings()
    }
    if (wide) {
        Row(Modifier.fillMaxSize().verticalScroll(scroll).padding(vertical = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(32.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { status() }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(16.dp)) { settings() }
        }
    } else {
        Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)) {
            status()
            settings()
        }
    }
}

@Composable
private fun ApplicationSettings() {
    val view = androidx.compose.ui.platform.LocalView.current
    val pulse: () -> Unit = { view.performHapticFeedback(android.view.HapticFeedbackConstants.KEYBOARD_TAP) }
    val info = dev.chengeeker.appinfo.rememberAppInfo(pulse)
    Surface(shape = MaterialTheme.shapes.large) {
        Column {
            listOf(
                Triple(Icons.Outlined.SystemUpdate, "检查更新", info.check),
                Triple(Icons.Outlined.Description, "开放源代码许可", info.licenses),
                Triple(Icons.Outlined.PrivacyTip, "隐私政策", info.privacy),
                Triple(Icons.Outlined.Info, "关于应用", info.about)
            ).forEach { (icon, label, action) ->
                Setting(icon, label, null, Modifier.clickable(role = Role.Button) { pulse(); action() }) {
                    Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null)
                }
            }
        }
    }
}

@Composable
private fun Setting(
    icon: ImageVector, title: String, detail: String?, modifier: Modifier = Modifier,
    attention: Boolean = false, trailing: @Composable () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Row(modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(icon, null, tint = if (attention) colors.tertiary else colors.primary)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            if (detail != null) Text(detail, style = MaterialTheme.typography.bodyMedium,
                color = if (attention) colors.tertiary else colors.onSurfaceVariant)
        }
        trailing()
    }
}

@Composable
private fun AccountRow(state: UiState, logout: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f)) {
            Text(state.username, style = MaterialTheme.typography.titleMedium)
            Note(state.server.removePrefix("https://").trimEnd('/'))
        }
        TextButton(onClick = logout, enabled = state.busy.isEmpty()) { Text("退出登录") }
    }
}

@Composable
private fun Sources(
    wide: Boolean, state: UiState, selection: Set<Long>, back: () -> Unit,
    actions: UiActions, select: (Set<Long>) -> Unit,
) {
    val sources = state.sources
    val current = selection.intersect(sources.map { it.id }.toSet())
    val hasWork = current.isNotEmpty() || state.hasSources || state.pending > 0
    Step(
        wide, state, "选择来源", back, "预览同步结果", {
            select(current)
            actions.preview(current)
        },
        enabled = hasWork, refresh = actions::refresh,
        intro = {
            val allSelected = sources.isNotEmpty() && current.size == sources.size
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Heading("已选择 ${current.size} 个日历", Modifier.weight(1f))
                if (sources.isNotEmpty()) {
                    TextButton(enabled = state.busy.isEmpty(), onClick = {
                        select(if (allSelected) emptySet() else sources.map { it.id }.toSet())
                    }) { Text(if (allSelected) "取消全选" else "全选") }
                }
            }
            Note("确认后，所选日历的日程和后续修改会上传到栖历。取消勾选可停止同步该来源。")
            if (state.hasSources && current.isEmpty()) {
                Note("确认后将停用所有外部来源，「栖历 · 个人日历」仍可同步。")
            } else if (sources.isNotEmpty()) {
                Note("原日程会保留。如果在系统日历中看到两份，核对后可隐藏原日历。")
            }
        },
    ) {
        if (sources.isEmpty()) {
            item { Note("未发现其他日历。请先确认系统日历中有可访问的账号，再点右上角刷新。", Modifier.padding(16.dp)) }
        }
        items(sources, key = { it.id }) { source ->
            val checked = source.id in current
            val origin = if (source.local) "本地日历" else "账号日历"
            Setting(if (source.local) Icons.Outlined.PhoneAndroid else Icons.Outlined.CalendarToday,
                source.displayName.ifBlank { "未命名日历" },
                if (source.account.isBlank() || source.account == source.name || source.account == source.displayName) origin else "$origin · ${source.account}",
                Modifier.toggleable(checked, enabled = state.busy.isEmpty(), role = Role.Checkbox) {
                    select(if (it) current + source.id else current - source.id)
                }) {
                Checkbox(checked, onCheckedChange = null, enabled = state.busy.isEmpty())
            }
        }
    }
}

private data class Metric(val label: String, val count: Int, val icon: ImageVector)

@Composable
private fun Review(
    wide: Boolean, state: UiState, plan: Preview, noSources: Boolean,
    back: () -> Unit, apply: (Set<String>) -> Unit,
) {
    var copies by rememberSaveable { mutableStateOf(emptyArray<String>()) }
    val selected = copies.toSet()
    val metrics = listOf(
        Metric("上传到栖历", plan.uploads, Icons.Outlined.CloudUpload),
        Metric("跳过重复", plan.duplicates, Icons.Outlined.Layers),
        Metric("恢复到手机", plan.restores, Icons.Outlined.CloudDownload),
    )
    val label = when {
        selected.isNotEmpty() -> "确认同步并另存 ${selected.size} 条"
        noSources && state.hasSources -> "确认停用来源并同步"
        else -> "确认同步"
    }
    Step(wide, state, "同步预览", back, label, { apply(selected) },
        intro = {
            Heading("已检查本机 ${plan.total} 条日程")
            metrics.forEach { metric ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Icon(metric.icon, null, tint = MaterialTheme.colorScheme.primary)
                    Text(metric.label, Modifier.weight(1f))
                    Text("${metric.count} 条", style = MaterialTheme.typography.titleMedium)
                }
            }
            if (noSources && state.hasSources) Note("将停止同步其他来源，已上传的日程会保留。")
            if (plan.review.isNotEmpty()) {
                Text("待核对  ${plan.review.size} 条", style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.tertiary, modifier = Modifier.semantics { heading() })
                Note(if (plan.review.any { it.canCopy }) "默认跳过。勾选后会另存为一条新日程，已有日程保持不变。"
                     else "这些日程暂时无法同步，原始记录会保留。")
            }
        },
    ) {
        if (plan.review.isEmpty()) {
            item {
                Setting(Icons.Outlined.CheckCircle, "没有待核对的日程", "确认后开始同步，保留手机原始日程。") {}
            }
        }
        items(plan.review) { item ->
            val checked = item.id in selected
            val choice = if (!item.canCopy) Modifier else Modifier.toggleable(checked,
                enabled = state.busy.isEmpty(), role = Role.Checkbox) {
                copies = (if (it) selected + item.id else selected - item.id).toTypedArray()
            }
            Row(choice.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(item.title.ifBlank { "无标题日程" }, style = MaterialTheme.typography.titleMedium)
                    if (item.whenText.isNotBlank()) Note(item.whenText)
                    Note(item.detail)
                }
                if (item.canCopy) {
                    Checkbox(checked, onCheckedChange = null, enabled = state.busy.isEmpty())
                } else {
                    Icon(Icons.Outlined.WarningAmber, "无法同步", tint = MaterialTheme.colorScheme.tertiary)
                }
            }
        }
    }
}

@Composable
private fun Step(
    wide: Boolean, state: UiState, title: String, back: () -> Unit,
    label: String, submit: () -> Unit, enabled: Boolean = true, refresh: (() -> Unit)? = null,
    intro: @Composable ColumnScope.() -> Unit, rows: LazyListScope.() -> Unit,
) {
    val ready = state.busy.isEmpty()
    val listState = rememberLazyListState()
    val summary = @Composable {
        Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp), content = intro)
    }
    val controls = @Composable {
        Column(Modifier.fillMaxWidth().padding(vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Feedback(state)
            PrimaryAction(label, ready && enabled, submit)
        }
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            IconButton(onClick = back, enabled = ready) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "返回") }
            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            if (refresh != null) {
                IconButton(onClick = refresh, enabled = ready) { Icon(Icons.Outlined.Refresh, "刷新日历") }
            }
        }
        if (wide) {
            Row(Modifier.fillMaxSize().padding(bottom = 16.dp), horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    summary()
                    controls()
                }
                Surface(Modifier.weight(1f), shape = MaterialTheme.shapes.large) {
                    LazyColumn(Modifier.fillMaxWidth(), state = listState, content = rows)
                }
            }
        } else {
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState) {
                item { summary() }
                rows()
            }
            controls()
        }
    }
}
