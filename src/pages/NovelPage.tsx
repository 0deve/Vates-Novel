// Novel Details screen: metadata, completion bar, chapter search, downloads
// (via the global download manager), per-chapter and bulk deletion.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { isAndroid } from "../lib/platform";
import {
  exportNovel,
  getChapterContent,
  getNovelDetails,
  listVoices,
  isBookSource,
  openDataFolder,
  readBookFile,
} from "../lib/api";
import {
  clearChapterContent,
  clearNewChaptersBadge,
  clearNovelDownloads,
  createCollection,
  fetchAudioDownloads,
  fetchChapterMeta,
  fetchChaptersForExport,
  fetchCollections,
  fetchNovel,
  fetchNovelCollectionIds,
  fetchHidden,
  fetchRules,
  fetchWordStats,
  getChapterRow,
  unhideAll,
  unhideParagraph,
  type HiddenParagraph,
  type WordStats,
  mergeChapters,
  removeNovel,
  saveChapterContent,
  setNovelCollection,
  updateNovelInfo,
  type Collection,
  type DictRule,
} from "../lib/db";
import { isDeviceVoice } from "../lib/nativeTts";
import {
  getDownloadJob,
  startDownloadAll,
  subscribeDownloads,
} from "../lib/downloads";
import {
  getAudioDownloadJob,
  startAudioDownload,
  subscribeAudioDownloads,
} from "../lib/audioDownloads";
import { useSyncExternalStore } from "react";
import type { ChapterMeta, NovelRow, VoiceInfo } from "../types";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, DownloadIcon, EditIcon, HeadphonesIcon } from "../components/icons";
import MigrateDialog from "../components/MigrateDialog";
import { formatMinutes, formatWords } from "../lib/format";
import { listenMinutesForWords } from "../lib/pace";
import { loadReaderSettings } from "../lib/settings";

/** Settings a chapter's offline audio was downloaded at (the cache is keyed by these). */
type AudioDlSettings = { voice: string; rate: number; pitch: number };

/** Which Edge voice/rate/pitch this novel's audio downloads use: the saved
 * per-novel voice if it's an Edge one, otherwise Aria (or the first Edge voice).
 * canDownload is false when no Edge voice is available (offline / not loaded). */
function resolveAudioSettings(novel: NovelRow, voices: VoiceInfo[]) {
  const saved = novel.tts_voice ?? "";
  const savedIsEdge = !!saved && !isDeviceVoice(saved);
  const fallback =
    voices.find((v) => v.short_name === "en-US-AriaNeural") ?? voices[0];
  const voice = savedIsEdge ? saved : (fallback?.name ?? "");
  const voiceShort = savedIsEdge
    ? (voices.find((v) => v.name === saved)?.short_name ?? saved)
    : (fallback?.short_name ?? "");
  return {
    voice,
    rate: novel.tts_rate ?? 0,
    pitch: novel.tts_pitch ?? 0,
    voiceShort,
    canDownload: !!voice,
  };
}

interface Props {
  novelId: number;
  onBack: () => void;
  onRead: (chapterIdx: number | null, segment: number | null) => void;
}

export default function NovelPage({ novelId, onBack, onRead }: Props) {
  const [novel, setNovel] = useState<NovelRow | null>(null);
  const [chapters, setChapters] = useState<ChapterMeta[]>([]);
  const [asc, setAsc] = useState(true);
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState("");
  const [busyIdx, setBusyIdx] = useState<number | null>(null);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [visibleCount, setVisibleCount] = useState(100);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [myCollections, setMyCollections] = useState<number[]>([]);
  const [exporting, setExporting] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [isBook, setIsBook] = useState(false);
  const [words, setWords] = useState<WordStats | null>(null);
  const [hiddenList, setHiddenList] = useState<HiddenParagraph[]>([]);
  const [showHiddenList, setShowHiddenList] = useState(false);
  const [editInfo, setEditInfo] = useState<{ title: string; author: string } | null>(null);

  async function saveInfo() {
    if (!editInfo || !editInfo.title.trim()) return;
    await updateNovelInfo(novelId, editInfo.title, editInfo.author);
    setEditInfo(null);
    await reload();
  }
  // Offline TTS audio: chapter id -> settings it was downloaded at.
  const [audioDl, setAudioDl] = useState<Map<number, AudioDlSettings>>(
    new Map(),
  );
  const [voices, setVoices] = useState<VoiceInfo[]>([]);
  const rulesRef = useRef<DictRule[]>([]);
  // Download menu: fixed-position and clamped to the viewport, so it can't
  // widen the page when the button sits near the right edge.
  const dlButtonRef = useRef<HTMLButtonElement | null>(null);
  const [dlMenuPos, setDlMenuPos] = useState<{ left: number; top: number } | null>(
    null,
  );

  function toggleDlMenu() {
    if (dlMenuPos) {
      setDlMenuPos(null);
      return;
    }
    const r = dlButtonRef.current?.getBoundingClientRect();
    if (!r) return;
    setDlMenuPos({
      left: Math.max(8, Math.min(r.left, window.innerWidth - 248)),
      top: r.bottom + 4,
    });
  }

  useEffect(() => {
    setVisibleCount(100);
  }, [filter, asc, novelId]);

  const job = useSyncExternalStore(subscribeDownloads, getDownloadJob);
  const batchBusy =
    job?.novelId === novelId &&
    (job.state === "running" || job.state === "retrying");
  // audio downloads run in lib/audioDownloads.ts so they survive leaving here.
  const audioJob = useSyncExternalStore(
    subscribeAudioDownloads,
    getAudioDownloadJob,
  );
  const audioBusy = audioJob?.state === "running";

  const reload = useCallback(async () => {
    const [n, ch, cols, myCols, adl] = await Promise.all([
      fetchNovel(novelId),
      fetchChapterMeta(novelId),
      fetchCollections(),
      fetchNovelCollectionIds(novelId),
      fetchAudioDownloads(novelId),
    ]);
    setNovel(n);
    setChapters(ch);
    setCollections(cols);
    setMyCollections(myCols);
    setAudioDl(
      new Map(
        adl.map((r) => [
          r.chapter_id,
          { voice: r.voice, rate: r.rate, pitch: r.pitch },
        ]),
      ),
    );
  }, [novelId]);

  useEffect(() => {
    reload().catch((e) => setStatus(String(e)));
  }, [reload]);

  useEffect(() => {
    if (novel) void isBookSource(novel.source_id).then(setIsBook);
  }, [novel?.source_id]);

  useEffect(() => {
    if (!novel) return;
    fetchWordStats(novelId, novel.last_read_chapter).then(setWords).catch(() => {});
    fetchHidden(novelId).then(setHiddenList).catch(() => {});
  }, [novel, novelId, chapters]);

  // Edge voice list + dictionary rules, needed to download TTS audio here.
  useEffect(() => {
    listVoices()
      .then((vs) => setVoices(vs.filter((v) => v.locale.startsWith("en-"))))
      .catch(() => {});
    fetchRules(novelId)
      .then((r) => (rulesRef.current = r))
      .catch(() => {});
  }, [novelId]);

  // Viewing the novel acknowledges any newly-discovered chapters.
  useEffect(() => {
    if (novel && novel.new_chapters_count > 0) void clearNewChaptersBadge(novelId);
  }, [novel, novelId]);

  // Refresh the chapter list when a batch download for this novel finishes.
  useEffect(() => {
    if (job && job.novelId === novelId && job.state === "done") {
      void reload();
    }
  }, [job, novelId, reload]);

  // same for the audio manager, to move its mark.
  useEffect(() => {
    if (audioJob?.revision) void reload();
  }, [audioJob?.revision, reload]);

  async function downloadOne(m: ChapterMeta) {
    if (!novel) return;
    setBusyIdx(m.idx);
    try {
      const row = await getChapterRow(novelId, m.idx);
      if (row && !row.content) {
        const cc = await getChapterContent(novel.source_id, row.chapter_url);
        await saveChapterContent(row.id, cc.html, cc.title);
      }
      await reload();
    } catch (e) {
      setStatus(`Download failed: ${e}`);
    } finally {
      setBusyIdx(null);
    }
  }

  async function deleteOne(m: ChapterMeta) {
    await clearChapterContent(m.id);
    await reload();
  }

  /** queue a chapter's offline audio at this novel's edge settings. */
  function downloadChapterAudio(c: ChapterMeta) {
    if (!novel) return;
    const a = resolveAudioSettings(novel, voices);
    if (!a.canDownload) return;
    setStatus("");
    void startAudioDownload(
      novel,
      [c],
      { voice: a.voice, rate: a.rate, pitch: a.pitch },
      rulesRef.current,
    ).then((ok) => {
      if (!ok) setStatus("Another audio download is already running.");
    });
  }

  /**
   * Start a batch download. `count` limits it to the next N not-yet-
   * downloaded chapters from the current reading position (or the start if
   * the novel hasn't been read); null downloads everything.
   */
  function startDownload(count: number | null) {
    if (!novel) return;
    setDlMenuPos(null);
    let list = chapters;
    if (count !== null) {
      const startOrdinal = Math.max(
        0,
        chapters.findIndex((c) => c.idx === novel.last_read_chapter),
      );
      list = chapters
        .slice(startOrdinal)
        .filter((c) => !c.downloaded)
        .slice(0, count);
    }
    void startDownloadAll(novel, list).then((ok) => {
      if (!ok) setStatus("Another download is already running.");
    });
  }

  async function clearDownloads() {
    if (!window.confirm("Delete all downloaded chapters of this novel?")) return;
    await clearNovelDownloads(novelId);
    setStatus("Downloaded chapters deleted.");
    await reload();
  }

  async function removeFromLibrary() {
    if (
      !window.confirm(
        "Remove this novel from the library? This also deletes all downloaded chapters and reading progress.",
      )
    )
      return;
    await removeNovel(novelId);
    onBack();
  }

  async function toggleCollection(c: Collection) {
    const member = myCollections.includes(c.id);
    await setNovelCollection(novelId, c.id, !member);
    setMyCollections((prev) =>
      member ? prev.filter((id) => id !== c.id) : [...prev, c.id],
    );
  }

  async function addNewCollection() {
    const name = window.prompt("New collection name:");
    if (!name || !name.trim()) return;
    const id = await createCollection(name);
    await setNovelCollection(novelId, id, true);
    const cols = await fetchCollections();
    setCollections(cols);
    setMyCollections((prev) => [...prev, id]);
  }

  async function exportBook() {
    if (!novel) return;
    const safeName = novel.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60);
    const path = await save({
      title: "Export novel",
      defaultPath: `${safeName || "novel"}.epub`,
      filters: [
        { name: "EPUB", extensions: ["epub"] },
        { name: "Plain text", extensions: ["txt"] },
      ],
    });
    if (!path) return;
    // Android's save dialog returns an opaque content:// URI, so default to
    // epub there unless the chosen name visibly ends in .txt.
    const format = path.toLowerCase().endsWith(".txt") ? "txt" : "epub";
    setExporting(true);
    setStatus("Exporting…");
    try {
      const forExport = await fetchChaptersForExport(novelId);
      if (forExport.length === 0) {
        setStatus("Nothing to export yet. Download some chapters first.");
        return;
      }
      const data = await exportNovel(format, novel.title, novel.author, forExport);
      await writeFile(path, new Uint8Array(data));
      setStatus(
        forExport.length < chapters.length
          ? `Exported ${forExport.length} of ${chapters.length} chapters (only downloaded ones) to ${path}.`
          : `Exported all ${forExport.length} chapters to ${path}.`,
      );
    } catch (e) {
      setStatus(`Export failed: ${e}`);
    } finally {
      setExporting(false);
    }
  }

  async function exportOriginal() {
    if (!novel?.book_file) return;
    const name = novel.book_file.split(/[/\\]/).pop() ?? "book.epub";
    const ext = name.split(".").pop() ?? "epub";
    const path = await save({
      title: "Export original file",
      defaultPath: name,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (!path) return;
    try {
      await writeFile(path, new Uint8Array(await readBookFile(novel.book_file)));
      setStatus(`Saved to ${path}.`);
    } catch (e) {
      setStatus(`Export failed: ${e}`);
    }
  }

  async function openFolder() {
    try {
      await openDataFolder();
    } catch (e) {
      setStatus(`Could not open folder: ${e}`);
    }
  }

  /** Re-fetch the novel's chapter list from its source and add any new ones. */
  async function checkForNewChapters() {
    if (!novel) return;
    setStatus("Checking for new chapters…");
    try {
      const details = await getNovelDetails(novel.source_id, novel.novel_url);
      const added = await mergeChapters(novelId, details);
      setStatus(
        added
          ? `${added} new chapter${added === 1 ? "" : "s"} found.`
          : "No new chapters.",
      );
      await reload();
    } catch (e) {
      setStatus(`Check for new chapters failed: ${e}`);
    }
  }

  const sorted = useMemo(() => {
    const f = filter.trim().toLowerCase();
    let list = chapters;
    if (f) {
      list = chapters.filter(
        (c) => c.title.toLowerCase().includes(f) || String(c.idx) === f,
      );
    }
    return asc ? list : [...list].reverse();
  }, [chapters, filter, asc]);

  if (!novel)
    return <p className="text-sm text-zinc-500">{status || "Loading…"}</p>;

  const downloadedCount = chapters.filter((c) => c.downloaded).length;
  const readOrdinal = chapters.findIndex(
    (c) => c.idx === novel.last_read_chapter,
  );
  const progressPct =
    chapters.length > 0 && readOrdinal >= 0
      ? Math.round(((readOrdinal + 1) / chapters.length) * 100)
      : 0;

  const audio = resolveAudioSettings(novel, voices);
  const audioMatches = (s: AudioDlSettings | undefined) =>
    !!s && s.voice === audio.voice && s.rate === audio.rate && s.pitch === audio.pitch;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <button onClick={onBack} className="text-sm text-zinc-400 hover:text-white">
        Back to Library
      </button>

      <div className="flex gap-5">
        <div className="flex h-48 w-32 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-800">
          {novel.shelf_cover || novel.cover_url ? (
            <img
              src={novel.shelf_cover || novel.cover_url!}
              alt={novel.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="text-5xl font-bold text-zinc-600">
              {novel.title.charAt(0)}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          {editInfo ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void saveInfo();
              }}
            >
              <input
                autoFocus
                value={editInfo.title}
                onChange={(e) => setEditInfo({ ...editInfo, title: e.target.value })}
                placeholder="Title"
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-lg font-semibold"
              />
              <input
                value={editInfo.author}
                onChange={(e) => setEditInfo({ ...editInfo, author: e.target.value })}
                placeholder="Author"
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={!editInfo.title.trim()}
                  className="rounded-md bg-orange-600 px-3 py-1.5 text-sm font-medium hover:bg-orange-500 disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditInfo(null)}
                  className="rounded-md bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <h2 className="flex items-start gap-2 text-xl font-semibold">
                <span className="min-w-0 break-words">{novel.title}</span>
                <button
                  onClick={() => setEditInfo({ title: novel.title, author: novel.author ?? "" })}
                  className="mt-1 shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-orange-400"
                  title="Edit title and author"
                  aria-label="Edit title and author"
                >
                  <EditIcon width={14} height={14} />
                </button>
              </h2>
              <p className="text-sm text-zinc-400">
                {novel.author ?? "Unknown"} · {novel.status ?? "?"} ·{" "}
                {chapters.length} chapters ({downloadedCount} downloaded)
              </p>
              {(() => {
                if (!words || words.chaptersCounted === 0) return null;
                // Chapters without text are estimated from the average of the counted ones.
                const avg = words.known / words.chaptersCounted;
                const exact = words.chaptersCounted === words.chaptersTotal;
                const total = words.known + avg * (words.chaptersTotal - words.chaptersCounted);
                const rate = novel.tts_rate ?? 0;
                const wpm = loadReaderSettings().readingWpm;
                const approx = exact ? "" : "~";
                return (
                  <p
                    className="text-sm text-zinc-500"
                    title={
                      exact
                        ? undefined
                        : `Estimated from ${words.chaptersCounted} of ${words.chaptersTotal} chapters with text`
                    }
                  >
                    {approx}
                    {formatWords(Math.round(total))} · {approx}
                    {formatMinutes(total / wpm)} reading · {approx}
                    {formatMinutes(listenMinutesForWords(total, novel.tts_voice ?? "", rate))} listening ({(1 + rate / 100).toFixed(1)}x)
                  </p>
                );
              })()}
            </>
          )}

          {/* Completion */}
          <div className="mt-2 flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full bg-orange-600 transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <span className="shrink-0 text-xs tabular-nums text-zinc-400">
              {progressPct}%
            </span>
          </div>

          {/* Collections */}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {collections.map((c) => {
              const member = myCollections.includes(c.id);
              return (
                <button
                  key={c.id}
                  onClick={() => toggleCollection(c)}
                  className={`rounded-full px-3 py-1.5 text-xs ${
                    member
                      ? "bg-orange-600 text-white"
                      : "bg-zinc-800 text-zinc-500 hover:bg-zinc-700"
                  }`}
                >
                  {c.name}
                </button>
              );
            })}
            <button
              onClick={addNewCollection}
              className="rounded-full bg-zinc-800 px-3 py-1.5 text-xs text-zinc-500 hover:bg-zinc-700"
            >
              + New Collection
            </button>
          </div>

          {novel.summary && (
            <div className="mt-2">
              <p
                className={`text-sm text-zinc-500 ${
                  summaryExpanded ? "" : "line-clamp-3"
                }`}
              >
                {novel.summary}
              </p>
              {novel.summary.length > 200 && (
                <button
                  onClick={() => setSummaryExpanded((v) => !v)}
                  className="mt-1 text-xs font-medium text-orange-400 hover:text-orange-300"
                >
                  {summaryExpanded ? "Show less" : "Read more"}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Actions live below the cover row at full width, so on a phone they
          wrap into tidy rows instead of stacking in the narrow column beside
          the cover. */}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() =>
              onRead(novel.last_read_chapter, novel.last_read_segment)
            }
            className="rounded-md bg-orange-600 px-4 py-2 text-sm font-medium hover:bg-orange-500"
          >
            {novel.last_read_chapter != null
              ? "Continue Reading"
              : "Start Reading"}
          </button>
          {novel.source_id !== "local" && !isBook && (
            <>
              <button
                onClick={checkForNewChapters}
                className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700"
                title="Re-fetch the chapter list from the source and add any new chapters"
              >
                Check for New Chapters
              </button>
              <button
                ref={dlButtonRef}
                onClick={toggleDlMenu}
                disabled={batchBusy || downloadedCount === chapters.length}
                className="flex items-center gap-1 rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700 disabled:opacity-50"
              >
                {batchBusy ? "Downloading…" : "Download"}
                {!batchBusy && <ChevronDownIcon />}
              </button>
              {dlMenuPos && (
                <>
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setDlMenuPos(null)}
                  />
                  <div
                    className="fixed z-20 w-60 overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 shadow-xl"
                    style={{ left: dlMenuPos.left, top: dlMenuPos.top }}
                  >
                    <div className="px-3 py-2 text-xs text-zinc-500">
                      From your reading position
                    </div>
                    {[25, 50, 100].map((n) => (
                      <button
                        key={n}
                        onClick={() => startDownload(n)}
                        className="w-full px-3 py-2 text-left text-sm hover:bg-zinc-800"
                      >
                        Next {n} chapters
                      </button>
                    ))}
                    <div className="border-t border-zinc-800" />
                    <button
                      onClick={() => startDownload(null)}
                      className="w-full px-3 py-2 text-left text-sm hover:bg-zinc-800"
                    >
                      All chapters ({chapters.length - downloadedCount}{" "}
                      remaining)
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          {novel.book_file && (
            <button
              onClick={exportOriginal}
              className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700"
              title="Save the original downloaded book file"
            >
              Export Original
            </button>
          )}
          {!isBook && (
            <button
              onClick={() => setMigrating(true)}
              disabled={batchBusy}
              className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700 disabled:opacity-50"
              title="Move this novel to another source, keeping your progress"
            >
              Migrate
            </button>
          )}
          {!isAndroid() && (
            <button
              onClick={openFolder}
              className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700"
              title="Open the folder containing the app's database"
            >
              Open Data Folder
            </button>
          )}
          <button
            onClick={exportBook}
            disabled={exporting || downloadedCount === 0}
            className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700 disabled:opacity-50"
            title="Export downloaded chapters to an .epub or .txt file"
          >
            {exporting ? "Exporting…" : "Export Novel"}
          </button>
          <button
            onClick={clearDownloads}
            disabled={batchBusy || downloadedCount === 0}
            className="rounded-md bg-zinc-800 px-4 py-2 text-sm text-red-400 hover:bg-zinc-700 disabled:opacity-50"
          >
            Delete Downloads
          </button>
          <button
            onClick={removeFromLibrary}
            disabled={batchBusy}
            className="rounded-md bg-zinc-800 px-4 py-2 text-sm text-red-400 hover:bg-zinc-700 disabled:opacity-50"
          >
            Remove from Library
          </button>
        </div>
      </div>

      {status && <p className="break-words text-sm text-zinc-500">{status}</p>}

      {hiddenList.length > 0 && (
        <div className="rounded-lg border border-zinc-800">
          <div className="flex items-center gap-2 px-3 py-2">
            <button
              onClick={() => setShowHiddenList((v) => !v)}
              className="mr-auto flex items-center gap-1 text-left text-sm text-zinc-400 hover:text-zinc-200"
              aria-expanded={showHiddenList}
            >
              Hidden paragraphs ({hiddenList.length})
              {showHiddenList ? <ChevronUpIcon /> : <ChevronDownIcon />}
            </button>
            {showHiddenList && (
              <button
                onClick={async () => {
                  if (!window.confirm("Unhide every hidden paragraph in this novel?")) return;
                  await unhideAll(novelId);
                  setHiddenList([]);
                }}
                className="rounded px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-800 hover:text-orange-400"
              >
                Unhide all
              </button>
            )}
          </div>
          {showHiddenList && (
            <ul className="divide-y divide-zinc-800/60 border-t border-zinc-800">
              {hiddenList.map((h) => (
                <li key={h.id} className="flex items-start gap-2 px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-zinc-400">{h.text}</p>
                    <p className="text-xs text-zinc-600">
                      {h.chapter_idx === null
                        ? "Everywhere in this book"
                        : (chapters.find((c) => c.idx === h.chapter_idx)?.title ?? `Chapter ${h.chapter_idx}`)}
                    </p>
                  </div>
                  <button
                    onClick={async () => {
                      await unhideParagraph(h.id);
                      setHiddenList((l) => l.filter((x) => x.id !== h.id));
                    }}
                    className="shrink-0 rounded px-2 py-1 text-xs text-orange-400 hover:bg-zinc-800"
                  >
                    Unhide
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {migrating && (
        <MigrateDialog
          novel={novel}
          onClose={() => setMigrating(false)}
          onDone={() => {
            setMigrating(false);
            setStatus("Migrated. Reading position and bookmarks were carried over.");
            void reload();
          }}
        />
      )}

      <div>
        <div className="mb-2 flex items-center gap-2">
          <h3 className="font-medium">Chapters</h3>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Jump to chapter (number or title)…"
            className="ml-2 min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm"
          />
          <button
            onClick={() => setAsc((a) => !a)}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2.5 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800"
            title={asc ? "Oldest first" : "Newest first"}
          >
            {asc ? <ChevronUpIcon /> : <ChevronDownIcon />}
            {asc ? "Asc" : "Desc"}
          </button>
        </div>
        {audio.canDownload && (
          <p className="mb-2 text-xs text-orange-500/80">
            Audio downloads use {audio.voiceShort} at{" "}
            {(1 + audio.rate / 100).toFixed(1)}x. You can change this in the
            reader.
          </p>
        )}
        <ul className="divide-y divide-zinc-800/60 rounded-lg border border-zinc-800">
          {sorted.slice(0, visibleCount).map((c) => (
            <li
              key={c.id}
              className="flex items-center gap-2 px-3 py-2 hover:bg-zinc-900"
            >
              <button
                onClick={() => onRead(c.idx, 0)}
                className="min-w-0 flex-1 truncate text-left text-sm"
              >
                <span
                  className={
                    novel.last_read_chapter === c.idx ? "text-orange-400" : ""
                  }
                >
                  {c.title}
                </span>
                {novel.last_read_chapter === c.idx && (
                  <span className="ml-2 text-xs text-orange-400">reading</span>
                )}
              </button>
              {c.downloaded ? (
                <>
                  <span className="text-emerald-500" title="Text downloaded">
                    <CheckIcon width={14} height={14} />
                  </span>
                  <button
                    onClick={() => deleteOne(c)}
                    className="rounded px-2.5 py-1.5 text-xs text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                    title="Delete downloaded content"
                  >
                    Delete
                  </button>
                </>
              ) : (
                <button
                  onClick={() => downloadOne(c)}
                  disabled={busyIdx === c.idx || batchBusy}
                  className="rounded p-2 text-zinc-400 hover:bg-zinc-800 disabled:opacity-50"
                  title="Download chapter text"
                >
                  {busyIdx === c.idx ? (
                    <span className="text-xs">…</span>
                  ) : (
                    <DownloadIcon width={14} height={14} />
                  )}
                </button>
              )}
              {audio.canDownload && (
                <button
                  onClick={() => downloadChapterAudio(c)}
                  disabled={audioBusy}
                  title={
                    audioJob?.currentChapterId === c.id
                      ? "Downloading audio…"
                      : audioMatches(audioDl.get(c.id))
                        ? "TTS audio downloaded for offline"
                        : audioDl.get(c.id)
                          ? "Audio was saved with other settings. Click to download again."
                          : "Download TTS audio for offline"
                  }
                  className={`shrink-0 rounded p-2 disabled:opacity-50 ${
                    audioMatches(audioDl.get(c.id))
                      ? "text-orange-400"
                      : audioDl.get(c.id)
                        ? "text-orange-500/60 hover:bg-zinc-800"
                        : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                  }`}
                >
                  {audioJob?.currentChapterId === c.id ? (
                    <span className="block h-3.5 w-3.5 animate-spin rounded-full border-2 border-zinc-600 border-t-orange-400" />
                  ) : (
                    <HeadphonesIcon width={15} height={15} />
                  )}
                </button>
              )}
            </li>
          ))}
        </ul>
        {sorted.length > visibleCount && (
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="text-xs text-zinc-600">
              Showing {visibleCount} of {sorted.length}
            </p>
            <button
              onClick={() => setVisibleCount((v) => v + 100)}
              className="rounded-md bg-zinc-800 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
            >
              Load 100 more
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
