package app.hisend

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder

/** Keeps the app alive while it may receive or is transferring. It does no work of its own. */
class TransferService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val app = application as App
        startForeground(Notices.STATUS, Notices.status(app), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        running = this
        starting = false
        if (intent?.action == STOP) app.command("receiving", "on" to false)
        sync(app)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (running === this) running = null
    }

    companion object {
        const val STOP = "app.hisend.STOP"
        private var running: TransferService? = null
        private var starting = false

        fun sync(app: App) {
            val needed = app.state.receiving || app.state.transfers.any { !it.over }
            when {
                needed && running == null && !starting && app.visible -> {
                    starting = true
                    // Android may refuse if the screen was left at this very moment. The next visit tries again.
                    runCatching { app.startForegroundService(Intent(app, TransferService::class.java)) }.onFailure { starting = false }
                }
                !needed -> running?.stopSelf()
            }
        }

        val isRunning get() = running != null
    }
}

object Notices {
    const val STATUS = 1
    private const val REQUEST = 2
    private var shown = ""

    private fun manager(c: Context) = c.getSystemService(NotificationManager::class.java)

    fun createChannels(c: Context) {
        manager(c).createNotificationChannels(listOf(
            NotificationChannel("status", c.getString(R.string.ch_status), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
            NotificationChannel("requests", c.getString(R.string.ch_requests), NotificationManager.IMPORTANCE_HIGH),
        ))
    }

    private fun builder(c: Context, channel: String): Notification.Builder {
        val open = PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(c, channel).setSmallIcon(R.drawable.ic_status).setColor(c.getColor(R.color.tile)).setContentIntent(open)
    }

    fun status(app: App): Notification {
        val moving = app.state.transfers.firstOrNull { it.moving }
        val b = builder(app, "status").setOngoing(true).setOnlyAlertOnce(true)
        if (moving != null) {
            return b.setContentTitle(app.getString(if (moving.out) R.string.sending_to else R.string.receiving_from, moving.peer))
                .setProgress(100, (moving.percent * 100).toInt(), moving.total == 0L).build()
        }
        val stop = PendingIntent.getService(app, 1, Intent(app, TransferService::class.java).setAction(TransferService.STOP), PendingIntent.FLAG_IMMUTABLE)
        return b.setContentTitle(app.getString(R.string.ready))
            .addAction(Notification.Action.Builder(null, app.getString(R.string.stop), stop).build()).build()
    }

    fun update(app: App, before: State, now: State) {
        if (TransferService.isRunning) {
            val moving = now.transfers.firstOrNull { it.moving }
            val summary = moving?.let { "${it.id}${it.status}${(it.percent * 100).toInt()}" } ?: "ready"
            if (summary != shown) {
                shown = summary
                manager(app).notify(STATUS, status(app))
            }
        }
        val waiting = now.transfers.firstOrNull { !it.out && it.status in setOf("request", "compare") }
        val was = before.transfers.firstOrNull { it.id == waiting?.id }
        if (waiting == null) {
            if (before.transfers.any { !it.out && it.status in setOf("request", "compare") }) manager(app).cancel(REQUEST)
        } else if (was?.status != waiting.status && !app.visible) {
            val text = if (waiting.status == "compare") app.getString(R.string.compare_in, waiting.peer) else app.requestText(waiting)
            manager(app).notify(REQUEST, builder(app, "requests").setContentTitle(text).setAutoCancel(true).build())
        }
        val arrived = now.transfers.firstOrNull { t -> !t.out && t.status == "done" && before.transfers.any { it.id == t.id && it.status != "done" } }
        if (arrived != null && !app.visible) {
            manager(app).notify(REQUEST, builder(app, "requests").setContentTitle(app.getString(R.string.received_ok)).setContentText(arrived.peer).setAutoCancel(true).build())
        }
    }
}
