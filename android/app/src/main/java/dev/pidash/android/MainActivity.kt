package dev.pidash.android

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import dev.pidash.android.ui.DashScreen
import dev.pidash.android.ui.PiDashTheme

class MainActivity : ComponentActivity() {
    private val app get() = application as DashApp
    // The dashboard re-reads the grant when it resumes, so the result needs no handling here.
    private val localNetwork = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}
    override fun onCreate(savedInstanceState: Bundle?) {
        // The app is always dark, so system bar icons stay light regardless of the system theme.
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        super.onCreate(savedInstanceState)
        setContent { PiDashTheme { DashScreen() } }
        if (savedInstanceState == null && !localNetworkAllowed(this)) localNetwork.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
    }
    override fun onStart() {
        super.onStart()
        app.repository.foreground(true)
        // A monitor the system stopped resumes with the next app open; a refused start is reported instead of crashing.
        if (app.background.value && app.repository.host() != null) {
            try { ContextCompat.startForegroundService(this, Intent(this, MonitorService::class.java)) }
            catch (_: IllegalStateException) { app.repository.message("Background monitoring could not restart. Enable it again in Pairing.") }
            catch (_: SecurityException) { app.repository.message("Background monitoring could not restart. Enable it again in Pairing.") }
        }
    }
    override fun onStop() { app.repository.foreground(false); super.onStop() }
}

/** Whether Android lets the app reach private addresses; before API 37 it always does. */
internal fun localNetworkAllowed(context: Context) = Build.VERSION.SDK_INT < 37 ||
    ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED
