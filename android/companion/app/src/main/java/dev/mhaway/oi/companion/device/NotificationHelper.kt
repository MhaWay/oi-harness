package dev.mhaway.oi.companion.device

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import dev.mhaway.oi.companion.MainActivity
import dev.mhaway.oi.companion.R
import java.util.concurrent.atomic.AtomicInteger

/** Companion notifications: the connection-keeping service notice and the
 *  notifications delivered when the Gateway invokes the "notify" tool.
 *
 *  Permission discipline: POST_NOTIFICATIONS (API 33+) is requested
 *  explicitly by the user from the permission screen — never silently.
 *  Without the grant the notify tool is REFUSED (fail closed) instead of
 *  pretending delivery. */
class NotificationHelper(private val context: Context) {

    private val manager = NotificationManagerCompat.from(context)
    private val idCounter = AtomicInteger(1000)

    private val recentLog = ArrayList<dev.mhaway.oi.companion.gateway.GatewayNotification>()
    private val recentLock = Any()

    /** The bounded log of notifications posted through this helper
     *  (newest last, capped at 50). Backs the notifications screen. */
    fun recentNotifications(): List<dev.mhaway.oi.companion.gateway.GatewayNotification> {
        synchronized(recentLock) { return recentLog.toList() }
    }

    private fun logReceived(title: String, body: String) {
        synchronized(recentLock) {
            recentLog.add(dev.mhaway.oi.companion.gateway.GatewayNotification(title, body, System.currentTimeMillis()))
            while (recentLog.size > 50) recentLog.removeAt(0)
        }
    }

    companion object {
        const val CHANNEL_ID = "oi-companion-connection"
        const val SERVICE_NOTIFICATION_ID = 1
    }

    fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            context.getString(R.string.notif_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        )
        channel.description = context.getString(R.string.notif_channel_desc)
        manager.createNotificationChannel(channel)
    }

    /** BC04: distinguish "the user turned notifications off for this
     *  app" (capability unavailable) from "the permission is missing". */
    fun areNotificationsEnabled(): Boolean = manager.areNotificationsEnabled()

    fun hasPermission(): Boolean {
        if (Build.VERSION.SDK_INT < 33) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    /** The ongoing notice shown while the companion is connected. */
    fun serviceNotice(title: String, body: String): Notification {
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val intent = Intent(context, MainActivity::class.java)
        val pi = PendingIntent.getActivity(context, 0, intent, flags)
        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_companion)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setOngoing(true)
            .setContentIntent(pi)
            .build()
    }

    /** Post a notification delivered by the Gateway. Returns true only
     *  when the notification was actually posted. */
    fun showGatewayNotification(title: String, body: String): Boolean {
        if (!hasPermission()) return false
        ensureChannel()
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_companion)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .build()
        return try {
            manager.notify(idCounter.incrementAndGet(), notification)
            logReceived(title, body)
            true
        } catch (t: Throwable) {
            false
        }
    }
}
