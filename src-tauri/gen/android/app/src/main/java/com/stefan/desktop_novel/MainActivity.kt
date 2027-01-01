package com.stefan.desktop_novel

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // Hands the app context to rustls-platform-verifier (the Rust TTS
  // engine's TLS trust-store bridge); implemented in src-tauri/src/lib.rs.
  private external fun initTlsVerifier(context: android.content.Context)

  private var nativeTts: NativeTtsBridge? = null
  private var mediaBridge: MediaControlBridge? = null

  // Called by WryActivity once the webview exists, before the app URL loads;
  // the right moment for addJavascriptInterface.
  override fun onWebViewCreate(webView: WebView) {
    nativeTts = NativeTtsBridge(this, webView).also {
      webView.addJavascriptInterface(it, "NativeTTS")
    }
    mediaBridge = MediaControlBridge(this, webView).also {
      webView.addJavascriptInterface(it, "NativeMedia")
    }
    // after tauri has added its own, the last one added goes first
    webView.post { addBackHandler(webView) }
  }

  // webView.goBack() skips screens that opened without a touch on the page,
  // like the book opened from the widget, and closed the app instead.
  private fun addBackHandler(webView: WebView) {
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("!!window.navigation?.canGoBack && (history.back(), true)") {
          if (it != "true") {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    })
  }

  /** Which widget button opened the app; the page picks it up with takeLaunch. */
  private fun readLaunch(intent: Intent?) {
    val kind = intent?.getStringExtra("widget") ?: return
    // reopened from the recent apps, which repeats the old intent
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
    MediaControlBridge.launch = "$kind:${intent.getIntExtra("novel", 0)}"
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    readLaunch(intent)
    mediaBridge?.emitAction("launch")
  }

  override fun onStart() {
    mediaBridge?.onActivityStart()
    super.onStart()
  }

  override fun onStop() {
    super.onStop()
    mediaBridge?.onActivityStop()
  }

  override fun onDestroy() {
    nativeTts?.shutdown()
    nativeTts = null
    // the js driving these dies with the activity, so their notifications and
    // wake locks have to go with it.
    PlaybackService.instance?.shutdown()
    DownloadService.instance?.shutdown()
    AudioDownloadService.instance?.shutdown()
    super.onDestroy()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    if (savedInstanceState == null) readLaunch(intent)
    // super.onCreate loads the Rust library (Rust.onActivityCreate), so the
    // external fun above only resolves after it.
    super.onCreate(savedInstanceState)
    initTlsVerifier(applicationContext)

    // The playback/download notifications need this on Android 13+.
    if (android.os.Build.VERSION.SDK_INT >= 33 &&
      checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
        android.content.pm.PackageManager.PERMISSION_GRANTED
    ) {
      requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 9001)
    }

    // Edge-to-edge is enforced on targetSdk 35+, and the system webview
    // reports env(safe-area-inset-*) as 0, so the page can't avoid the
    // status/navigation bars itself. Pad the content view by the system-bar
    // insets instead; the exposed bands show the view background below,
    // set to the app's page background (Tailwind zinc-950).
    val content = findViewById<android.view.View>(android.R.id.content)
    content.setBackgroundColor(0xFF09090B.toInt())
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars()
          or WindowInsetsCompat.Type.displayCutout()
          or WindowInsetsCompat.Type.ime()
      )
      v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }
}
