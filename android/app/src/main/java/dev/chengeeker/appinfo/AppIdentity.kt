package dev.chengeeker.appinfo

import android.content.Context
import com.qili.caldav.BuildConfig

internal const val appName = "栖历"
internal val appVersion: String = BuildConfig.VERSION_NAME
internal val buildNumber: Long = BuildConfig.VERSION_CODE.toLong()
internal val releaseFeed = ReleaseFeed("Qili", prefix = "android-")

internal fun Context.privacyText(): String = assets.open("app_info/privacy.txt")
    .bufferedReader().use { it.readText().replace("\r\n", "\n").trim() }
