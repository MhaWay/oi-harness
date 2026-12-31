package dev.mhaway.oi.companion.device

import android.content.Intent
import androidx.lifecycle.LifecycleService
import dev.mhaway.oi.companion.R
import dev.mhaway.oi.companion.gateway.SessionState
import dev.mhaway.oi.companion.CompanionGraph

/** The connection-keeping foreground service.
 *
 *  It owns the Gateway device connection lifecycle and the CameraX
 *  lifecycle owner. The foreground notice is the persistent connection
 *  indicator (the user can always see and stop the companion from the
 *  system shade). The service is started ONLY after a successful pairing;
 *  it never runs unattended without pairing material. */
class CompanionService : LifecycleService() {

    override fun onCreate() {
        super.onCreate()
        CameraCaptureOwner.register(this)
        CompanionGraph.notifications.ensureChannel()
        startForeground(
            NotificationHelper.SERVICE_NOTIFICATION_ID,
            CompanionGraph.notifications.serviceNotice(
                getString(R.string.notif_title),
                getString(R.string.notif_channel_desc),
            ),
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        val state = CompanionGraph.session.snapshot.value.state
        when (state) {
            SessionState.UNPAIRED -> {
                CompanionGraph.notifications.ensureChannel()
            }
            else -> {
                CompanionGraph.connectAll()
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        CameraCaptureOwner.clear()
        super.onDestroy()
    }
}
