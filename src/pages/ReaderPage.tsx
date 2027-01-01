// Seamless reader (implementation.md §3D/E): infinite chapter scroll, TTS with
// word-level highlighting, auto-scroll, exact position persistence.
import { flushSync } from "react-dom";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { fetchImage, getChapterContent, listVoices, mediaUpdate } from "../lib/api";
import {
  addBookmark,
  deleteBookmark,
  fetchAudioDownloads,
  fetchBookmarks,
  fetchChapterMeta,
  fetchHidden,
  hiddenKey,
  hideParagraph,
  unhideParagraph,
  type HiddenParagraph,
  fetchNovel,
  fetchRules,
  findInChapters,
  getChapterRow,
  saveChapterContent,
  savePosition,
  saveTtsSettings,
  touchLastRead,
  type Bookmark,
  type DictRule,
  type FindResult,
} from "../lib/db";
import {
  cancelAudioDownload,
  getAudioDownloadJob,
  startAudioDownload,
  subscribeAudioDownloads,
  type AudioSettings,
} from "../lib/audioDownloads";
import { dialogueVoice } from "../lib/dialogue";
import { applyRules } from "../lib/dictionary";
import { findMatches, type FindMatch } from "../lib/find";
import { activeWordRange, hasSpeakableText } from "../lib/highlight";
import { nameAt } from "../lib/names";
import { segmentChapter } from "../lib/segment";
import {
  AWAKE_MS,
  clearSleepLog,
  loadSleepLog,
  saveSleepLog,
  sleepMoments,
  type SleepLog,
  type SleepMoment,
  type TrailPoint,
} from "../lib/sleepLog";
import { countWords, formatMinutes, formatWords } from "../lib/format";
import { listenMinutes, paceKey, paragraphMs, recordPace } from "../lib/pace";
import {
  FONT_FAMILIES,
  loadReaderSettings,
  type ReaderSettings,
  saveReaderSettings,
  BACKGROUNDS,
  backgroundVars,
  swatches,
  textColor,
  TEXT_WIDTHS,
} from "../lib/settings";
import ChapterProgress from "../components/ChapterProgress";
import ListenView, { type SleepMode } from "../components/ListenView";
import NameSheet from "../components/NameSheet";
import SleepSheet from "../components/SleepSheet";
import FindBar from "../components/FindBar";
import {
  BookmarkIcon,
  ChevronUpIcon,
  CheckIcon,
  CloseIcon,
  CollapseIcon,
  DownloadIcon,
  ExpandIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  SearchIcon,
  TuneIcon,
} from "../components/icons";
import { useAppTheme } from "../lib/theme";
import { syncWidget } from "../lib/widget";
import { usePlayer } from "../hooks/usePlayer";
import {
  DEVICE_VOICE_PREFIX,
  hasDeviceTts,
  isDeviceVoice,
  listDeviceVoices,
  onDeviceTtsReady,
  type DeviceVoice,
} from "../lib/nativeTts";
import {
  hasNativeMedia,
  onMediaAction,
  playbackCover,
  playbackStop,
  playbackUpdate,
  screenColor,
} from "../lib/nativeMedia";
import type { ChapterMeta, NovelRow, VoiceInfo } from "../types";

interface LoadedChapter {
  ordinal: number;
  idx: number;
  title: string;
  segments: string[];
}

/** a place in the book; chapters by ordinal */
interface Spot {
  chapter: number;
  segment: number;
}


/** batch sizes for "download audio from here". */
const AUDIO_BATCH_SIZES = [5, 10, 25, 50, 100];

/** chapters kept mounted while playing; an hour of listening otherwise piles
 * up enough dom to get the renderer killed. */
const KEEP_LOADED = 6;
const KEEP_BEHIND = 2;

const BOOKMARK_EXCERPT_CHARS = 100;

// restart speech only once the voice sliders settle, not on every step
const VOICE_CHANGE_DELAY_MS = 400;

// paragraphs heard in a far chapter before it counts as reading, not a misclick
const PREVIEW_PARAGRAPHS = 5;

// the menu opens without the name if checking it takes longer
const NAME_WAIT_MS = 400;

/** Character position in an element's text at a point on screen. */
function textOffsetAt(el: Element, x: number, y: number): number | null {
  const caret = document.caretRangeFromPoint(x, y);
  if (!caret || !el.contains(caret.startContainer)) return null;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.setEnd(caret.startContainer, caret.startOffset);
  return range.toString().length;
}

/** The element may not have rendered yet right after a chapter loads. */
function scrollToSegment(
  ordinal: number,
  segment: number,
  block: ScrollLogicalPosition = "center",
): Promise<void> {
  return new Promise((done) => {
    let tries = 0;
    const attempt = () => {
      const el = document.querySelector(`[data-seg="${ordinal}-${segment}"]`);
      if (el) el.scrollIntoView({ block });
      if (el || ++tries >= 30) done();
      else requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  });
}

function HighlightedMatches({
  text,
  matches,
  current,
}: {
  text: string;
  matches: (FindMatch & { index: number })[];
  current: number;
}) {
  let cursor = 0;
  const parts = matches.map((m) => {
    const before = text.slice(cursor, m.start);
    cursor = m.end;
    return (
      <span key={m.start}>
        {before}
        <span
          className={`rounded ${
            m.index === current ? "bg-orange-600 text-white" : "bg-orange-500/30"
          }`}
        >
          {text.slice(m.start, m.end)}
        </span>
      </span>
    );
  });
  return (
    <>
      {parts}
      {text.slice(cursor)}
    </>
  );
}

interface Props {
  novelId: number;
  startChapterIdx: number | null; // source chapter idx (novels.last_read_chapter)
  startSegment: number | null;
  /** Start the voice right away (home screen widget). */
  play?: boolean;
  onBack: () => void;
}

export default function ReaderPage({
  novelId,
  startChapterIdx,
  startSegment,
  play = false,
  onBack,
}: Props) {
  const [novel, setNovel] = useState<NovelRow | null>(null);
  const [meta, setMeta] = useState<ChapterMeta[]>([]);
  const [loaded, setLoaded] = useState<LoadedChapter[]>([]);
  const [voices, setVoices] = useState<VoiceInfo[]>([]);
  const [deviceVoices, setDeviceVoices] = useState<DeviceVoice[]>([]);
  const [voice, setVoice] = useState("");
  const [savedDialogue, setSavedDialogue] = useState("");
  const dialogue = dialogueVoice(voice, savedDialogue);
  const paceVoice = paceKey(voice, dialogue);
  const [rate, setRate] = useState(0);
  const [pitch, setPitch] = useState(0);
  const [error, setError] = useState("");
  const [sleep, setSleep] = useState<SleepMode>("off");
  // Phone-width popover holding the voice/speed/pitch/sleep controls that
  // live inline in the footer on wider screens.
  const [panel, setPanel] = useState<"voice" | "look" | null>(null);
  // Slide-in chapter list for jumping around without leaving the reader.
  // Opening pushes an overlay marker onto the history (same convention as
  // the app drawer in App.tsx), so the phone's back button closes the panel
  // instead of leaving the reader.
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const chaptersOpenRef = useRef(false);
  // choosing the saved spot from the chapter list
  const [pickingSpot, setPickingSpot] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo?: () => void; action?: string } | null>(null);
  const [nextError, setNextError] = useState("");
  const [hudHidden, setHudHidden] = useState(() => loadReaderSettings().hudHidden);
  const [panelTab, setPanelTab] = useState<"chapters" | "bookmarks">("chapters");
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  // Find bar. Uses the same history-marker convention, so back closes it.
  // Listening view, opened by Play when it is turned on in Settings.
  const [listening, setListening] = useState(false);
  const listeningRef = useRef(false);
  const [nameSheet, setNameSheet] = useState<
    ({ name: string; idx: number; title: string; before: string[] } & Spot) | null
  >(null);
  const [asleep, setAsleep] = useState<SleepLog | null>(null);
  // text is on screen at the saved place
  const [restored, setRestored] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const findOpenRef = useRef(false);
  const [findQuery, setFindQuery] = useState("");
  const [findOrdinal, setFindOrdinal] = useState<number | null>(null);
  const [findIndex, setFindIndex] = useState(0);
  const [findAll, setFindAll] = useState(false);
  const [findResults, setFindResults] = useState<FindResult[] | null>(null);
  const [findSearching, setFindSearching] = useState(false);
  // Offline audio (Edge voices): chapter id -> settings it was downloaded at.
  // the download runs in lib/audioDownloads.ts, so leaving doesn't cancel it.
  const [audioDl, setAudioDl] = useState<Map<number, AudioSettings>>(
    new Map(),
  );
  const [dlNote, setDlNote] = useState("");
  const audioJob = useSyncExternalStore(
    subscribeAudioDownloads,
    getAudioDownloadJob,
  );

  const openChapters = () => {
    if (chaptersOpenRef.current) return;
    window.history.pushState({ overlay: "chapters" }, "");
    setPickingSpot(false);
    chaptersOpenRef.current = true;
    setChaptersOpen(true);
  };
  const closeChapters = () => {
    if (chaptersOpenRef.current) window.history.back();
  };
  const showListening = (on: boolean) => {
    listeningRef.current = on;
    setListening(on);
  };
  const openListening = () => {
    if (listeningRef.current) return;
    window.history.pushState({ overlay: "listen" }, "");
    showListening(true);
  };

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const overlay = (e.state as { overlay?: string } | null)?.overlay;
      const open = overlay === "chapters";
      chaptersOpenRef.current = open;
      setChaptersOpen(open);
      showListening(overlay === "listen");
      if (overlay !== "name") setNameSheet(null);
      if (overlay !== "sleep")
        setAsleep((log) => {
          if (log) clearSleepLog(); // closed with back, don't ask again
          return null;
        });
      // The chapter panel can open on top of the find bar.
      const find = overlay === "find" || (open && findOpenRef.current);
      findOpenRef.current = find;
      setFindOpen(find);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Swipe left from the right edge opens the chapter panel; swipe right on
  // the open panel closes it (mirrors the app drawer gestures in App.tsx).
  const touchRef = useRef<{ x: number; y: number; edge: boolean } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    touchRef.current = {
      x: t.clientX,
      y: t.clientY,
      edge: t.clientX > window.innerWidth - 32,
    };
  };
  const swipeDelta = (e: React.TouchEvent): number | null => {
    const s = touchRef.current;
    touchRef.current = null;
    if (!s) return null;
    const t = e.changedTouches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Math.abs(dx) < 48 || Math.abs(dy) > Math.abs(dx)) return null;
    return dx;
  };
  const onRootTouchEnd = (e: React.TouchEvent) => {
    const wasEdge = touchRef.current?.edge ?? false;
    const dx = swipeDelta(e);
    if (dx !== null && dx < 0 && wasEdge && !chaptersOpenRef.current)
      openChapters();
  };
  const onPanelTouchEnd = (e: React.TouchEvent) => {
    const dx = swipeDelta(e);
    if (dx !== null && dx > 0) closeChapters();
  };

  const rulesRef = useRef<DictRule[]>([]);
  const sleepRef = useRef<SleepMode>("off");
  const sleepTimerRef = useRef<number | undefined>(undefined);
  const sleepChapterRef = useRef<number | null>(null);
  const metaRef = useRef<ChapterMeta[]>([]);
  const novelRef = useRef<NovelRow | null>(null);
  // The chapter ordinal the reader has actually "committed" to as the
  // reading position (drives the completion bar / Continue Reading). Only
  // advances; see the scroll-tracking effect below for the two rules that
  // update it.
  const confirmedOrdinalRef = useRef(0);
  const spotRef = useRef<Spot | null>(null); // what's saved in the library
  const startRef = useRef<Spot | null>(null); // where Play starts after opening or jumping
  const previewedRef = useRef(0); // paragraphs heard outside the saved chapter
  const chapterCache = useRef(new Map<number, Promise<string[] | null>>());
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const topSentinelRef = useRef<HTMLDivElement | null>(null);
  const prependAnchorRef = useRef<{ top: number; height: number } | null>(null);
  const prependingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [rs, setRs] = useState(loadReaderSettings);
  const appTheme = useAppTheme();
  const background = rs.background === "app" ? appTheme : rs.background;
  // new value whenever the text height changes
  const progressKey = useMemo(() => ({}), [loaded, rs.fontSize, rs.lineHeight]);
  const [hidden, setHidden] = useState<HiddenParagraph[]>([]);
  const hiddenRef = useRef<Set<string>>(new Set());
  const [paraMenu, setParaMenu] = useState<
    ({ x: number; y: number; idx: number; text: string; name: string | null } & Spot) | null
  >(null);
  const [undoHide, setUndoHide] = useState<number | null>(null);
  const hiddenSet = useMemo(
    () => new Set(hidden.map((h) => `${h.chapter_idx ?? "*"}|${h.text}`)),
    [hidden],
  );
  hiddenRef.current = hiddenSet;
  /** Hidden here, or hidden everywhere in the book with this exact text. */
  const isHidden = (set: Set<string>, idx: number | undefined, text: string) => {
    const k = hiddenKey(text);
    return set.has(`*|${k}`) || (idx !== undefined && set.has(`${idx}|${k}`));
  };

  const reloadHidden = useCallback(() => {
    fetchHidden(novelId).then(setHidden).catch(() => {});
  }, [novelId]);
  useEffect(() => reloadHidden(), [reloadHidden]);

  /** Load chapter content (DB first, then live from source) and segment it. */
  const ensureChapter = useCallback(
    (ordinal: number): Promise<string[] | null> => {
      const cached = chapterCache.current.get(ordinal);
      if (cached) return cached;

      const p = (async () => {
        const m = metaRef.current[ordinal];
        const n = novelRef.current;
        if (!m || !n) return null;

        const row = await getChapterRow(novelId, m.idx);
        if (!row) return null;
        let content = row.content;
        let title = m.title;
        if (!content) {
          const cc = await getChapterContent(n.source_id, row.chapter_url);
          content = cc.html;
          void saveChapterContent(row.id, content, cc.title);
          // Upgrade synthesized "Chapter N" placeholders with the real title.
          if (cc.title && cc.title !== title) {
            title = cc.title;
            metaRef.current = metaRef.current.map((c, i) =>
              i === ordinal ? { ...c, title: cc.title! } : c,
            );
            setMeta(metaRef.current);
          }
        }
        const segments = segmentChapter(content);
        setLoaded((prev) =>
          prev.some((c) => c.ordinal === ordinal)
            ? prev
            : [...prev, { ordinal, idx: m.idx, title, segments }].sort(
                (a, b) => a.ordinal - b.ordinal,
              ),
        );
        return segments;
      })();
      // Allow retry after transient failures (e.g. offline).
      p.catch(() => chapterCache.current.delete(ordinal));
      chapterCache.current.set(ordinal, p);
      return p;
    },
    [novelId],
  );

  const player = usePlayer({
    voice,
    dialogue,
    rate,
    pitch,
    // Hidden paragraphs become blank, which the player skips; indices stay stable.
    getSegments: (ordinal) =>
      ensureChapter(ordinal).then(
        (segs) =>
          segs &&
          segs.map((t) =>
            isHidden(hiddenRef.current, metaRef.current[ordinal]?.idx, t) ? "" : t,
          ),
      ),
    transform: (text) => applyRules(text, rulesRef.current),
    onSpoken: (text, ms) => recordPace(paceVoice, text, rate, ms),
    onSegmentStart: ({ chapter, segment }) => {
      const m = metaRef.current[chapter];
      if (m) trailRef.current.push({ at: Date.now(), idx: m.idx, segment });
      // Only persist position for the confirmed current chapter, or the
      // chapter immediately after it (a natural continuation). Playing a
      // segment in some other, jumped-to chapter is just a preview at first;
      // a later chapter is saved once enough of it was heard, or its end was
      // scrolled to (handled below).
      const confirmed = confirmedOrdinalRef.current;
      const near = chapter === confirmed || chapter === confirmed + 1;
      if (near || (chapter > confirmed && ++previewedRef.current > PREVIEW_PARAGRAPHS))
        saveSpot(chapter, segment);
      // "End of chapter" sleep timer: stop when playback crosses into a
      // chapter other than the one armed.
      if (
        sleepRef.current === "chapter" &&
        sleepChapterRef.current !== null &&
        chapter !== sleepChapterRef.current
      ) {
        noteSleep();
        setSleepMode("off");
        playerRef.current.stop();
      }
    },
  });
  const speaking = player.playing && !player.paused;
  const playerRef = useRef(player);
  playerRef.current = player;

  /** Save the reading position. Anything but moving on to the next chapter
   * offers an undo, in case a far chapter was opened by accident. */
  function saveSpot(chapter: number, segment: number, chosen = false) {
    const m = metaRef.current[chapter];
    if (!m) return;
    const from = spotRef.current;
    confirmedOrdinalRef.current = chapter;
    previewedRef.current = 0;
    spotRef.current = { chapter, segment };
    void savePosition(novelId, m.idx, segment);
    const jumped = from && (chapter < from.chapter || chapter > from.chapter + 1);
    if (!jumped && !chosen) return;
    setToast({
      text: `Your spot is now ${m.title}`,
      undo: from
        ? () => {
            spotRef.current = null;
            saveSpot(from.chapter, from.segment);
            void jumpToChapter(from.chapter, () => from.segment);
          }
        : undefined,
    });
  }

  function isOnScreen({ chapter, segment }: Spot): boolean {
    const el = document.querySelector(`[data-seg="${chapter}-${segment}"]`);
    const view = containerRef.current?.getBoundingClientRect();
    if (!el || !view) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > view.top && r.top < view.bottom;
  }

  /** Play or pause. From a full stop, start at the last spot if it's still on
   * screen, else at the top of what's being read. */
  function togglePlay() {
    const p = playerRef.current;
    if (p.playing) {
      p.toggle();
      return;
    }
    const last = [p.pos, startRef.current].find((s) => s && isOnScreen(s));
    const top = visibleSegment();
    if (last) void p.playAt(last.chapter, last.segment);
    else if (top) void p.playAt(top.ordinal, top.segment);
  }

  function changeLook(patch: Partial<ReaderSettings>) {
    const container = containerRef.current;
    const at = visibleSegment();
    const el = at && container?.querySelector(`[data-seg="${at.ordinal}-${at.segment}"]`);
    const topEdge = container?.getBoundingClientRect().top ?? 0;
    const before = el?.getBoundingClientRect();
    flushSync(() => setRs((s) => ({ ...s, ...patch })));
    saveReaderSettings({ ...loadReaderSettings(), ...patch });
    if (!container || !el || !before) return;
    // the text reflows; keep the line at the top edge where it was
    const part = Math.max(0, (topEdge - before.top) / before.height);
    const after = el.getBoundingClientRect();
    container.scrollTop += after.top + part * after.height - (before.top + part * before.height);
  }

  function setHud(hide: boolean) {
    const container = containerRef.current;
    const before = container?.getBoundingClientRect().top ?? 0;
    flushSync(() => {
      setPanel(null);
      setHudHidden(hide);
    });
    // the bars resize the page; keep the text where it was
    if (container) container.scrollTop += container.getBoundingClientRect().top - before;
    saveReaderSettings({ ...loadReaderSettings(), hudHidden: hide });
  }

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 12_000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // what was read aloud since Play, for "Where did you fall asleep?"
  const trailRef = useRef<TrailPoint[]>([]);
  const lastTouchRef = useRef(Date.now());
  const stoppedAtRef = useRef(0);
  useEffect(() => {
    if (!player.playing) trailRef.current = [];
  }, [player.playing]);

  /** The sleep timer is about to stop the voice. */
  function noteSleep() {
    const p = playerRef.current;
    if (!loadReaderSettings().askAsleep || !p.playing || p.paused) return;
    const stoppedAt = Date.now();
    const moments = sleepMoments(trailRef.current, lastTouchRef.current, stoppedAt);
    if (!moments) return;
    stoppedAtRef.current = stoppedAt;
    saveSleepLog({ novelId, stoppedAt, moments });
    window.setTimeout(offerSleepLog, AWAKE_MS + 1000);
  }

  /** Ask where you fell asleep, unless you were still around when the voice stopped. */
  function offerSleepLog(): boolean {
    const log = loadSleepLog(novelId);
    if (!log || document.hidden || window.history.state?.overlay === "sleep") return false;
    if (Date.now() - log.stoppedAt < AWAKE_MS) {
      clearSleepLog();
      return false;
    }
    window.history.pushState({ overlay: "sleep" }, "");
    setAsleep(log);
    return true;
  }

  useEffect(() => {
    const touched = () => {
      lastTouchRef.current = Date.now();
      if (Date.now() - stoppedAtRef.current < AWAKE_MS) clearSleepLog();
    };
    const onShow = () => {
      if (!document.hidden) offerSleepLog();
    };
    const offMedia = onMediaAction(touched);
    const offKeys = listen("media-control", touched);
    window.addEventListener("pointerdown", touched, true);
    window.addEventListener("keydown", touched, true);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      offMedia();
      void offKeys.then((off) => off());
      window.removeEventListener("pointerdown", touched, true);
      window.removeEventListener("keydown", touched, true);
      document.removeEventListener("visibilitychange", onShow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novelId]);

  function goOnFrom(m: SleepMoment) {
    const chapter = metaRef.current.findIndex((c) => c.idx === m.idx);
    clearSleepLog();
    // the listening view can be open underneath
    window.history.go(listeningRef.current ? -2 : -1);
    if (chapter < 0) return;
    void jumpToChapter(chapter, () => m.segment);
    saveSpot(chapter, m.segment, true);
  }

  function setSleepMode(mode: SleepMode) {
    lastTouchRef.current = Date.now();
    window.clearTimeout(sleepTimerRef.current);
    sleepChapterRef.current = null;
    sleepRef.current = mode;
    setSleep(mode);
    if (mode === "15" || mode === "30" || mode === "60") {
      sleepTimerRef.current = window.setTimeout(
        () => {
          noteSleep();
          sleepRef.current = "off";
          setSleep("off");
          playerRef.current.stop();
        },
        Number(mode) * 60_000,
      );
    } else if (mode === "chapter") {
      sleepChapterRef.current =
        playerRef.current.pos?.chapter ?? loaded[0]?.ordinal ?? null;
    }
  }

  // Clear any pending sleep timer on unmount.
  useEffect(() => () => window.clearTimeout(sleepTimerRef.current), []);

  function releasePrepend() {
    prependingRef.current = false;
    setLoaded((prev) => [...prev]); // re-arms the top sentinel
  }

  /** Replace the loaded window of chapters with the picked one. Jumping is
   * a preview; the saved reading position only moves once the reader
   * actually reads through (the usual commit rules). */
  async function jumpToChapter(
    ordinal: number,
    segmentOf?: (segments: string[]) => number | undefined,
    block?: ScrollLogicalPosition,
  ) {
    closeChapters();
    playerRef.current.stop(true);
    startRef.current = { chapter: ordinal, segment: 0 };
    previewedRef.current = 0;
    const before = { loaded, top: containerRef.current?.scrollTop ?? 0 };
    setNextError("");
    chapterCache.current.clear();
    setLoaded([]);
    // A previous-chapter load landing mid-jump would restore a stale scroll
    // position over the target, so hold it off until the scroll is done.
    prependingRef.current = segmentOf !== undefined;
    let segments: string[] | null;
    try {
      segments = await ensureChapter(ordinal);
    } catch (e) {
      // not downloaded and unreachable: go back to what was on screen
      setLoaded(before.loaded);
      setToast({ text: `Could not open that chapter. ${e}` });
      requestAnimationFrame(() => {
        if (containerRef.current) containerRef.current.scrollTop = before.top;
        releasePrepend();
      });
      return;
    }
    const segment = segments ? segmentOf?.(segments) : undefined;
    if (segment !== undefined) {
      startRef.current = { chapter: ordinal, segment };
      await scrollToSegment(ordinal, segment, block);
      releasePrepend();
      return;
    }
    if (segmentOf) releasePrepend();
    requestAnimationFrame(() => {
      const container = containerRef.current;
      if (container) container.scrollTop = 0;
    });
  }

  /** The paragraph at the top of the screen, or `down` of the way below it. */
  function visibleSegment(down = 0): { ordinal: number; segment: number } | null {
    const container = containerRef.current;
    if (!container) return null;
    const view = container.getBoundingClientRect();
    const line = view.top + Math.max(24, view.height * down);
    for (const el of container.querySelectorAll<HTMLElement>("[data-seg]")) {
      if (el.getBoundingClientRect().bottom > line) {
        const [ordinal, segment] = el.dataset.seg!.split("-").map(Number);
        return { ordinal, segment };
      }
    }
    return null;
  }

  const refreshBookmarks = useCallback(() => {
    fetchBookmarks(novelId)
      .then(setBookmarks)
      .catch(() => {});
  }, [novelId]);

  useEffect(() => {
    refreshBookmarks();
  }, [refreshBookmarks]);

  async function openParaMenu(e: React.MouseEvent, ch: LoadedChapter, segment: number) {
    e.preventDefault();
    const text = ch.segments[segment];
    const { clientX: x, clientY: y } = e;
    const offset = textOffsetAt(e.currentTarget, x, y);
    const name =
      offset === null
        ? null
        : await Promise.race([
            nameAt(novelId, ch.idx, text, offset).catch(() => null),
            new Promise<null>((done) => window.setTimeout(() => done(null), NAME_WAIT_MS)),
          ]);
    setParaMenu({ x, y, idx: ch.idx, chapter: ch.ordinal, segment, text, name });
  }

  function openName() {
    const m = paraMenu;
    setParaMenu(null);
    const ch = m && loaded.find((c) => c.ordinal === m.chapter);
    if (!m?.name || !ch) return;
    window.getSelection()?.removeAllRanges(); // left by the long press
    window.history.pushState({ overlay: "name" }, "");
    setNameSheet({
      name: m.name,
      idx: m.idx,
      title: ch.title,
      before: ch.segments.slice(0, m.segment),
      chapter: m.chapter,
      segment: m.segment,
    });
  }

  /** Look at an earlier place; the saved spot stays, and the toast leads back. */
  function visit(idx: number, segment: number | null, name: string) {
    const from = nameSheet;
    const chapter = metaRef.current.findIndex((c) => c.idx === idx);
    window.history.back();
    if (!from || chapter < 0) return;
    void jumpToChapter(
      chapter,
      (segments) => segment ?? Math.max(0, segments.findIndex((t) => t.includes(name))),
    ).then(() =>
      setToast({
        text: `Looking at ${metaRef.current[chapter].title}`,
        action: "Go back",
        undo: () => void jumpToChapter(from.chapter, () => from.segment),
      }),
    );
  }

  async function hide(scope: "here" | "book") {
    const m = paraMenu;
    setParaMenu(null);
    if (!m) return;
    const id = await hideParagraph(novelId, scope === "here" ? m.idx : null, m.text);
    setUndoHide(id);
    reloadHidden();
  }

  async function unhide(id: number) {
    await unhideParagraph(id);
    setUndoHide((u) => (u === id ? null : u));
    reloadHidden();
  }

  useEffect(() => {
    if (undoHide === null) return;
    const t = setTimeout(() => setUndoHide(null), 8000);
    return () => clearTimeout(t);
  }, [undoHide]);

  /** Visible words per loaded chapter (hidden paragraphs excluded). */
  const wordsByOrdinal = useMemo(() => {
    const m = new Map<number, number>();
    for (const ch of loaded)
      m.set(
        ch.ordinal,
        ch.segments.reduce((n, t) => (isHidden(hiddenSet, ch.idx, t) ? n : n + countWords(t)), 0),
      );
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, hiddenSet]);

  /** Speaking time per paragraph at 1.0x; 0 for ones that aren't read out. */
  const speechByOrdinal = useMemo(
    () =>
      new Map(
        loaded.map((ch) => [
          ch.ordinal,
          ch.segments.map((t) =>
            hasSpeakableText(t) && !isHidden(hiddenSet, ch.idx, t) ? paragraphMs(t) : 0,
          ),
        ]),
      ),
    [loaded, hiddenSet],
  );

  const listenLeft = (ordinal: number, percent: number): number => {
    const speech = speechByOrdinal.get(ordinal) ?? [];
    const sum = (list: number[]) => list.reduce((n, ms) => n + ms, 0);
    // while playing, count from the spoken paragraph instead of the scroll
    const ms =
      rs.chapterTimeMode !== "left"
        ? sum(speech)
        : player.playing && player.pos?.chapter === ordinal
          ? sum(speech.slice(player.pos.segment))
          : sum(speech) * (1 - percent / 100);
    return listenMinutes(ms, paceVoice, rate);
  };

  const chapterInfoLines = (ordinal: number, percent: number): string[] => {
    const words = wordsByOrdinal.get(ordinal);
    const left = rs.chapterTimeMode === "left";
    const timed = words === undefined ? 0 : left ? words * (1 - percent / 100) : words;
    const suffix = left ? " left" : "";
    return rs.chapterInfo
      .filter((i) => i.on)
      .flatMap((i): string[] => {
        if (i.key === "percent") return [`${percent}%`];
        if (words === undefined) return [];
        if (i.key === "words") return [formatWords(words)];
        if (i.key === "read") return [`${formatMinutes(timed / rs.readingWpm)} read${suffix}`];
        return [`${formatMinutes(listenLeft(ordinal, percent))} listen${suffix}`];
      });
  };

  const bookmarkedKeys = useMemo(
    () => new Set(bookmarks.map((b) => `${b.chapter_idx}-${b.segment}`)),
    [bookmarks],
  );

  /** Bookmarks what's being spoken, else what's at the top of the screen. */
  async function toggleBookmark() {
    const p = playerRef.current;
    const spot =
      p.playing && p.pos
        ? { ordinal: p.pos.chapter, segment: p.pos.segment }
        : visibleSegment();
    const ch = spot && loaded.find((c) => c.ordinal === spot.ordinal);
    if (!spot || !ch) return;
    const existing = bookmarks.find(
      (b) => b.chapter_idx === ch.idx && b.segment === spot.segment,
    );
    if (existing) await deleteBookmark(existing.id);
    else
      await addBookmark(
        novelId,
        ch.idx,
        spot.segment,
        ch.segments[spot.segment].slice(0, BOOKMARK_EXCERPT_CHARS),
      );
    refreshBookmarks();
  }

  function openBookmark(b: Bookmark) {
    const ordinal = metaRef.current.findIndex((c) => c.idx === b.chapter_idx);
    // To the top, where the bookmark button looks, so it can undo this one.
    if (ordinal >= 0) void jumpToChapter(ordinal, () => b.segment, "start");
  }

  function openFind() {
    if (findOpenRef.current) {
      document.getElementById("reader-find")?.focus();
      return;
    }
    window.history.pushState({ overlay: "find" }, "");
    findOpenRef.current = true;
    setFindOrdinal(visibleSegment(0.5)?.ordinal ?? null);
    setFindOpen(true);
  }
  const closeFind = () => {
    if (findOpenRef.current) window.history.back();
  };

  const findSegments = loaded.find((c) => c.ordinal === findOrdinal)?.segments;
  const matches = useMemo(
    () =>
      findOpen && !findAll && findSegments
        ? findMatches(findSegments, findQuery)
        : [],
    [findOpen, findAll, findSegments, findQuery],
  );
  const matchesBySegment = useMemo(() => {
    const map = new Map<number, (FindMatch & { index: number })[]>();
    matches.forEach((m, index) => {
      const list = map.get(m.segment) ?? [];
      list.push({ ...m, index });
      map.set(m.segment, list);
    });
    return map;
  }, [matches]);

  useEffect(() => {
    setFindIndex(0);
    if (matches[0] && findOrdinal !== null)
      scrollToSegment(findOrdinal, matches[0].segment);
  }, [matches, findOrdinal]);

  function stepFind(delta: 1 | -1) {
    if (matches.length === 0 || findOrdinal === null) return;
    const next = (findIndex + delta + matches.length) % matches.length;
    setFindIndex(next);
    scrollToSegment(findOrdinal, matches[next].segment);
  }

  function changeFindQuery(q: string) {
    setFindQuery(q);
    // The middle, since a match near a chapter's start scrolls to center.
    setFindOrdinal(visibleSegment(0.5)?.ordinal ?? null);
  }

  // Scans every downloaded chapter, so wait for a pause in typing.
  useEffect(() => {
    const q = findQuery.trim();
    setFindResults(null);
    if (!findOpen || !findAll || q.length < 2) return;
    let stale = false;
    setFindSearching(true);
    const timer = window.setTimeout(() => {
      findInChapters(novelId, q)
        .then((r) => {
          if (!stale) setFindResults(r);
        })
        .catch(() => {
          if (!stale) setFindResults([]);
        })
        .finally(() => {
          if (!stale) setFindSearching(false);
        });
    }, 350);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [findOpen, findAll, findQuery, novelId]);

  function openFindResult(r: FindResult) {
    const ordinal = metaRef.current.findIndex((c) => c.idx === r.idx);
    if (ordinal < 0) return;
    setFindAll(false);
    setFindOrdinal(ordinal);
    void jumpToChapter(ordinal, (segments) => findMatches(segments, findQuery)[0]?.segment);
  }

  const refreshAudioDl = useCallback(() => {
    fetchAudioDownloads(novelId)
      .then((rows) =>
        setAudioDl(
          new Map(
            rows.map((r) => [
              r.chapter_id,
              { voice: r.voice, dialogue: r.dialogue_voice, rate: r.rate, pitch: r.pitch },
            ]),
          ),
        ),
      )
      .catch(() => {});
  }, [novelId]);

  // Load which chapters already have offline audio, and at what settings.
  // re-runs as the download manager finishes chapters.
  useEffect(() => {
    refreshAudioDl();
  }, [refreshAudioDl, audioJob?.revision]);

  // Only Edge voices download; device voices already speak offline.
  const canDownloadAudio = !!voice && !isDeviceVoice(voice);
  const audioMatchesCurrent = (s: AudioSettings | undefined): boolean =>
    !!s && s.voice === voice && s.dialogue === dialogue && s.rate === rate && s.pitch === pitch;
  const audioBusy = audioJob?.state === "running";

  /** `count` is how many still-missing chapters from the current position to
   * take; null means all of them. */
  function startAudioBatch(count: number | null): void {
    const n = novelRef.current;
    if (!n || !canDownloadAudio) return;
    const start = playerRef.current.pos?.chapter ?? confirmedOrdinalRef.current;
    let list = metaRef.current
      .slice(start)
      .filter((m) => !audioMatchesCurrent(audioDl.get(m.id)));
    if (count !== null) list = list.slice(0, count);
    setDlNote("");
    void startAudioDownload(
      n,
      list,
      { voice, dialogue, rate, pitch },
      rulesRef.current,
    ).then((ok) => {
      if (!ok) setDlNote("Another audio download is already running.");
    });
  }

  /** single chapter, through the same manager. */
  function downloadOneAudio(m: ChapterMeta): void {
    const n = novelRef.current;
    if (!n || !canDownloadAudio) return;
    setDlNote("");
    void startAudioDownload(
      n,
      [m],
      { voice, dialogue, rate, pitch },
      rulesRef.current,
    ).then((ok) => {
      if (!ok) setDlNote("Another audio download is already running.");
    });
  }

  function changeDialogue(v: string) {
    setSavedDialogue(v);
    if (v && [...audioDl.values()].some((s) => s.voice === voice && !s.dialogue))
      setToast({
        text: "Audio you already downloaded still plays offline, in one voice. Download it again to have both.",
      });
  }

  // When the chapter panel opens, scroll its list to the current chapter.
  useEffect(() => {
    if (!chaptersOpen || panelTab !== "chapters") return;
    const target = playerRef.current.pos?.chapter ?? confirmedOrdinalRef.current;
    requestAnimationFrame(() => {
      document
        .querySelector(`[data-ch="${target}"]`)
        ?.scrollIntoView({ block: "center" });
    });
  }, [chaptersOpen, panelTab]);

  // The device TTS engine initializes asynchronously at app start; if the
  // reader opened first, pick up its voice list once it's ready.
  useEffect(() => {
    if (!hasDeviceTts()) return;
    return onDeviceTtsReady(() =>
      setDeviceVoices(
        listDeviceVoices().filter(
          (v) => v.locale.toLowerCase().startsWith("en") && !v.network,
        ),
      ),
    );
  }, []);

  /** Explicit play/pause from media keys: only toggle when it changes state. */
  function playOrPause(want: "play" | "pause") {
    const p = playerRef.current;
    const active = p.playing && !p.paused;
    if ((want === "play") !== active) togglePlay();
  }

  // OS media keys (SMTC/MPRIS) → player actions.
  useEffect(() => {
    const unlisten = listen<string>("media-control", (e) => {
      const p = playerRef.current;
      if (e.payload === "toggle") togglePlay();
      else if (e.payload === "play" || e.payload === "pause")
        playOrPause(e.payload);
      else if (e.payload === "next") p.next();
      else if (e.payload === "prev") p.prev();
      else if (e.payload === "stop") p.stop();
    });
    return () => {
      void unlisten.then((f) => f());
    };
  }, []);

  // Android notification / lock-screen buttons → player actions.
  useEffect(
    () =>
      onMediaAction((a) => {
        const p = playerRef.current;
        if (a === "toggle") togglePlay();
        else if (a === "play" || a === "pause") playOrPause(a);
        else if (a === "next") p.next();
        else if (a === "prev") p.prev();
        else if (a === "stop") p.stop();
      }),
    [],
  );

  // Book cover for the Android notification.
  useEffect(() => {
    const src = novel?.shelf_cover || novel?.cover_url;
    if (!novel || !hasNativeMedia()) return;
    playbackCover("");
    if (!src) return;
    let stale = false;
    (src.startsWith("data:") ? Promise.resolve(src) : fetchImage(src))
      .then((data) => {
        if (!stale) playbackCover(data);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [novel]);

  // Android can come back to an unpainted page until something scrolls.
  useEffect(() => {
    const onShow = () => {
      if (document.hidden) return;
      requestAnimationFrame(() => {
        const container = containerRef.current;
        if (!container) return;
        const step = container.scrollTop > 0 ? -1 : 1;
        container.scrollTop += step;
        requestAnimationFrame(() => (container.scrollTop -= step));
      });
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, []);

  useEffect(() => {
    if (!listening) screenColor(BACKGROUNDS[background].page);
  }, [background, listening]);

  // The home screen widget, now and when you leave or come back.
  useEffect(() => {
    if (!novel) return;
    const sync = () => void syncWidget(novelId).catch(() => {});
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [novel, novelId, player.pos?.chapter, speaking]);

  // Remove the playback notification when the reader closes.
  useEffect(() => () => playbackStop(), []);

  // Keep the OS media overlay (desktop) and the Android playback
  // notification in sync with what's playing.
  useEffect(() => {
    if (!novel) return;
    const chapterTitle = player.pos
      ? (metaRef.current[player.pos.chapter]?.title ?? "")
      : "";
    void mediaUpdate(
      novel.title,
      chapterTitle,
      player.playing && !player.paused,
      novel.cover_url,
    );
    if (player.playing) {
      playbackUpdate(novel.title, chapterTitle, !player.paused);
    } else {
      playbackStop();
    }
  }, [novel, player.pos, player.playing, player.paused]);

  // Initial load: novel, chapter list, voices, TTS settings, start position.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Voice listing needs the network, so it runs alongside the chapter
        // load instead of holding the text back; offline it must not take
        // the whole reader down; device voices still work.
        const voicesP = listVoices().catch(() => [] as VoiceInfo[]);
        const [n, chapters, rules] = await Promise.all([
          fetchNovel(novelId),
          fetchChapterMeta(novelId),
          fetchRules(novelId),
        ]);
        if (cancelled) return;
        rulesRef.current = rules;
        novelRef.current = n;
        metaRef.current = chapters;
        setNovel(n);
        setMeta(chapters);
        void touchLastRead(novelId);

        const dev = hasDeviceTts()
          ? listDeviceVoices().filter(
              (v) => v.locale.toLowerCase().startsWith("en") && !v.network,
            )
          : [];
        setDeviceVoices(dev);
        // A saved device voice stays selected even before the engine has
        // reported its voice list; the engine falls back to its default if
        // the exact voice is gone. A saved Edge voice is trusted until the
        // list arrives.
        const savedName = n.tts_voice ?? "";
        const savedDevice = isDeviceVoice(savedName) && hasDeviceTts();
        if (savedName && (savedDevice || !isDeviceVoice(savedName)))
          setVoice(savedName);
        setSavedDialogue(n.tts_dialogue_voice ?? "");
        setRate(n.tts_rate ?? 0);
        setPitch(n.tts_pitch ?? 0);

        void voicesP.then((allVoices) => {
          if (cancelled) return;
          const en = allVoices.filter((v) => v.locale.startsWith("en-"));
          setVoices(en);
          // the service dropped the voice: one voice reads everything again
          const spoken = n.tts_dialogue_voice ?? "";
          if (en.length && spoken && !isDeviceVoice(spoken) && !en.some((v) => v.name === spoken))
            setSavedDialogue("");
          if (savedDevice || en.some((v) => v.name === savedName)) return;
          // offline with a saved Edge voice: keep it, its downloaded audio
          // may still play.
          if (savedName && !isDeviceVoice(savedName) && en.length === 0) return;
          const aria = en.find((v) => v.short_name === "en-US-AriaNeural");
          setVoice(
            (aria ?? en[0])?.name ??
              (dev[0] ? DEVICE_VOICE_PREFIX + dev[0].name : ""),
          );
        });

        const wantIdx = startChapterIdx ?? n.last_read_chapter;
        let ordinal = chapters.findIndex((c) => c.idx === wantIdx);
        if (ordinal < 0) ordinal = 0;
        confirmedOrdinalRef.current = ordinal;
        const saved = chapters.findIndex((c) => c.idx === n.last_read_chapter);
        spotRef.current =
          saved < 0 ? null : { chapter: saved, segment: n.last_read_segment ?? 0 };
        // same hold as in jumpToChapter, or the chapter above lands mid-restore
        prependingRef.current = true;
        await ensureChapter(ordinal);

        // Restore exact position: scroll the saved segment into view.
        const seg = startSegment ?? n.last_read_segment ?? 0;
        startRef.current = { chapter: ordinal, segment: seg };
        await scrollToSegment(ordinal, seg);
        releasePrepend();
        if (cancelled) return;
        // only if the place is still where the timer left it
        const stop = loadSleepLog(novelId)?.moments.slice(-1)[0];
        const ahead = stop && saved - chapters.findIndex((c) => c.idx === stop.idx);
        const asked = ordinal === saved && (ahead === 0 || ahead === 1) && offerSleepLog();
        if (!asked) setRestored(true);
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [novelId, startChapterIdx, startSegment, ensureChapter]);

  // opened from the widget's Play button
  const playedRef = useRef(false);
  useEffect(() => {
    if (!play || !restored || !voice || playedRef.current) return;
    playedRef.current = true;
    togglePlay();
    if (rs.listenScreen) openListening();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [play, restored, voice]);

  // Scroll UP: top sentinel loads the previous chapter; scroll position is
  // anchored (see useLayoutEffect below) so the view doesn't jump.
  useEffect(() => {
    const el = topSentinelRef.current;
    const container = containerRef.current;
    if (!el || !container || loaded.length === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting || prependingRef.current) return;
        const first = loaded[0];
        if (first.ordinal === 0) return;
        prependingRef.current = true;
        prependAnchorRef.current = {
          top: container.scrollTop,
          height: container.scrollHeight,
        };
        void ensureChapter(first.ordinal - 1)
          .catch(() => {
            prependAnchorRef.current = null;
          })
          .finally(() => {
            prependingRef.current = false;
          });
      },
      { root: container, rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [loaded, ensureChapter]);

  // After a prepend or trim renders, restore the visual position.
  useLayoutEffect(() => {
    const container = containerRef.current;
    const anchor = prependAnchorRef.current;
    if (!container || !anchor) return;
    const delta = container.scrollHeight - anchor.height;
    if (delta !== 0) container.scrollTop = anchor.top + delta;
    prependAnchorRef.current = null;
  }, [loaded]);

  // unmount chapters left far behind while playing, so a long session stops
  // piling up dom. only while playing, since a reader may scroll back.
  useEffect(() => {
    const container = containerRef.current;
    if (!player.playing || loaded.length <= KEEP_LOADED || !container) return;
    if (prependingRef.current) return;
    const current = player.pos?.chapter ?? confirmedOrdinalRef.current;
    const keepFrom = current - KEEP_BEHIND;
    if (loaded[0].ordinal >= keepFrom) return;
    // only drop what has scrolled off the top; a visible boundary means they
    // scrolled back to re-read.
    const boundary = container.querySelector<HTMLElement>(
      `[data-chapter-start="${keepFrom}"]`,
    );
    if (
      !boundary ||
      boundary.getBoundingClientRect().top >
        container.getBoundingClientRect().top
    )
      return;

    prependAnchorRef.current = {
      top: container.scrollTop,
      height: container.scrollHeight,
    };
    for (const c of loaded) {
      if (c.ordinal < keepFrom) chapterCache.current.delete(c.ordinal);
    }
    setLoaded((prev) => prev.filter((c) => c.ordinal >= keepFrom));
  }, [loaded, player.playing, player.pos]);

  // Track reading position from scrolling alone (not just TTS playback), with
  // two rules so a stray click into a far-off chapter can't clobber it:
  //  1. Reaching the true end of a chapter commits it as the current one.
  //  2. Scrolling from the confirmed chapter into the very next one commits
  //     that next chapter immediately; a natural continuation, not a jump.
  // The position only ever advances, never regresses (e.g. re-reading an
  // earlier chapter to its end doesn't roll progress backwards).
  useEffect(() => {
    const container = containerRef.current;
    if (!container || loaded.length === 0) return;

    const commit = (ordinal: number) => {
      if (!Number.isFinite(ordinal) || ordinal <= confirmedOrdinalRef.current)
        return;
      saveSpot(ordinal, 0);
    };

    const startIo = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const ordinal = Number((e.target as HTMLElement).dataset.chapterStart);
          if (ordinal === confirmedOrdinalRef.current + 1) commit(ordinal);
        }
      },
      { root: container, rootMargin: "-45% 0px -45% 0px" },
    );
    const endIo = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const ordinal = Number((e.target as HTMLElement).dataset.chapterEnd);
          // opening a chapter also shows the end of the one before it
          if (e.isIntersecting && ordinal >= (startRef.current?.chapter ?? 0)) commit(ordinal);
        }
      },
      { root: container },
    );

    container
      .querySelectorAll<HTMLElement>("[data-chapter-start]")
      .forEach((el) => startIo.observe(el));
    container
      .querySelectorAll<HTMLElement>("[data-chapter-end]")
      .forEach((el) => endIo.observe(el));

    return () => {
      startIo.disconnect();
      endIo.disconnect();
    };
  }, [loaded, novelId]);

  // Infinite scroll: sentinel near the bottom loads the next chapter.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || loaded.length === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          const last = loaded[loaded.length - 1];
          if (last.ordinal + 1 < metaRef.current.length)
            ensureChapter(last.ordinal + 1).then(
              () => setNextError(""),
              (e) => setNextError(String(e)),
            );
        }
      },
      { root: containerRef.current, rootMargin: "600px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [loaded, ensureChapter]);

  // Auto-prefetch: silently download the next few chapters' content in the
  // background as the reading frontier advances, so an offline moment
  // doesn't hit a "not downloaded" wall. Off by default (Settings).
  useEffect(() => {
    if (rs.prefetch <= 0 || loaded.length === 0) return;
    const n = novelRef.current;
    if (!n) return;
    const lastOrdinal = loaded[loaded.length - 1].ordinal;
    let cancelled = false;
    (async () => {
      for (let o = lastOrdinal + 1; o <= lastOrdinal + rs.prefetch; o++) {
        if (cancelled) return;
        const m = metaRef.current[o];
        if (!m) break;
        try {
          const row = await getChapterRow(novelId, m.idx);
          if (cancelled || !row || row.content) continue;
          const cc = await getChapterContent(n.source_id, row.chapter_url);
          if (cancelled) return;
          await saveChapterContent(row.id, cc.html, cc.title);
        } catch {
          return; // offline / rate-limited / no live source; stop silently
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loaded, novelId, rs.prefetch]);

  // Auto-scroll: keep the active segment centered while playing.
  useEffect(() => {
    const pos = player.pos;
    if (!pos || !player.playing) return;
    const follow = (behavior: ScrollBehavior) =>
      document
        .querySelector(`[data-seg="${pos.chapter}-${pos.segment}"]`)
        ?.scrollIntoView({ block: "center", behavior });
    follow(document.hidden ? "auto" : "smooth");
    // a locked phone draws no frames, so the smooth scroll may never run
    window.setTimeout(() => {
      if (playerRef.current.pos === pos && !isOnScreen(pos)) follow("auto");
    }, 700);
  }, [player.pos, player.playing]);

  // Persist per-novel TTS settings; restart current segment on change.
  useEffect(() => {
    if (!voice || !novel) return;
    void saveTtsSettings(novelId, voice, savedDialogue, rate, pitch);
    const t = window.setTimeout(() => playerRef.current.refresh(), VOICE_CHANGE_DELAY_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice, savedDialogue, rate, pitch]);

  // Keyboard shortcuts (implementation.md §6).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && rs.findEnabled) {
        e.preventDefault();
        openFind();
        return;
      }
      if (e.target instanceof HTMLElement && e.target.closest("input,select,textarea"))
        return;
      const p = playerRef.current;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === "h" && !e.ctrlKey && !e.metaKey && !e.altKey)
        setHud(!hudHidden);
      else if (e.key === "ArrowRight") p.next();
      else if (e.key === "ArrowLeft") p.prev();
      else if (e.key === "Escape") {
        if (listeningRef.current || ["name", "sleep"].includes(window.history.state?.overlay)) {
          window.history.back();
          return;
        }
        if (findOpenRef.current) {
          closeFind();
          return;
        }
        if (hudHidden) {
          setHud(false);
          return;
        }
        p.stop();
        onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onBack, rs.findEnabled, hudHidden]);

  if (error)
    return (
      <div className="p-8 text-red-400">
        <button onClick={onBack} className="mb-4 text-zinc-400 hover:text-zinc-100">
          Back
        </button>
        <p>{error}</p>
      </div>
    );

  const active = player.pos;
  const activeSpeech = (active && speechByOrdinal.get(active.chapter)) || [];
  const spokenSegments = (
    loaded.find((c) => c.ordinal === active?.chapter)?.segments ?? []
  ).map((t, i) => (activeSpeech[i] ? t : ""));
  const spokenMinutes = (from: number, to?: number) =>
    listenMinutes(activeSpeech.slice(from, to).reduce((n, ms) => n + ms, 0), paceVoice, rate);
  const showBookmarks = rs.bookmarksEnabled && panelTab === "bookmarks";

  // Shared by the desktop inline selects and the phone popover selects.
  const voiceOptions = (only?: "edge" | "device") => (
    <>
      {voices.length > 0 && only !== "device" && (
        <optgroup label="Edge voices (online)">
          {voices.map((v) => (
            <option key={v.short_name} value={v.name}>
              {v.short_name}
            </option>
          ))}
        </optgroup>
      )}
      {deviceVoices.length > 0 && only !== "edge" && (
        <optgroup label="Device voices (offline)">
          {deviceVoices.map((d) => (
            <option key={d.name} value={DEVICE_VOICE_PREFIX + d.name}>
              {d.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  return (
    <div
      className="flex h-screen flex-col"
      style={backgroundVars(background)}
      onTouchStart={onTouchStart}
      onTouchEnd={onRootTouchEnd}
    >
      {/* Top bar */}
      <header
        className={`${hudHidden ? "hidden" : "flex"} items-center gap-1 border-b border-zinc-800 bg-zinc-900 px-2 py-2 md:gap-3 md:px-4`}
      >
        <button
          onClick={() => {
            // Back pops the find marker first, same as the phone's back button.
            if (findOpenRef.current) {
              closeFind();
              return;
            }
            player.stop();
            onBack();
          }}
          className="rounded px-3 py-2 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          Back
        </button>
        <div className="min-w-0 flex-1 truncate text-sm font-medium">
          {novel?.title}
        </div>
        {rs.findEnabled && (
          <button
            onClick={openFind}
            className={`shrink-0 rounded p-2.5 hover:bg-zinc-800 ${
              findOpen ? "text-orange-500" : "text-zinc-400"
            }`}
            title="Find in chapter (Ctrl+F)"
            aria-label="Find in chapter"
          >
            <SearchIcon />
          </button>
        )}
        {rs.bookmarksEnabled && (
          <button
            onClick={() => void toggleBookmark()}
            className="shrink-0 rounded p-2.5 text-zinc-400 hover:bg-zinc-800"
            title="Bookmark or un-bookmark this paragraph"
            aria-label="Toggle bookmark"
          >
            <BookmarkIcon />
          </button>
        )}
        <button
          onClick={() => setHud(true)}
          className="shrink-0 rounded p-2.5 text-zinc-400 hover:bg-zinc-800"
          title="Hide controls (H)"
          aria-label="Hide controls"
        >
          <ExpandIcon />
        </button>
        <button
          onClick={openChapters}
          className="shrink-0 rounded px-3 py-2 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          Chapters
        </button>
      </header>

      {findOpen && (
        <FindBar
          query={findQuery}
          current={findIndex}
          total={matches.length}
          allChapters={findAll}
          results={findResults}
          searching={findSearching}
          onQuery={changeFindQuery}
          onStep={stepFind}
          onAllChapters={setFindAll}
          onPick={openFindResult}
          onClose={closeFind}
        />
      )}

      {/* Chapter list panel */}
      {chaptersOpen && (
        <div
          className="fixed inset-0 z-50"
          onClick={closeChapters}
          onTouchStart={onTouchStart}
          onTouchEnd={onPanelTouchEnd}
        >
          <div className="absolute inset-0 bg-black/60" />
          <div
            onClick={(e) => e.stopPropagation()}
            className="drawer-panel absolute right-0 top-0 flex h-full w-80 max-w-[85vw] flex-col border-l border-zinc-800 bg-zinc-900"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
              {rs.bookmarksEnabled ? (
                <div className="flex gap-4">
                  {(["chapters", "bookmarks"] as const).map((tab) => (
                    <button
                      key={tab}
                      onClick={() => setPanelTab(tab)}
                      className={`font-medium capitalize ${
                        panelTab === tab ? "text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              ) : (
                <h3 className="font-medium">Chapters</h3>
              )}
              <span className="text-xs text-zinc-500">
                {showBookmarks ? bookmarks.length : meta.length}
              </span>
            </div>

            {showBookmarks ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                {bookmarks.length === 0 && (
                  <p className="px-4 py-3 text-sm text-zinc-500">
                    No bookmarks yet. Use the bookmark button in the top bar to
                    mark the paragraph you're on.
                  </p>
                )}
                {bookmarks.map((b) => (
                  <div key={b.id} className="flex items-start gap-1 px-2 hover:bg-zinc-800/60">
                    <button
                      onClick={() => openBookmark(b)}
                      className="min-w-0 flex-1 py-2 pl-2 text-left"
                    >
                      <span className="block truncate text-sm text-zinc-300">
                        {meta.find((m) => m.idx === b.chapter_idx)?.title ?? "Missing chapter"}
                      </span>
                      <span className="line-clamp-2 text-xs text-zinc-500">{b.excerpt}</span>
                    </button>
                    <button
                      onClick={() => void deleteBookmark(b.id).then(refreshBookmarks)}
                      className="mt-1 shrink-0 rounded p-1.5 text-zinc-500 hover:text-zinc-200"
                      title="Remove bookmark"
                      aria-label="Remove bookmark"
                    >
                      <CloseIcon width={14} height={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
            <>
            <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2 text-xs">
              <span className="min-w-0 flex-1 truncate text-zinc-400">
                {pickingSpot
                  ? "Tap the chapter you are on"
                  : `Your spot: ${(spotRef.current && meta[spotRef.current.chapter]?.title) ?? "not started"}`}
              </span>
              {!pickingSpot && spotRef.current && (
                <button
                  onClick={() => {
                    const s = spotRef.current;
                    if (s) void jumpToChapter(s.chapter, () => s.segment);
                  }}
                  className="shrink-0 rounded px-2 py-1 text-zinc-300 hover:bg-zinc-800"
                >
                  Go to
                </button>
              )}
              <button
                onClick={() => setPickingSpot((v) => !v)}
                className="shrink-0 rounded px-2 py-1 text-orange-400 hover:bg-zinc-800"
              >
                {pickingSpot ? "Cancel" : "Change"}
              </button>
            </div>

            {/* Offline audio download (Edge voices only). */}
            {canDownloadAudio ? (
              <div className="border-b border-zinc-800 bg-zinc-950/40">
                <p className="px-4 pt-2 text-[11px] leading-snug text-orange-500">
                  Audio is saved with the current {dialogue ? "voices" : "voice"}, speed and pitch.
                  Changing any of them means downloading again.
                </p>
                {audioBusy ? (
                  <div className="flex items-center gap-2 px-4 py-2 text-xs">
                    <span className="truncate text-zinc-400">
                      {audioJob.novelId === novelId
                        ? `Downloading ${audioJob.done + audioJob.failed + 1}/${audioJob.total}…`
                        : `Busy with ${audioJob.novelTitle}…`}
                    </span>
                    <button
                      onClick={cancelAudioDownload}
                      className="ml-auto shrink-0 rounded px-2 py-1 text-zinc-400 hover:text-zinc-100"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 text-xs">
                    <span className="flex items-center gap-1.5 text-zinc-400">
                      <DownloadIcon width={14} height={14} />
                      From here:
                    </span>
                    {AUDIO_BATCH_SIZES.map((n) => (
                      <button
                        key={n}
                        onClick={() => startAudioBatch(n)}
                        title={`Download the next ${n} chapters' audio`}
                        className="rounded border border-zinc-700 px-2 py-1 tabular-nums text-zinc-300 hover:border-orange-500 hover:text-orange-400"
                      >
                        {n}
                      </button>
                    ))}
                    <button
                      onClick={() => startAudioBatch(null)}
                      title="Download audio for every remaining chapter"
                      className="rounded border border-zinc-700 px-2 py-1 text-zinc-300 hover:border-orange-500 hover:text-orange-400"
                    >
                      All
                    </button>
                  </div>
                )}
                {(dlNote ||
                  (!audioBusy &&
                    audioJob?.novelId === novelId &&
                    audioJob.message)) && (
                  <p className="px-4 pb-2 text-[11px] text-orange-500">
                    {dlNote || audioJob?.message}
                  </p>
                )}
              </div>
            ) : (
              <p className="border-b border-zinc-800 bg-zinc-950/40 px-4 py-2 text-[11px] leading-snug text-zinc-500">
                Device voices already work offline. Only the online Edge voices
                need downloading.
              </p>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto">
              {meta.map((m, i) => {
                const current =
                  i === (active?.chapter ?? confirmedOrdinalRef.current);
                const dl = audioDl.get(m.id);
                const busy = audioBusy && audioJob.currentChapterId === m.id;
                const dlOk = audioMatchesCurrent(dl);
                return (
                  <div
                    key={m.id}
                    data-ch={i}
                    className={`flex w-full items-center gap-1 px-2 text-sm ${
                      current ? "bg-zinc-800" : "hover:bg-zinc-800/60"
                    }`}
                  >
                    <button
                      onClick={() => {
                        void jumpToChapter(i);
                        if (pickingSpot) saveSpot(i, 0, true);
                      }}
                      className={`flex min-w-0 flex-1 items-center gap-2 py-2 pl-2 text-left ${
                        current ? "text-orange-400" : "text-zinc-300"
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{m.title}</span>
                      {i === spotRef.current?.chapter && (
                        <span className="shrink-0 text-xs text-orange-400">reading</span>
                      )}
                      {m.downloaded && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
                          title="Text downloaded"
                        />
                      )}
                    </button>
                    {canDownloadAudio && (
                      <button
                        onClick={() => downloadOneAudio(m)}
                        disabled={audioBusy}
                        title={
                          busy
                            ? "Downloading audio…"
                            : dlOk
                              ? "Audio downloaded for offline (current voice/speed/pitch)"
                              : dl
                                ? "Audio was saved with other settings. Click to download again."
                                : "Download audio for offline listening"
                        }
                        className={`shrink-0 rounded p-1.5 disabled:opacity-40 ${
                          dlOk
                            ? "text-orange-400"
                            : dl
                              ? "text-orange-500/70 hover:text-orange-400"
                              : "text-zinc-500 hover:text-zinc-200"
                        }`}
                      >
                        {busy ? (
                          <span className="block h-4 w-4 animate-spin rounded-full border-2 border-zinc-600 border-t-orange-400" />
                        ) : dlOk ? (
                          <CheckIcon width={16} height={16} />
                        ) : (
                          <DownloadIcon width={16} height={16} />
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            </>
            )}
          </div>
        </div>
      )}

      {/* Text column. The width setting caps the column with max-width on
          wide screens; on a phone every option is wider than the viewport,
          so there it maps to horizontal padding instead. */}
      <div className="relative min-h-0 flex-1">
      <div ref={containerRef} className="h-full overflow-y-auto [container-type:size]">
        {rs.progressEnabled && !hudHidden && (
          <ChapterProgress
            containerRef={containerRef}
            contentKey={progressKey}
            lines={chapterInfoLines}
            stacked={rs.chapterInfoStacked}
          />
        )}
        <div
          className={`mx-auto w-full py-8 md:px-10 ${
            { full: "px-4", medium: "px-8", narrow: "px-12" }[rs.width]
          }`}
          style={{ maxWidth: TEXT_WIDTHS[rs.width] }}
        >
          <div ref={topSentinelRef} className="h-1" />
          {loaded.length > 0 && loaded[0].ordinal > 0 && (
            <p className="pb-6 text-center text-xs text-zinc-500">
              Scroll up to load the previous chapter
            </p>
          )}
          {loaded.map((ch) => (
            <section key={ch.ordinal} data-chapter-start={ch.ordinal}>
              <div className="my-10 flex items-center gap-4">
                <span className="h-px min-w-4 flex-1 bg-zinc-800" />
                <h3 className="min-w-0 text-center text-sm font-semibold tracking-wide text-zinc-500 [overflow-wrap:anywhere]">
                  {ch.title}
                </h3>
                <span className="h-px min-w-4 flex-1 bg-zinc-800" />
              </div>
              {ch.segments.map((text, si) => {
                const isActive =
                  active?.chapter === ch.ordinal && active?.segment === si;
                // Highlight the active word in place, keeping punctuation (see lib/highlight.ts).
                const range =
                  isActive && player.boundaries.length > 0
                    ? activeWordRange(text, player.boundaries, player.activeWord)
                    : null;
                const found =
                  ch.ordinal === findOrdinal ? matchesBySegment.get(si) : undefined;
                const bookmarked =
                  rs.bookmarksEnabled && bookmarkedKeys.has(`${ch.idx}-${si}`);
                if (isHidden(hiddenSet, ch.idx, text)) {
                  const rule = hidden.find(
                    (h) =>
                      h.text === hiddenKey(text) &&
                      (h.chapter_idx === null || h.chapter_idx === ch.idx),
                  );
                  // Kept as an empty anchor so saved positions and bookmarks still resolve.
                  if (!rs.showHidden) return <p key={si} data-seg={`${ch.ordinal}-${si}`} className="m-0 h-0" />;
                  return (
                    <p
                      key={si}
                      data-seg={`${ch.ordinal}-${si}`}
                      className="mb-4 rounded border [overflow-wrap:anywhere] border-dashed border-zinc-800 px-2 py-1 text-zinc-500 line-through decoration-zinc-700"
                      style={{ fontSize: rs.fontSize * 0.85, lineHeight: rs.lineHeight }}
                    >
                      {text}
                      {rule && (
                        <button
                          onClick={() => void unhide(rule.id)}
                          className="ml-2 rounded bg-zinc-800 px-2 py-0.5 text-xs text-orange-400 no-underline hover:bg-zinc-700"
                        >
                          Unhide
                        </button>
                      )}
                    </p>
                  );
                }
                return (
                  <p
                    key={si}
                    data-seg={`${ch.ordinal}-${si}`}
                    onClick={() => void player.playAt(ch.ordinal, si)}
                    onContextMenu={(e) => void openParaMenu(e, ch, si)}
                    className={`mb-4 cursor-pointer rounded px-2 py-1 transition-colors [overflow-wrap:anywhere] ${
                      isActive ? "bg-zinc-900" : "hover:bg-zinc-900/50"
                    } ${bookmarked ? "shadow-[inset_2px_0_0_#f97316]" : ""}`}
                    style={{
                      fontSize: rs.fontSize,
                      lineHeight: rs.lineHeight,
                      fontFamily: FONT_FAMILIES[rs.font]?.css,
                      color: textColor(rs.color, background),
                    }}
                  >
                    {found ? (
                      <HighlightedMatches text={text} matches={found} current={findIndex} />
                    ) : range ? (
                      <>
                        {text.slice(0, range[0])}
                        <span className="rounded bg-orange-600 text-white">
                          {text.slice(range[0], range[1])}
                        </span>
                        {text.slice(range[1])}
                      </>
                    ) : (
                      text
                    )}
                  </p>
                );
              })}
              <div data-chapter-end={ch.ordinal} className="h-px" />
            </section>
          ))}
          <div ref={sentinelRef} className="h-8" />
          {loaded.length === 0 && (
            <p className="py-8 text-center text-sm text-zinc-500">Loading chapter…</p>
          )}
          {nextError && (
            <div className="space-y-3 py-8 text-center text-sm text-zinc-500">
              <p className="[overflow-wrap:anywhere]">Could not load the next chapter. {nextError}</p>
              <button
                onClick={() => {
                  setNextError("");
                  setLoaded((prev) => [...prev]); // re-arms the bottom sentinel
                }}
                className="rounded-md bg-zinc-800 px-4 py-2 text-zinc-300 hover:bg-zinc-700"
              >
                Try again
              </button>
            </div>
          )}
          {loaded.length > 0 &&
            loaded[loaded.length - 1].ordinal + 1 >= meta.length && (
              <p className="py-8 text-center text-sm text-zinc-500">
                End of available chapters
              </p>
            )}
        </div>
      </div>
      {hudHidden && (
        <div className="absolute bottom-3 right-3 z-20 flex gap-1 rounded-full border border-zinc-800 bg-zinc-900/95 p-1">
          <button
            onClick={togglePlay}
            className="rounded-full p-2.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            aria-label={speaking ? "Pause" : "Play"}
          >
            {speaking ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button
            onClick={() => setHud(false)}
            className="rounded-full p-2.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Show controls (H)"
            aria-label="Show controls"
          >
            <CollapseIcon />
          </button>
        </div>
      )}
      {paraMenu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setParaMenu(null)} onContextMenu={(e) => { e.preventDefault(); setParaMenu(null); }} />
          <div
            className="fixed z-50 w-64 overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 text-sm shadow-xl"
            style={{
              left: Math.max(8, Math.min(paraMenu.x, window.innerWidth - 264)),
              top: Math.max(8, Math.min(paraMenu.y, window.innerHeight - (paraMenu.name ? 260 : 200))),
            }}
          >
            <p className="truncate px-3 pt-2 text-xs text-zinc-500">{paraMenu.text}</p>
            {paraMenu.name && (
              <button onClick={openName} className="block w-full px-3 py-2 text-left hover:bg-zinc-800">
                <span className="block truncate">Where was {paraMenu.name} before?</span>
                <span className="block text-xs text-zinc-500">First and last time in this book</span>
              </button>
            )}
            <button
              onClick={() => {
                saveSpot(paraMenu.chapter, paraMenu.segment, true);
                setParaMenu(null);
              }}
              className="block w-full px-3 py-2 text-left hover:bg-zinc-800"
            >
              Set as my spot
              <span className="block text-xs text-zinc-500">Continue Reading opens here</span>
            </button>
            <button onClick={() => void hide("here")} className="block w-full px-3 py-2 text-left hover:bg-zinc-800">
              Hide this paragraph
            </button>
            <button onClick={() => void hide("book")} className="block w-full px-3 py-2 text-left hover:bg-zinc-800">
              Hide everywhere in this book
              <span className="block text-xs text-zinc-500">Wherever this exact text appears</span>
            </button>
          </div>
        </>
      )}
      {toast && (
        <div
          role="status"
          className="absolute bottom-16 left-1/2 z-30 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm shadow-xl"
        >
          <span className="line-clamp-3 min-w-0 [overflow-wrap:anywhere]">{toast.text}</span>
          {toast.undo && (
            <button
              onClick={() => {
                setToast(null);
                toast.undo?.();
              }}
              className="shrink-0 py-1 font-medium text-orange-400 hover:text-orange-300"
            >
              {toast.action ?? "Undo"}
            </button>
          )}
          <button
            onClick={() => setToast(null)}
            className="shrink-0 rounded p-1 text-zinc-500 hover:text-zinc-200"
            aria-label="Dismiss"
          >
            <CloseIcon width={14} height={14} />
          </button>
        </div>
      )}
      {undoHide !== null && (
        <div className="fixed bottom-24 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm shadow-xl">
          Paragraph hidden
          <button onClick={() => void unhide(undoHide)} className="font-medium text-orange-400 hover:text-orange-300">
            Undo
          </button>
        </div>
      )}
      </div>

      {listening && novel && active && (
        <ListenView
          novel={novel}
          title={meta[active.chapter]?.title ?? ""}
          segments={spokenSegments}
          segment={active.segment}
          boundaries={player.boundaries}
          activeWord={player.activeWord}
          speaking={speaking}
          minutesDone={spokenMinutes(0, active.segment)}
          minutesLeft={spokenMinutes(active.segment)}
          rate={rate}
          onRate={setRate}
          sleep={sleep}
          onSleep={setSleepMode}
          onToggle={() =>
            player.playing ? player.toggle() : void player.playAt(active.chapter, active.segment)
          }
          onPrev={player.prev}
          onNext={player.next}
          onChapters={() => {
            // the list takes this view's place, since picking a chapter stops the voice
            window.history.replaceState({ overlay: "chapters" }, "");
            showListening(false);
            setPickingSpot(false);
            chaptersOpenRef.current = true;
            setChaptersOpen(true);
          }}
          onClose={() => window.history.back()}
        />
      )}

      {nameSheet && (
        <NameSheet
          {...nameSheet}
          novelId={novelId}
          distance={(idx) => nameSheet.chapter - meta.findIndex((c) => c.idx === idx)}
          onJump={visit}
          onClose={() => window.history.back()}
        />
      )}
      {asleep && (
        <SleepSheet
          log={asleep}
          onPick={goOnFrom}
          onClose={() => window.history.back()}
        />
      )}

      {/* Player bar. Voice/speed/pitch/sleep sit inline on wide screens and
          fold into a popover panel above the bar on phone widths. */}
      <footer className={`${hudHidden ? "hidden" : ""} relative z-20 border-t border-zinc-800 bg-zinc-900`}>
        {panel === "look" && (
          <div className="absolute inset-x-0 bottom-full space-y-4 border-t border-zinc-800 bg-zinc-900 p-4 text-sm text-zinc-400 shadow-[0_-8px_24px_rgba(0,0,0,0.3)] md:left-auto md:right-4 md:mb-2 md:w-96 md:rounded-lg md:border">
            <label className="flex items-center gap-3">
              <span className="w-24 shrink-0">Text size</span>
              <input
                type="range"
                min={14}
                max={28}
                step={1}
                value={rs.fontSize}
                onChange={(e) => changeLook({ fontSize: Number(e.target.value) })}
                className="min-w-0 flex-1"
              />
              <span className="w-10 shrink-0 text-right tabular-nums">{rs.fontSize}px</span>
            </label>
            <label className="flex items-center gap-3">
              <span className="w-24 shrink-0">Line spacing</span>
              <input
                type="range"
                min={1.3}
                max={2.4}
                step={0.1}
                value={rs.lineHeight}
                onChange={(e) => changeLook({ lineHeight: Number(e.target.value) })}
                className="min-w-0 flex-1"
              />
              <span className="w-10 shrink-0 text-right tabular-nums">{rs.lineHeight.toFixed(1)}</span>
            </label>
            <div role="group" aria-label="Background" className="grid grid-cols-3 gap-2">
              {swatches.readerBackground(rs.color, appTheme).map((o) => (
                <button
                  key={o.key}
                  onClick={() => changeLook({ background: o.key })}
                  aria-pressed={o.key === rs.background}
                  className={`h-11 rounded-md border text-xs ${
                    o.key === rs.background
                      ? "border-orange-500 ring-1 ring-orange-500"
                      : "border-zinc-700 hover:border-zinc-500"
                  }`}
                  style={{ color: o.color, backgroundColor: o.background }}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {panel === "voice" && (
          <div className="absolute inset-x-0 bottom-full space-y-3 border-t border-zinc-800 bg-zinc-900 p-4 shadow-[0_-8px_24px_rgba(0,0,0,0.3)] md:left-auto md:right-4 md:mb-2 md:w-96 md:rounded-lg md:border lg:hidden">
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-2 text-sm"
            >
              {voiceOptions()}
            </select>
            <label className="flex items-center gap-3 text-sm text-zinc-400">
              <span className="shrink-0">Dialogue</span>
              <select
                value={dialogue}
                onChange={(e) => changeDialogue(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-2 text-sm"
              >
                <option value="">Same voice</option>
                {voiceOptions(isDeviceVoice(voice) ? "device" : "edge")}
              </select>
            </label>
            <label className="flex items-center gap-3 text-sm text-zinc-400">
              <span className="w-12 shrink-0">Speed</span>
              <input
                type="range"
                min={-50}
                max={200}
                step={10}
                value={rate}
                onChange={(e) => setRate(Number(e.target.value))}
                className="min-w-0 flex-1"
              />
              <span className="w-10 shrink-0 text-right tabular-nums">
                {(1 + rate / 100).toFixed(1)}x
              </span>
            </label>
            <label className="flex items-center gap-3 text-sm text-zinc-400">
              <span className="w-12 shrink-0">Pitch</span>
              <input
                type="range"
                min={-50}
                max={50}
                step={5}
                value={pitch}
                onChange={(e) => setPitch(Number(e.target.value))}
                className="min-w-0 flex-1"
              />
              <span className="w-10 shrink-0 text-right tabular-nums">
                {pitch > 0 ? `+${pitch}Hz` : `${pitch}Hz`}
              </span>
            </label>
            <label className="flex items-center gap-3 text-sm text-zinc-400">
              <span className="w-12 shrink-0">Sleep</span>
              <select
                value={sleep}
                onChange={(e) => setSleepMode(e.target.value as SleepMode)}
                className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-2 text-sm"
              >
                <option value="off">Off</option>
                <option value="15">15 min</option>
                <option value="30">30 min</option>
                <option value="60">60 min</option>
                <option value="chapter">End of chapter</option>
              </select>
            </label>
          </div>
        )}

        <div className="flex items-center gap-2 px-3 py-2 md:gap-3 md:px-4">
          <button
            onClick={() => {
              togglePlay();
              if (!speaking && rs.listenScreen) openListening();
            }}
            className="flex items-center gap-2 rounded-md bg-orange-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-orange-500"
            title="Play/Pause (Space)"
          >
            {speaking ? (
              <>
                <PauseIcon /> Pause
              </>
            ) : (
              <>
                <PlayIcon /> Play
              </>
            )}
          </button>
          <button
            onClick={() => player.prev()}
            className="rounded p-2.5 text-zinc-400 hover:bg-zinc-800"
            title="Previous segment (Left arrow)"
          >
            <PrevIcon />
          </button>
          <button
            onClick={() => player.next()}
            className="rounded p-2.5 text-zinc-400 hover:bg-zinc-800"
            title="Next segment (Right arrow)"
          >
            <NextIcon />
          </button>

          <div className="hidden min-w-0 flex-1 items-center gap-3 lg:flex">
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              aria-label="Voice"
              className="min-w-0 max-w-56 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-xs"
            >
              {voiceOptions()}
            </select>
            <select
              value={dialogue}
              onChange={(e) => changeDialogue(e.target.value)}
              aria-label="Voice for dialogue"
              title="Voice for dialogue"
              className={`min-w-0 max-w-44 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-xs ${
                dialogue ? "" : "text-zinc-400"
              }`}
            >
              <option value="">Dialogue: same voice</option>
              {voiceOptions(isDeviceVoice(voice) ? "device" : "edge")}
            </select>
            <label className="flex items-center gap-2 text-xs text-zinc-400">
              <input
                type="range"
                min={-50}
                max={200}
                step={10}
                value={rate}
                onChange={(e) => setRate(Number(e.target.value))}
                className="w-24"
              />
              <span className="w-8 tabular-nums">
                {(1 + rate / 100).toFixed(1)}x
              </span>
            </label>
            <label
              className="flex items-center gap-2 text-xs text-zinc-400"
              title="Voice pitch"
            >
              <input
                type="range"
                min={-50}
                max={50}
                step={5}
                value={pitch}
                onChange={(e) => setPitch(Number(e.target.value))}
                className="w-24"
              />
              <span className="w-10 tabular-nums">
                {pitch > 0 ? `+${pitch}Hz` : `${pitch}Hz`}
              </span>
            </label>
            <label
              className="flex items-center gap-1.5 text-xs text-zinc-400"
              title="Sleep timer"
            >
              Sleep
              <select
                value={sleep}
                onChange={(e) => setSleepMode(e.target.value as SleepMode)}
                className="rounded-md border border-zinc-700 bg-zinc-950 px-1 py-1.5 text-xs"
              >
                <option value="off">Off</option>
                <option value="15">15 min</option>
                <option value="30">30 min</option>
                <option value="60">60 min</option>
                <option value="chapter">End of chapter</option>
              </select>
            </label>
            {active && (
              <span className="ml-auto truncate text-xs text-zinc-500">
                {meta[active.chapter]?.title} · ¶{active.segment + 1}
              </span>
            )}
          </div>

          {active && !rs.listenScreen && (
            <span className="min-w-0 flex-1 truncate text-right text-xs text-zinc-500 lg:hidden">
              {meta[active.chapter]?.title}
            </span>
          )}
          {active && rs.listenScreen && (
            <button
              onClick={openListening}
              className="ml-auto shrink-0 rounded p-2.5 text-zinc-400 hover:bg-zinc-800"
              title="Open the listening screen"
              aria-label="Open the listening screen"
            >
              <ChevronUpIcon width={18} height={18} />
            </button>
          )}
          <button
            onClick={() => setPanel((p) => (p === "look" ? null : "look"))}
            className={`${active && rs.listenScreen ? "" : "ml-auto"} shrink-0 rounded px-2.5 py-1.5 font-serif text-lg leading-none ${
              panel === "look"
                ? "bg-zinc-800 text-orange-500"
                : "text-zinc-400 hover:bg-zinc-800"
            }`}
            title="Text size, spacing and background"
            aria-label="Text and background"
            aria-expanded={panel === "look"}
          >
            Aa
          </button>
          <button
            onClick={() => setPanel((p) => (p === "voice" ? null : "voice"))}
            className={`shrink-0 rounded p-2.5 lg:hidden ${
              panel === "voice"
                ? "bg-zinc-800 text-orange-500"
                : "text-zinc-400 hover:bg-zinc-800"
            }`}
            title="Voice settings"
            aria-label="Voice settings"
            aria-expanded={panel === "voice"}
          >
            <TuneIcon width={18} height={18} />
          </button>
        </div>
      </footer>
    </div>
  );
}
