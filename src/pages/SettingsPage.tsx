// Settings: global pronunciation dictionary (implementation.md §5) and
// audio-cache management.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { exportBackupFile, restoreBackupFile } from "../lib/backupFile";
import { openLogViewer } from "../lib/log";
import { ChevronDownIcon, ChevronUpIcon } from "../components/icons";
import {
  addRule,
  clearAudioDownloads,
  deleteRule,
  fetchAudioCacheTotal,
  fetchRules,
  type DictRule,
} from "../lib/db";
import { formatBytes } from "../lib/format";
import {
  DEFAULT_READER_SETTINGS,
  FONT_FAMILIES,
  loadImportSettings,
  loadReaderSettings,
  loadUpdateCheckHours,
  PROGRESS_POSITIONS,
  saveImportSettings,
  saveReaderSettings,
  saveUpdateCheckHours,
  BACKGROUNDS,
  swatches,
  textColor,
  CHAPTER_INFO_LABELS,
  type ReaderSettings,
} from "../lib/settings";
import { loadAppTheme, saveAppTheme, useAppTheme, type AppTheme } from "../lib/theme";
import {
  lastSyncResult,
  loadSyncSettings,
  saveSyncSettings,
  syncNow,
  type SyncResult,
  type SyncSettings,
} from "../lib/sync";

/** Color choices shown as sample text, with the picked one named below. */
function Swatches({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: string;
  options: { key: string; label: string; color: string; background: string }[];
  onChange: (key: string) => void;
}) {
  return (
    <div role="group" aria-label={name}>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.key}
            onClick={() => onChange(o.key)}
            aria-label={o.label}
            aria-pressed={o.key === value}
            title={o.label}
            className={`h-10 w-10 rounded-md border font-serif text-base ${
              o.key === value
                ? "border-orange-500 ring-1 ring-orange-500"
                : "border-zinc-700 hover:border-zinc-500"
            }`}
            style={{ color: o.color, backgroundColor: o.background }}
          >
            Aa
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-zinc-500">{options.find((o) => o.key === value)?.label}</p>
    </div>
  );
}

function AppearanceSection() {
  const [t, setT] = useState(loadAppTheme);

  function update(patch: Partial<AppTheme>) {
    const next = { ...t, ...patch };
    setT(next);
    saveAppTheme(next);
  }

  const pick = (name: string, key: "theme" | "day" | "night") => (
    <Swatches
      name={name}
      value={t[key]}
      options={swatches.background()}
      onChange={(v) => update({ [key]: v })}
    />
  );
  const from = (name: string, key: "dayFrom" | "nightFrom") => (
    <label className="flex items-center gap-2 text-zinc-400">
      From
      <input
        type="time"
        value={t[key]}
        // clearing the field gives ""
        onChange={(e) => e.target.value && update({ [key]: e.target.value })}
        aria-label={`${name} starts at`}
        className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
      />
    </label>
  );

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Appearance</h2>
      <p className="text-sm text-zinc-500">
        Colors of the whole app. The reader follows them unless you pick another background there.
      </p>
      <div className="grid max-w-xl grid-cols-[6.5rem_1fr] items-center gap-x-3 gap-y-3 text-sm sm:grid-cols-[8rem_1fr] sm:gap-x-4">
        {!t.auto && (
          <>
            <span className="text-zinc-400">Theme</span>
            {pick("Theme", "theme")}
          </>
        )}
        <span className="text-zinc-400">Day and night</span>
        <label className="flex items-center gap-2 text-zinc-400">
          <input
            type="checkbox"
            checked={t.auto}
            onChange={(e) => update({ auto: e.target.checked })}
          />
          Switch between two themes by the clock
        </label>
        {t.auto && (
          <>
            <span className="self-start pt-2 text-zinc-400">Day</span>
            <div className="space-y-2">
              {from("Day", "dayFrom")}
              {pick("Day theme", "day")}
            </div>
            <span className="self-start pt-2 text-zinc-400">Night</span>
            <div className="space-y-2">
              {from("Night", "nightFrom")}
              {pick("Night theme", "night")}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function ReadingSection() {
  const [rs, setRs] = useState<ReaderSettings>(loadReaderSettings);
  const appTheme = useAppTheme();
  const background = rs.background === "app" ? appTheme : rs.background;

  function update(patch: Partial<ReaderSettings>) {
    const next = { ...rs, ...patch };
    setRs(next);
    saveReaderSettings(next);
  }

  const selectCls =
    "rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm";
  const progressPreset = PROGRESS_POSITIONS.findIndex(
    (p) => p.x === rs.progressX && p.y === rs.progressY,
  );

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Reading</h2>
      <p className="text-sm text-zinc-500">
        How the reader looks. Size, spacing and background can also be changed while reading.
      </p>

      <div className="grid max-w-xl grid-cols-[6.5rem_1fr] items-center gap-x-3 gap-y-3 text-sm sm:grid-cols-[8rem_1fr] sm:gap-x-4">
        <span className="text-zinc-400">Text size</span>
        <span className="flex items-center gap-3">
          <input
            type="range"
            min={14}
            max={28}
            step={1}
            value={rs.fontSize}
            onChange={(e) => update({ fontSize: Number(e.target.value) })}
            className="min-w-0 max-w-48 flex-1"
          />
          <span className="tabular-nums text-zinc-400">{rs.fontSize}px</span>
        </span>

        <span className="text-zinc-400">Line spacing</span>
        <span className="flex items-center gap-3">
          <input
            type="range"
            min={1.3}
            max={2.4}
            step={0.1}
            value={rs.lineHeight}
            onChange={(e) => update({ lineHeight: Number(e.target.value) })}
            className="min-w-0 max-w-48 flex-1"
          />
          <span className="tabular-nums text-zinc-400">
            {rs.lineHeight.toFixed(1)}
          </span>
        </span>

        <span className="text-zinc-400">Font</span>
        <select
          value={rs.font}
          onChange={(e) => update({ font: e.target.value })}
          className={selectCls}
        >
          {Object.entries(FONT_FAMILIES).map(([key, f]) => (
            <option key={key} value={key}>
              {f.label}
            </option>
          ))}
        </select>

        <span className="text-zinc-400">Text width</span>
        <select
          value={rs.width}
          onChange={(e) =>
            update({ width: e.target.value as ReaderSettings["width"] })
          }
          className={selectCls}
        >
          <option value="full">Full window</option>
          <option value="medium">Medium</option>
          <option value="narrow">Narrow</option>
        </select>

        <span className="text-zinc-400">Text color</span>
        <Swatches
          name="Text color"
          value={rs.color}
          options={swatches.text(background)}
          onChange={(color) => update({ color })}
        />

        <span className="text-zinc-400">Background</span>
        <Swatches
          name="Background"
          value={rs.background}
          options={swatches.readerBackground(rs.color, appTheme)}
          onChange={(background) => update({ background })}
        />

        <span className="text-zinc-400">Listening screen</span>
        <label className="flex items-center gap-2 text-zinc-400">
          <input
            type="checkbox"
            checked={rs.listenScreen}
            onChange={(e) => update({ listenScreen: e.target.checked })}
          />
          Open a full-screen player when you press Play
        </label>

        <span className="text-zinc-400">After the sleep timer</span>
        <label className="flex items-center gap-2 text-zinc-400">
          <input
            type="checkbox"
            checked={rs.askAsleep}
            onChange={(e) => update({ askAsleep: e.target.checked })}
          />
          Ask where you fell asleep
        </label>

        <span className="text-zinc-400">Auto-download ahead</span>
        <select
          value={rs.prefetch}
          onChange={(e) => update({ prefetch: Number(e.target.value) })}
          className={selectCls}
          title="Downloads the next chapters while you read, so you can go offline"
        >
          <option value={0}>Off</option>
          <option value={3}>Next 3 chapters</option>
          <option value={5}>Next 5 chapters</option>
          <option value={10}>Next 10 chapters</option>
        </select>

        <span className="text-zinc-400">Bookmarks</span>
        <label className="flex items-center gap-2 text-zinc-400">
          <input
            type="checkbox"
            checked={rs.bookmarksEnabled}
            onChange={(e) => update({ bookmarksEnabled: e.target.checked })}
          />
          Show in reader
        </label>

        <span className="text-zinc-400">Find in chapter</span>
        <label className="flex items-center gap-2 text-zinc-400">
          <input
            type="checkbox"
            checked={rs.findEnabled}
            onChange={(e) => update({ findEnabled: e.target.checked })}
          />
          Show in reader
        </label>

        <span className="text-zinc-400">Chapter progress</span>
        <label className="flex items-center gap-2 text-zinc-400">
          <input
            type="checkbox"
            checked={rs.progressEnabled}
            onChange={(e) => update({ progressEnabled: e.target.checked })}
          />
          Show chapter info
        </label>

        {rs.progressEnabled && (
          <>
            <span className="text-zinc-400">Progress position</span>
            <select
              value={progressPreset}
              onChange={(e) => {
                const p = PROGRESS_POSITIONS[Number(e.target.value)];
                if (p) update({ progressX: p.x, progressY: p.y });
              }}
              className={selectCls}
              title="In the reader, hold the label and drag it anywhere"
            >
              {PROGRESS_POSITIONS.map((p, i) => (
                <option key={p.label} value={i}>
                  {p.label}
                </option>
              ))}
              {progressPreset === -1 && (
                <option value={-1}>Custom</option>
              )}
            </select>

            <span className="text-zinc-400">Shown</span>
            <div className="flex flex-col gap-1">
              {rs.chapterInfo.map((item, n) => (
                <div key={item.key} className="flex items-center gap-2 text-zinc-400">
                  <label className="flex flex-1 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={item.on}
                      onChange={(e) =>
                        update({
                          chapterInfo: rs.chapterInfo.map((x) =>
                            x.key === item.key ? { ...x, on: e.target.checked } : x,
                          ),
                        })
                      }
                    />
                    {CHAPTER_INFO_LABELS[item.key]}
                  </label>
                  {[-1, 1].map((d) => (
                    <button
                      key={d}
                      disabled={n + d < 0 || n + d >= rs.chapterInfo.length}
                      onClick={() => {
                        const list = [...rs.chapterInfo];
                        [list[n], list[n + d]] = [list[n + d], list[n]];
                        update({ chapterInfo: list });
                      }}
                      className="rounded px-1.5 py-0.5 text-zinc-500 hover:bg-zinc-800 disabled:opacity-30"
                      aria-label={d < 0 ? "Move up" : "Move down"}
                    >
                      {d < 0 ? <ChevronUpIcon width={14} height={14} /> : <ChevronDownIcon width={14} height={14} />}
                    </button>
                  ))}
                </div>
              ))}
            </div>

            <span className="text-zinc-400">Layout</span>
            <select
              value={rs.chapterInfoStacked ? "stacked" : "line"}
              onChange={(e) => update({ chapterInfoStacked: e.target.value === "stacked" })}
              className={selectCls}
            >
              <option value="stacked">One item per line</option>
              <option value="line">All on one line</option>
            </select>

            <span className="text-zinc-400">Chapter times</span>
            <select
              value={rs.chapterTimeMode}
              onChange={(e) => update({ chapterTimeMode: e.target.value as "total" | "left" })}
              className={selectCls}
            >
              <option value="total">Whole chapter</option>
              <option value="left">Left from where you are</option>
            </select>
          </>
        )}

        <span className="text-zinc-400">Reading speed</span>
        <label className="flex items-center gap-2 text-zinc-400" title="Used for reading-time estimates. Average adults read about 238 words per minute.">
          <input
            type="number"
            min={50}
            max={1500}
            step={10}
            value={rs.readingWpm}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (v >= 50 && v <= 1500) update({ readingWpm: v });
            }}
            className="w-20 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm"
          />
          words per minute
        </label>

        <span className="text-zinc-400">Hidden paragraphs</span>
        <label className="flex items-center gap-2 text-zinc-400" title="Long-press (or right-click) a paragraph in the reader to hide it">
          <input
            type="checkbox"
            checked={rs.showHidden}
            onChange={(e) => update({ showHidden: e.target.checked })}
          />
          Show them crossed out (to unhide)
        </label>
      </div>

      <div
        className="max-w-xl rounded-lg border border-zinc-800 p-4"
        style={{
          backgroundColor: BACKGROUNDS[background].page,
          fontSize: rs.fontSize,
          lineHeight: rs.lineHeight,
          fontFamily: FONT_FAMILIES[rs.font]?.css,
          color: textColor(rs.color, background),
        }}
      >
        Preview: The quick brown fox jumps over the lazy dog.
      </div>

      <button
        onClick={() => {
          setRs(DEFAULT_READER_SETTINGS);
          saveReaderSettings(DEFAULT_READER_SETTINGS);
        }}
        className="rounded-md bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
      >
        Reset to defaults
      </button>
    </section>
  );
}

function LibrarySection() {
  const [hours, setHours] = useState(loadUpdateCheckHours);
  const [imp, setImp] = useState(loadImportSettings);

  function updateImport(patch: Partial<typeof imp>) {
    const next = { ...imp, ...patch };
    setImp(next);
    saveImportSettings(next);
  }

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Library</h2>
      <p className="text-sm text-zinc-500">
        Looks for new chapters when the app starts. Novels with new chapters
        get a badge in the Library.
      </p>
      <label className="flex items-center gap-3 text-sm text-zinc-400">
        Check for new chapters
        <select
          value={hours}
          onChange={(e) => {
            const h = Number(e.target.value);
            setHours(h);
            saveUpdateCheckHours(h);
          }}
          className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm"
        >
          <option value={0}>Off</option>
          <option value={6}>Every 6 hours</option>
          <option value={12}>Every 12 hours</option>
          <option value={24}>Once a day</option>
        </select>
      </label>

      <h3 className="pt-2 text-sm font-medium text-zinc-300">Importing books (.epub, .pdf, .txt)</h3>
      <label className="flex items-start gap-2 text-sm text-zinc-400">
        <input
          type="checkbox"
          className="mt-1"
          checked={imp.clean}
          onChange={(e) => updateImport({ clean: e.target.checked })}
        />
        <span>
          Clean up text
          <span className="block text-xs text-zinc-500">
            Removes contents lists, page headers, page numbers and repeated
            titles, and joins sentences split across PDF lines.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm text-zinc-400">
        <input
          type="checkbox"
          className="mt-1"
          checked={imp.skipExtras}
          onChange={(e) => updateImport({ skipExtras: e.target.checked })}
        />
        <span>
          Skip front and back matter
          <span className="block text-xs text-zinc-500">
            Leaves out cover, copyright, contents, dedication and advert
            pages. Only affects new imports.
          </span>
        </span>
      </label>
    </section>
  );
}

function SyncSection() {
  const [ss, setSs] = useState<SyncSettings>(loadSyncSettings);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<SyncResult | null>(lastSyncResult);

  function update(patch: Partial<SyncSettings>) {
    const next = { ...ss, ...patch };
    setSs(next);
    saveSyncSettings(next);
  }

  async function runSync() {
    setBusy(true);
    const r = await syncNow();
    if (r) setLast(r);
    setBusy(false);
  }

  const ready = ss.enabled && ss.url.trim() !== "" && ss.token.trim() !== "";
  const inputCls =
    "min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm";

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Sync</h2>
      <p className="text-sm text-zinc-500">
        Keeps your library and reading positions the same on all your devices,
        through your own server (see{" "}
        <code className="rounded bg-zinc-900 px-1">sync-server/</code> in the
        repo). The newest position wins. Removing a novel removes it
        everywhere, unless you have read it on another device since.
        Downloaded chapters are not synced. To move imported files, use
        Library Backup.
      </p>

      <label className="flex items-center gap-2 text-sm text-zinc-400">
        <input
          type="checkbox"
          checked={ss.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
        />
        Enable sync
      </label>

      <div className="grid max-w-xl grid-cols-[6.5rem_1fr] items-center gap-x-3 gap-y-3 text-sm sm:grid-cols-[8rem_1fr] sm:gap-x-4">
        <span className="text-zinc-400">Server URL</span>
        <input
          value={ss.url}
          onChange={(e) => update({ url: e.target.value })}
          placeholder="https://sync.example.com"
          className={inputCls}
        />

        <span className="text-zinc-400">Token</span>
        <input
          type="password"
          value={ss.token}
          onChange={(e) => update({ token: e.target.value })}
          placeholder="from the server's .env"
          className={inputCls}
        />

        <span className="text-zinc-400">Device name</span>
        <input
          value={ss.deviceName}
          onChange={(e) => update({ deviceName: e.target.value })}
          className={inputCls}
        />
      </div>

      <div className="flex items-center gap-3">
        <button
          onClick={runSync}
          disabled={!ready || busy}
          className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700 disabled:opacity-50"
        >
          {busy ? "Syncing..." : "Sync now"}
        </button>
        {last && (
          <span
            className={`text-xs ${last.ok ? "text-zinc-500" : "text-red-400"}`}
          >
            {new Date(last.at).toLocaleString()}: {last.detail}
          </span>
        )}
      </div>
    </section>
  );
}

export default function SettingsPage() {
  const [rules, setRules] = useState<DictRule[]>([]);
  const [pattern, setPattern] = useState("");
  const [replacement, setReplacement] = useState("");
  const [isRegex, setIsRegex] = useState(false);
  const [status, setStatus] = useState("");
  const [edgeTest, setEdgeTest] = useState("");
  const [audioTotal, setAudioTotal] = useState<{
    chapters: number;
    bytes: number;
  } | null>(null);

  const reload = () =>
    fetchRules()
      .then(setRules)
      .catch((e) => setStatus(String(e)));

  const reloadAudioTotal = () =>
    fetchAudioCacheTotal()
      .then(setAudioTotal)
      .catch(() => {});

  useEffect(() => {
    void reload();
    void reloadAudioTotal();
  }, []);

  async function add() {
    if (!pattern) return;
    await addRule(pattern, replacement, isRegex, null);
    setPattern("");
    setReplacement("");
    setIsRegex(false);
    await reload();
  }

  async function testEdge() {
    setEdgeTest("Testing...");
    try {
      const ms = await invoke<number>("test_edge_tts");
      setEdgeTest(`Edge voices work (${ms} ms).`);
    } catch (e) {
      const msg = String(e);
      setEdgeTest(
        msg.includes("403")
          ? `Microsoft refused the request (403). The app needs an update to use Edge voices again. (${msg})`
          : `Edge test failed: ${msg}`,
      );
    }
  }

  async function clearCache() {
    try {
      const n = await invoke<number>("clear_tts_cache");
      // MP3s and the manifest are separate stores; wipe both.
      await clearAudioDownloads();
      await reloadAudioTotal();
      setStatus(`Cleared ${n} cached audio files.`);
    } catch (e) {
      setStatus(`Cache clear failed: ${e}`);
    }
  }

  async function exportLibrary() {
    try {
      const path = await save({
        title: "Export library backup",
        defaultPath: "vates-novel-library-backup.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!path) return;
      setStatus("Exporting library…");
      await exportBackupFile(path);
      setStatus(`Library exported to ${path}.`);
    } catch (e) {
      setStatus(`Export failed: ${e}`);
    }
  }

  async function importLibrary() {
    try {
      const path = await open({
        title: "Import library backup",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!path || Array.isArray(path)) return;
      setStatus("Importing library…");
      const { novelsAdded, novelsSkipped } = await restoreBackupFile(path);
      setStatus(
        `Imported ${novelsAdded} novel(s)` +
          (novelsSkipped > 0 ? ` (${novelsSkipped} already in library).` : "."),
      );
    } catch (e) {
      setStatus(`Import failed: ${e}`);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <AppearanceSection />

      <ReadingSection />

      <LibrarySection />

      <SyncSection />

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Pronunciation Dictionary</h2>
        <p className="text-sm text-zinc-500">
          Fix names and words the voice gets wrong. This changes what is
          spoken, not the text on screen.
        </p>

        <div className="flex flex-wrap gap-2">
          <input
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="Find (e.g. Lin Feng)"
            className="min-w-40 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm"
          />
          <input
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            placeholder="Speak as (e.g. Lin Fung)"
            className="min-w-40 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm"
          />
          <label
            className="flex items-center gap-1.5 text-xs text-zinc-400"
            title="Match a pattern instead of exact text, e.g. Lin (Feng|Fung)"
          >
            <input
              type="checkbox"
              checked={isRegex}
              onChange={(e) => setIsRegex(e.target.checked)}
            />
            regex
          </label>
          <button
            onClick={add}
            disabled={!pattern}
            className="rounded-md bg-orange-600 px-4 py-2 text-sm font-medium hover:bg-orange-500 disabled:opacity-50"
          >
            Add
          </button>
        </div>
        <p className="text-xs text-zinc-500">
          Find matches the exact text anywhere. Turn on{" "}
          <span className="text-zinc-400">regex</span> to match a pattern, like
          a name with two spellings. Use{" "}
          <code className="rounded bg-zinc-900 px-1">$1</code>,{" "}
          <code className="rounded bg-zinc-900 px-1">$2</code> in Speak as to
          reuse parts of the match.
        </p>

        {rules.length > 0 ? (
          <ul className="divide-y divide-zinc-800/60 rounded-lg border border-zinc-800">
            {rules.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 break-all font-mono">{r.pattern}</span>
                <span className="text-zinc-500">to</span>
                <span className="min-w-0 break-all font-mono">
                  {r.replacement || "(nothing)"}
                </span>
                {r.is_regex ? (
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">
                    regex
                  </span>
                ) : null}
                <button
                  onClick={() => deleteRule(r.id).then(reload)}
                  className="ml-auto rounded px-2.5 py-1.5 text-xs text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-zinc-500">No rules yet.</p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Audio Cache</h2>
        <p className="text-sm text-zinc-500">
          Audio you have listened to is saved, so it plays again without the
          internet. Clearing frees up space and also removes chapters you
          downloaded for offline listening.
        </p>
        {audioTotal && audioTotal.chapters > 0 && (
          <p className="text-sm text-zinc-400">
            {audioTotal.chapters} chapter
            {audioTotal.chapters === 1 ? "" : "s"} downloaded for offline ({formatBytes(audioTotal.bytes)}).
          </p>
        )}
        <button
          onClick={clearCache}
          className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700"
        >
          Clear audio cache
        </button>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Edge Voices</h2>
        <p className="text-sm text-zinc-500">
          Checks that the online voices work, and shows the error if they
          don't.
        </p>
        <button
          onClick={testEdge}
          className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700"
        >
          Test Edge voice
        </button>
        {edgeTest && <p className="text-sm text-zinc-400">{edgeTest}</p>}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Library Backup</h2>
        <p className="text-sm text-zinc-500">
          Saves your whole library to one file: novels, downloaded chapters,
          pronunciation rules, collections and bookmarks. Importing never
          overwrites a novel you already have.
        </p>
        <div className="flex gap-2">
          <button
            onClick={exportLibrary}
            className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700"
          >
            Export Library
          </button>
          <button
            onClick={importLibrary}
            className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700"
          >
            Import Library
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Logs</h2>
        <p className="text-sm text-zinc-500">
          Errors and crashes are saved here. You can export the log to share it.
        </p>
        <button
          onClick={openLogViewer}
          className="rounded-md bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700"
        >
          Show logs
        </button>
      </section>

      {status && <p className="break-words text-sm text-zinc-500">{status}</p>}
    </div>
  );
}
