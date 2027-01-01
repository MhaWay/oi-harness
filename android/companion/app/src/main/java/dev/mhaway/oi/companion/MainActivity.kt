package dev.mhaway.oi.companion

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import dev.mhaway.oi.companion.ui.AppRoot

/** The single companion activity. The UI is Jetpack Compose (Material 3).
 *  Navigation is in-app (bottom tabs); there is no web view and no
 *  hidden surface. The splash screen shows the bundled ⦾ vector identity
 *  on the dark plate (Theme.OICompanion.Splash) before the content is set. */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Installed before the content is set; the platform applies
        // postSplashScreenTheme automatically from Theme.OICompanion.Splash.
        installSplashScreen()
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    AppRoot()
                }
            }
        }
    }
}
