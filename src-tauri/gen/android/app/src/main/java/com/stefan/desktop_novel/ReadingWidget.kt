package com.stefan.desktop_novel

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Shader
import android.view.View
import android.widget.RemoteViews
import java.io.File

/**
 * Home screen widget: the last book with Play and Read. The page sends what to
 * show (src/lib/widget.ts); it is kept on disk, so the widget also works while
 * the app is closed.
 */
class ReadingWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = render(context)

  companion object {
    private const val COVER_W = 220
    private const val COVER_H = 330
    private const val DEFAULT_COLOR = 0xFF27272A.toInt()

    private fun prefs(context: Context) = context.getSharedPreferences("widget", Context.MODE_PRIVATE)

    private fun coverFile(context: Context) = File(context.filesDir, "widget_cover.png")

    fun save(context: Context, novelId: Int, title: String, chapter: String, left: String) {
      prefs(context).edit()
        .putInt("novel", novelId)
        .putString("title", title)
        .putString("chapter", chapter)
        .putString("left", left)
        .apply()
      render(context)
    }

    fun saveCover(context: Context, cover: Bitmap?) {
      if (cover == null) coverFile(context).delete()
      else coverFile(context).outputStream().use { crop(cover).compress(Bitmap.CompressFormat.PNG, 100, it) }
      prefs(context).edit().putInt("color", cover?.let(::background) ?: DEFAULT_COLOR).apply()
      render(context)
    }

    /** Filled to 2:3 with rounded corners. */
    private fun crop(src: Bitmap): Bitmap {
      val out = Bitmap.createBitmap(COVER_W, COVER_H, Bitmap.Config.ARGB_8888)
      val scale = maxOf(COVER_W / src.width.toFloat(), COVER_H / src.height.toFloat())
      val shader = BitmapShader(src, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
      shader.setLocalMatrix(android.graphics.Matrix().apply {
        setScale(scale, scale)
        postTranslate((COVER_W - src.width * scale) / 2, (COVER_H - src.height * scale) / 2)
      })
      val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply { this.shader = shader }
      Canvas(out).drawRoundRect(0f, 0f, COVER_W.toFloat(), COVER_H.toFloat(), 18f, 18f, paint)
      return out
    }

    /** Average cover color, dark enough for light text. */
    private fun background(cover: Bitmap): Int {
      val c = Bitmap.createScaledBitmap(cover, 1, 1, true).getPixel(0, 0)
      val max = maxOf(Color.red(c), Color.green(c), Color.blue(c), 1)
      val k = minOf(1f, 84f / max)
      return Color.rgb((Color.red(c) * k).toInt(), (Color.green(c) * k).toInt(), (Color.blue(c) * k).toInt())
    }

    fun render(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      val ids = manager.getAppWidgetIds(ComponentName(context, ReadingWidget::class.java))
      if (ids.isEmpty()) return
      val p = prefs(context)
      val novel = p.getInt("novel", 0)
      val player = PlaybackService.instance
      val playing = player?.playing == true

      val views = RemoteViews(context.packageName, R.layout.reading_widget)
      views.setInt(R.id.widget_bg, "setColorFilter", p.getInt("color", DEFAULT_COLOR))
      val cover = if (novel == 0) null else BitmapFactory.decodeFile(coverFile(context).path)
      views.setViewVisibility(R.id.widget_cover, if (cover == null) View.GONE else View.VISIBLE)
      if (cover != null) views.setImageViewBitmap(R.id.widget_cover, cover)

      val empty = novel == 0
      views.setTextViewText(R.id.widget_title, if (empty) context.getString(R.string.app_name) else p.getString("title", ""))
      views.setTextViewText(R.id.widget_chapter, if (empty) context.getString(R.string.widget_empty) else p.getString("chapter", ""))
      views.setTextViewText(R.id.widget_left, if (empty) "" else p.getString("left", ""))
      views.setViewVisibility(R.id.widget_buttons, if (empty) View.GONE else View.VISIBLE)
      views.setImageViewResource(R.id.widget_play, if (playing) R.drawable.widget_pause else R.drawable.widget_play)
      views.setContentDescription(
        R.id.widget_play,
        context.getString(if (playing) R.string.widget_pause else R.string.widget_play),
      )

      val read = open(context, "read", novel)
      views.setOnClickPendingIntent(R.id.widget_bg, read)
      views.setOnClickPendingIntent(R.id.widget_read, read)
      // while the voice is on or paused, the button works without opening the app
      views.setOnClickPendingIntent(
        R.id.widget_play,
        if (player == null) open(context, "play", novel)
        else PendingIntent.getService(
          context, 12,
          Intent(context, PlaybackService::class.java).setAction(PlaybackService.ACTION_TOGGLE),
          PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        ),
      )
      manager.updateAppWidget(ids, views)
    }

    private fun open(context: Context, kind: String, novel: Int): PendingIntent =
      PendingIntent.getActivity(
        context, if (kind == "play") 10 else 11,
        Intent(context, MainActivity::class.java)
          .setAction("com.stefan.desktop_novel.widget.$kind")
          .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          .putExtra("widget", kind)
          .putExtra("novel", novel),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
  }
}
