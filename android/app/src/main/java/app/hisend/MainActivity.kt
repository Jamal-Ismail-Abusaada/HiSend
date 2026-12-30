package app.hisend

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.concurrent.thread

class MainActivity : ComponentActivity() {
    /** Something another app shared, waiting for a device to be chosen. */
    private var shared by mutableStateOf<Parcel?>(null)
    private var unreadable by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) take(intent)
        val app = application as App
        setContent { Look { Screens(app, shared, unreadable) { shared = null; unreadable = false } } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    private fun take(intent: Intent) {
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
        thread {
            val parcel = runCatching { Picker.shared(this, intent) }.getOrNull()
            runOnUiThread {
                shared = parcel
                unreadable = parcel == null
            }
        }
    }

    override fun onStart() {
        super.onStart()
        (application as App).seen(true)
    }

    override fun onStop() {
        super.onStop()
        (application as App).seen(false)
    }
}
