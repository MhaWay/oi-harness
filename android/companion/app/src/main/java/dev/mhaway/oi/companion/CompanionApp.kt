package dev.mhaway.oi.companion

import android.app.Application
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import dev.mhaway.oi.companion.device.CompanionService
import dev.mhaway.oi.companion.device.NativeCapabilities
import dev.mhaway.oi.companion.device.NotificationHelper
import dev.mhaway.oi.companion.gateway.ApiEventConnection
import dev.mhaway.oi.companion.gateway.CompanionSession
import dev.mhaway.oi.companion.gateway.GatewayClient
import dev.mhaway.oi.companion.gateway.SecureStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** The application object: builds the companion object graph once.
 *  Fail-closed rule: if the encrypted credential store cannot be created
 *  the application refuses to start rather than run without encrypted
 *  credential protection. */
class CompanionApp : Application() {
    override fun onCreate() {
        super.onCreate()
        CompanionGraph.init(this)
    }
}

object CompanionGraph {
    lateinit var store: SecureStore
        private set
    lateinit var session: CompanionSession
        private set
    lateinit var client: GatewayClient
        private set
    lateinit var notifications: NotificationHelper
        private set
    lateinit var capabilities: NativeCapabilities
        private set
    lateinit var apiEvents: ApiEventConnection
        private set

    private var clientScope: CoroutineScope? = null
    private lateinit var appContext: Context

    fun context(): Context = appContext

    /** Start BOTH authenticated connections: the /node device surface
     *  (capability protocol) and the /api event stream (BC02). Both use
     *  the SAME device secret — the SAME current device authority. */
    fun connectAll(): Boolean {
        val node = client.connect()
        apiEvents.connect()
        return node
    }

    /** Start the connection-keeping foreground service (API 26+ typed
     *  service; the manifest declares the data-sync type). */
    fun startCompanionService() {
        val ctx = appContext
        ContextCompat.startForegroundService(ctx, Intent(ctx, CompanionService::class.java))
    }

    fun init(app: Context) {
        val appContext = app.applicationContext
        this.appContext = appContext
        val store = SecureStore(appContext)
        val session = CompanionSession()
        val notifications = NotificationHelper(appContext)
        val capabilities = NativeCapabilities(appContext, notifications)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val client = GatewayClient(scope, session, store, capabilities)
        val apiEvents = ApiEventConnection(scope, session, store)
        this.store = store
        this.session = session
        this.notifications = notifications
        this.capabilities = capabilities
        this.client = client
        this.apiEvents = apiEvents
        this.clientScope = scope
        // Restore the user-picked document allowlist (file interaction).
        dev.mhaway.oi.companion.device.DeviceActions.restorePickedUris(store.loadPickedUris())
    }

    fun scope(): CoroutineScope = clientScope
        ?: CoroutineScope(SupervisorJob() + Dispatchers.Default).also { clientScope = it }
}
