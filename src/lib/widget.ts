// Data for the Android home screen widget (ReadingWidget.kt): the last book you read.
import { fetchImage } from "./api";
import { fetchCover, fetchWidgetNovel, getChapterRow } from "./db";
import { dialogueVoice } from "./dialogue";
import { formatMinutes } from "./format";
import { hasSpeakableText } from "./highlight";
import { listenMinutes, paceKey, paragraphMs } from "./pace";
import { segmentChapter } from "./segment";

// cover the widget already has, so it isn't fetched on every start
const COVER_KEY = "widget-cover";

/** Refresh the widget. `reading` is the open novel; else it's the last one read. */
export async function syncWidget(reading?: number): Promise<void> {
  const bridge = window.NativeMedia;
  if (!bridge?.widgetUpdate) return;
  const n = await fetchWidgetNovel(reading);
  if (!n) {
    localStorage.removeItem(COVER_KEY);
    bridge.widgetCover("");
    bridge.widgetUpdate(0, "", "", "");
    return;
  }
  const row = n.last_read_chapter === null ? null : await getChapterRow(n.id, n.last_read_chapter);
  let left = "";
  if (row?.content) {
    const voice = n.tts_voice ?? "";
    const ms = segmentChapter(row.content)
      .slice(n.last_read_segment ?? 0)
      .reduce((sum, t) => sum + (hasSpeakableText(t) ? paragraphMs(t) : 0), 0);
    const pace = paceKey(voice, dialogueVoice(voice, n.tts_dialogue_voice));
    left = `${formatMinutes(listenMinutes(ms, pace, n.tts_rate ?? 0))} left`;
  }
  bridge.widgetUpdate(n.id, n.title, row?.title ?? "Not started", left);

  if (localStorage.getItem(COVER_KEY) === n.cover_key) return;
  const src = await fetchCover(n.id);
  const data = !src || src.startsWith("data:") ? src : await fetchImage(src).catch(() => "");
  bridge.widgetCover(data);
  // not remembered when it failed, so the next time tries again
  if (data || !src) localStorage.setItem(COVER_KEY, n.cover_key);
}
