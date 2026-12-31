package dev.mhaway.oi.companion.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.mhaway.oi.companion.CompanionGraph
import dev.mhaway.oi.companion.device.DeviceActions
import java.io.File

/** The file-interaction surface.
 *
 *  Discipline (release security boundaries — no indiscriminate filesystem
 *  access): the companion NEVER enumerates the filesystem. A document
 *  becomes visible here ONLY after the user explicitly picked it through
 *  the system picker; the pick is persisted as a URI grant and the
 *  Gateway can read it ONLY through the file.read tool with that exact
 *  URI (bounded to 1 MiB). */
@Composable
fun FilesScreen() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val picked = remember { mutableStateListOf<String>() }
    var status by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        picked.clear()
        picked.addAll(DeviceActions.pickedUriList())
    }

    val picker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
        onResult = { uri: Uri? ->
            if (uri == null) return@rememberLauncherForActivityResult
            val persistable = DeviceActions.takePersistableGrant(context, uri)
            DeviceActions.rememberPickedUri(uri)
            DeviceActions.savePickedUrisToStore(context, uri.toString())
            picked.clear()
            picked.addAll(DeviceActions.pickedUriList())
            status = if (persistable) "picked (persistable grant)" else "picked (grant not persistable)"
        },
    )

    Column(
        modifier = Modifier.fillMaxWidth().padding(12.dp).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("User-picked documents", style = MaterialTheme.typography.titleMedium)
        Text(
            "Only documents YOU pick are reachable. The Gateway reads them only through the file.read capability with this exact URI (1 MiB limit). There is no filesystem enumeration.",
            style = MaterialTheme.typography.bodySmall,
        )
        Button(onClick = { picker.launch(arrayOf("image/*", "text/plain")) }) {
            Text("Pick a document")
        }
        if (picked.isEmpty()) {
            Text("nothing picked yet", style = MaterialTheme.typography.bodySmall)
        }
        picked.forEach { uriString ->
            val uri = Uri.parse(uriString)
            val name = uri.lastPathSegment ?: uriString
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(name)
                    Text(uriString, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        if (status != null) {
            Text(status!!, style = MaterialTheme.typography.bodySmall)
        }
        Text(
            "The file.read tool receives { uri } from the Gateway and refuses any URI the user did not pick here.",
            style = MaterialTheme.typography.bodySmall,
        )
    }
}
