package com.qili.caldav

import android.content.Context
import android.provider.CalendarContract
import androidx.work.*
import java.util.concurrent.TimeUnit

class CalendarWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): ListenableWorker.Result = synchronized(SyncService.lock) {
        val service = SyncService(applicationContext)
        if (!service.active() || isStopped) return@synchronized ListenableWorker.Result.success()
        var retry = false
        try {
            service.sync()
        } catch (error: Exception) {
            service.report(SyncService.message(error))
            retry = (error as? SyncFailure)?.retryable == true && runAttemptCount < 3
        }
        if (!retry && !isStopped && service.active()) {
            // A content trigger is one-shot. Renew it after completion. The periodic job also
            // repairs a lost trigger following process death or a permissions change.
            observe(applicationContext, if (CHANGE in tags) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP)
        }
        if (retry) ListenableWorker.Result.retry() else ListenableWorker.Result.success()
    }

    companion object {
        private const val PERIODIC = "qili-hourly"
        private const val CHANGE = "qili-calendar-change"
        private fun observe(context: Context, policy: ExistingWorkPolicy) {
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED)
                // Some providers notify only the calendar authority (including reminder edits).
                .addContentUriTrigger(CalendarContract.CONTENT_URI, true)
                .setTriggerContentUpdateDelay(15, TimeUnit.SECONDS)
                .setTriggerContentMaxDelay(90, TimeUnit.SECONDS)
                .build()
            val request = OneTimeWorkRequestBuilder<CalendarWorker>()
                .setConstraints(constraints).addTag(CHANGE).build()
            WorkManager.getInstance(context).enqueueUniqueWork(CHANGE, policy, request)
        }

        fun schedule(context: Context, enabled: Boolean) {
            val manager = WorkManager.getInstance(context)
            if (!enabled) {
                manager.cancelUniqueWork(PERIODIC)
                manager.cancelUniqueWork(CHANGE)
                return
            }
            val periodic = PeriodicWorkRequestBuilder<CalendarWorker>(1, TimeUnit.HOURS)
                .setInitialDelay(1, TimeUnit.HOURS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            manager.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, periodic)
            observe(context, ExistingWorkPolicy.KEEP)
        }
    }
}
