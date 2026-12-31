package dev.mhaway.oi.companion.device

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.provider.OpenableColumns
import java.io.ByteArrayOutputStream
import org.json.JSONObject

/** Read-only device status + the user-picked document allowlist.
 *
 *  File-interaction discipline: the companion NEVER enumerates the
 *  filesystem. A document is readable ONLY after the user explicitly
 *  picked it through the system picker (ACTION_OPEN_DOCUMENT) and the
 *  companion persisted the URI grant. Reads are bounded to 1 MiB. */
object DeviceActions {

    private const val MAX_FILE_BYTES = 1L * 1024L * 1024L

    /** The URIs the user explicitly picked (persisted by SecureStore and
     *  mirrored here for the invocation path). */
    private val pickedUris = LinkedHashSet<String>()

    fun rememberPickedUri(uri: Uri) {
        synchronized(pickedUris) { pickedUris.add(uri.toString()) }
    }

    /** Persist the full picked list through the encrypted credential
     *  store (the URIs are not secrets, but the store is the single
     *  encrypted surface of the app). */
    fun savePickedUrisToStore(context: Context, addedUri: String) {
        val store = dev.mhaway.oi.companion.CompanionGraph.store
        val merged = LinkedHashSet(pickedUriList())
        merged.add(addedUri)
        store.savePickedUris(merged.toList())
    }

    fun restorePickedUris(uris: List<String>) {
        synchronized(pickedUris) { pickedUris.addAll(uris) }
    }

    fun isPicked(uri: Uri): Boolean {
        synchronized(pickedUris) { return pickedUris.contains(uri.toString()) }
    }

    fun pickedUriList(): List<String> {
        synchronized(pickedUris) { return pickedUris.toList() }
    }

    fun openPickerIntent(): Intent {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "image/*"
            putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "text/plain"))
        }
        return intent
    }

    /** Take a persistable read grant so the pick survives process restarts. */
    fun takePersistableGrant(context: Context, uri: Uri): Boolean {
        return try {
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
            context.contentResolver.takePersistableUriPermission(uri, flags)
            true
        } catch (t: Throwable) {
            false
        }
    }

    fun batteryStatus(context: Context): JSONObject {
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        val level = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val status = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)
        return JSONObject()
            .put("levelPercent", level)
            .put("chargeCounterMicroAh", status)
    }

    fun deviceStatus(context: Context): JSONObject {
        val result = JSONObject()
            .put("model", Build.MODEL)
            .put("manufacturer", Build.MANUFACTURER)
            .put("brand", Build.BRAND)
            .put("androidSdk", Build.VERSION.SDK_INT)
            .put("androidRelease", Build.VERSION.RELEASE)
        // Merge the battery fields. JSONObject is NOT a Map, so the keys
        // are copied explicitly (preserves the exact previous field set).
        val battery = batteryStatus(context)
        val keys = battery.keys()
        while (keys.hasNext()) {
            val key = keys.next() as String
            result.put(key, battery.get(key))
        }
        return result
    }

    /** Read ONE user-picked document, bounded to 1 MiB. Throws when the
     *  URI was never user-picked (no blanket filesystem access). */
    fun readPickedDocument(context: Context, uri: Uri): Pair<String, ByteArray> {
        if (!isPicked(uri)) {
            throw SecurityException("the document was not picked by the user — the companion performs no filesystem enumeration")
        }
        val name = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        } ?: "document"
        val stream = context.contentResolver.openInputStream(uri)
            ?: throw SecurityException("the document could not be opened")
        val out = ByteArrayOutputStream()
        stream.use { input ->
            val buf = ByteArray(8192)
            var total = 0L
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                total += n
                if (total > MAX_FILE_BYTES) {
                    throw IllegalStateException("the document exceeds the 1 MiB companion limit")
                }
                out.write(buf, 0, n)
            }
        }
        return name to out.toByteArray()
    }
}
