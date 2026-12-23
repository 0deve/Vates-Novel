package com.stefan.desktop_novel

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat

/**
 * JS interface `window.NativeMedia`: drives the playback and download
 * notifications (PlaybackService / DownloadService / AudioDownloadService).
 * Notification and lock-screen button presses come back as `native-media`
 * CustomEvents on `window` with {action: "toggle"|"next"|"prev"|"stop"|
 * "download-stop"|"audio-download-stop"}.
 * The JS side lives in src/lib/nativeMedia.ts.
 *
 * The first update starts the service from the foreground (a user action in
 * the app); later updates go straight to the running instance, which avoids
 * Android's background service-start restrictions.
 */
class MediaControlBridge(private val context: Context, private val webView: WebView) {

  init {
    instance = this
  }

  private var activityVisible = true
  // the page was told it's visible while the app is in the background
  private var forcedVisible = false

  fun emitAction(action: String) {
    val js =
      "window.dispatchEvent(new CustomEvent('native-media', { detail: { action: '$action' } }))"
    webView.post {
      wakePage()
      webView.evaluateJavascript(js, null)
    }
  }

  // chromium freezes a page that stays hidden and silent for a few minutes, so
  // a headset play after a long pause only ran once the app was opened.
  private fun wakePage() {
    if (activityVisible || forcedVisible) return
    forcedVisible = true
    webView.onResume()
    webView.dispatchWindowVisibilityChanged(View.VISIBLE)
  }

  private fun restPage() {
    if (!forcedVisible) return
    forcedVisible = false
    webView.dispatchWindowVisibilityChanged(View.GONE)
    webView.onPause()
  }

  fun onActivityStart() {
    // back to hidden first, so the real change to visible repaints the page
    restPage()
    activityVisible = true
  }

  fun onActivityStop() {
    activityVisible = false
  }

  @JavascriptInterface
  fun playbackUpdate(title: String, chapter: String, playing: Boolean) {
    // paused in the background: let the page rest until the next button press
    if (!playing) webView.post { if (!activityVisible) restPage() }
    val running = PlaybackService.instance
    if (running != null) {
      running.update(title, chapter, playing)
    } else {
      ContextCompat.startForegroundService(
        context,
        Intent(context, PlaybackService::class.java)
          .setAction(PlaybackService.ACTION_UPDATE)
          .putExtra("title", title)
          .putExtra("chapter", chapter)
          .putExtra("playing", playing),
      )
    }
  }

  /** Cover for the playback notification as a data: URL; empty clears it. */
  @JavascriptInterface
  fun playbackCover(data: String) {
    PlaybackService.cover = if (data.isEmpty()) null else decodeCover(data)
    PlaybackService.instance?.refresh()
  }

  private fun decodeCover(data: String): Bitmap? =
    try {
      val bytes = Base64.decode(data.substringAfter("base64,"), Base64.DEFAULT)
      val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
      // custom covers can be several megapixels
      opts.inSampleSize = maxOf(1, maxOf(opts.outWidth, opts.outHeight) / COVER_PX)
      opts.inJustDecodeBounds = false
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
    } catch (e: IllegalArgumentException) {
      null
    }

  @JavascriptInterface
  fun playbackStop() {
    PlaybackService.instance?.shutdown()
    webView.post { if (!activityVisible) restPage() }
  }

  @JavascriptInterface
  fun downloadUpdate(title: String, done: Int, total: Int) {
    val running = DownloadService.instance
    if (running != null) {
      running.update(title, done, total)
    } else {
      ContextCompat.startForegroundService(
        context,
        Intent(context, DownloadService::class.java)
          .setAction(DownloadService.ACTION_UPDATE)
          .putExtra("title", title)
          .putExtra("done", done)
          .putExtra("total", total),
      )
    }
  }

  @JavascriptInterface
  fun downloadEnd() {
    DownloadService.instance?.shutdown()
  }

  @JavascriptInterface
  fun audioDownloadUpdate(title: String, chapter: String, done: Int, total: Int) {
    val running = AudioDownloadService.instance
    if (running != null) {
      running.update(title, chapter, done, total)
    } else {
      ContextCompat.startForegroundService(
        context,
        Intent(context, AudioDownloadService::class.java)
          .setAction(AudioDownloadService.ACTION_UPDATE)
          .putExtra("title", title)
          .putExtra("chapter", chapter)
          .putExtra("done", done)
          .putExtra("total", total),
      )
    }
  }

  @JavascriptInterface
  fun audioDownloadEnd() {
    AudioDownloadService.instance?.shutdown()
  }

  companion object {
    private const val COVER_PX = 512
    @Volatile var instance: MediaControlBridge? = null
  }
}
