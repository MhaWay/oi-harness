package dev.mhaway.oi.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

/** The about surface: the ⦾ vector identity + the readable product name
 *  (the accessibility fallback for the ⦾ launcher label, see strings.xml). */
@Composable
fun AboutScreen() {
    val productName = LocalContext.current.getString(
        dev.mhaway.oi.companion.R.string.product_name
    )
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
    ) {
        BrandMark(markSize = 96.dp)
        Text(productName, style = MaterialTheme.typography.headlineSmall)
        Text(
            "The OI companion: pairs this device with your OI Gateway over the local network.",
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}
