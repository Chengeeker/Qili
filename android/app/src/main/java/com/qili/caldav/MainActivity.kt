package com.qili.caldav

import android.Manifest
import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity(), UiActions {
    private val model: CalendarModel by viewModels()
    private val request = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        model.resumed(!allowed())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { QiliScreen(model.ui, this@MainActivity) }
    }
    override fun onResume() {
        super.onResume()
        model.resumed()
    }

    override fun login(server: String, username: String, password: String, deviceOnly: Boolean) {
        model.task("正在连接栖历") {
            service.login(server, username, password, deviceOnly)
            if (applicationContext.allowed()) service.sync()
        }
    }
    override fun grant() = request.launch(arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR))
    override fun settings() {
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
    }
    override fun logout() = model.task("正在退出") { service.logout(); selection = null }
    override fun automatic(enabled: Boolean) = model.task("保存设置") { service.automatic(enabled) }
    override fun preview(ids: Set<Long>) = model.task("正在核对手机和云端日程") {
        selection = service.preview(ids)
    }
    override fun cancelPreview() = model.cancel()
    override fun applyMigration(copies: Set<String>) = model.task("正在迁移，请保持网络连接") {
        val session = selection ?: throw SyncFailure("请重新预览")
        service.sync(session, copies)
        selection = null
    }
    override fun sync() = model.task("正在同步日程") { service.sync() }
    override fun refresh() = model.resumed()
}

class CalendarModel(application: Application) : AndroidViewModel(application) {
    internal val service = SyncService(application)
    internal var selection: Selection? = null
    var ui by mutableStateOf(UiState(busy = "正在读取账号"))
        private set
    private var running = false

    fun cancel() {
        if (running) return
        selection = null
        ui = ui.copy(preview = null, error = "")
    }

    fun resumed(denied: Boolean = false) {
        val previouslyAllowed = ui.permission
        task("") {
            val firstGrant = !previouslyAllowed && getApplication<Application>().allowed()
            if (!getApplication<Application>().allowed()) selection = null
            service.schedule()
            if (denied) throw SyncFailure("需要日历读写权限才能恢复，若未再出现授权提示，请前往系统设置")
            if (firstGrant && service.stateWithoutSources().let { it.connected && it.lastSync == 0L }) service.sync()
        }
    }

    internal fun task(label: String, work: CalendarModel.() -> Unit) {
        if (running) return
        running = true
        ui = ui.copy(busy = label.ifEmpty { "正在读取设置" }, error = "")
        viewModelScope.launch {
            try {
                ui = withContext(Dispatchers.IO) {
                    synchronized(SyncService.lock) {
                        var failure = ""
                        try {
                            work()
                        } catch (e: Exception) {
                            failure = SyncService.message(e)
                        }
                        val fresh = try {
                            service.state()
                        } catch (e: Exception) {
                            failure = SyncService.message(e)
                            service.stateWithoutSources()
                        }
                        fresh.copy(error = failure.ifEmpty { fresh.error }, preview = selection?.preview)
                    }
                }
            } finally {
                running = false
            }
        }
    }
}
