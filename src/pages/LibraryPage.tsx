import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { readFile } from "@tauri-apps/plugin-fs";
import { getNovelDetails, importLocalNovel, listSources } from "../lib/api";
import {
  addImportedNovel,
  createCollection,
  deleteCollection,
  fetchAllNovelCollections,
  fetchCollections,
  fetchLibrary,
  mergeChapters,
  type Collection,
  type RecentNovel,
} from "../lib/db";
import { subscribeLibraryUpdates } from "../lib/libraryEvents";
import { loadShelfPrefs, saveShelfPrefs } from "../lib/shelf";
import { loadImportSettings } from "../lib/settings";
import ShelfView from "../components/shelf/ShelfView";
import BookCustomizer from "../components/shelf/BookCustomizer";
import CollectionStacks from "../components/CollectionStacks";
import NewCollection from "../components/NewCollection";
import { readStatus, STATUS_LABELS, type ReadStatus } from "../lib/status";
import { EditIcon, StarIcon } from "../components/icons";
import type { LibraryNovel } from "../types";

type SortBy = "recent" | "read" | "title" | "author" | "progress" | "rating";

const SORT_LABELS: Record<SortBy, string> = {
  recent: "Recently Added",
  read: "Recently Read",
  title: "Title (A-Z)",
  author: "Author (A-Z)",
  progress: "Completion",
  rating: "Rating",
};

function completion(n: LibraryNovel): number {
  if (n.chapter_count <= 0 || n.last_read_chapter == null) return 0;
  return Math.min(1, n.last_read_chapter / n.chapter_count);
}

const LOADING = "Loading…";
const EMPTY = "Your library is empty. Add novels from Browse.";

const SORT_KEY = "library-sort";
const loadSort = (): SortBy => {
  const s = localStorage.getItem(SORT_KEY) as SortBy;
  return s in SORT_LABELS ? s : "recent";
};

// what was on screen, so coming back from a novel doesn't start over
const last: {
  search: string;
  status: ReadStatus | "all";
  collection: number | "all";
  scroll: number;
} = { search: "", status: "all", collection: "all", scroll: 0 };

interface Props {
  onOpen: (novelId: number) => void;
  recents: RecentNovel[];
  onRead: (r: RecentNovel) => void;
}

export default function LibraryPage({ onOpen, recents, onRead }: Props) {
  const [novels, setNovels] = useState<LibraryNovel[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collectionMap, setCollectionMap] = useState<Map<number, number[]>>(new Map());
  const [activeCollection, setActiveCollection] = useState(last.collection);
  const [statusFilter, setStatusFilter] = useState(last.status);
  const [search, setSearch] = useState(last.search);
  const [sortBy, setSortBy] = useState(loadSort);
  const [status, setStatus] = useState(LOADING);
  const [importing, setImporting] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [view, setView] = useState(() => loadShelfPrefs().view);
  const [coverFor, setCoverFor] = useState<LibraryNovel | null>(null);

  Object.assign(last, { search, status: statusFilter, collection: activeCollection });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const restoreTo = useRef<number | null>(last.scroll);
  useLayoutEffect(() => {
    const scroller = rootRef.current?.closest("main");
    return () => {
      if (scroller) last.scroll = scroller.scrollTop;
    };
  }, []);
  useLayoutEffect(() => {
    if (restoreTo.current === null || novels.length === 0) return;
    rootRef.current?.closest("main")?.scrollTo(0, restoreTo.current);
    restoreTo.current = null;
  }, [novels]);

  function changeView(v: "grid" | "shelf") {
    setView(v);
    saveShelfPrefs({ ...loadShelfPrefs(), view: v });
  }

  const reload = () =>
    Promise.all([fetchLibrary(), fetchCollections(), fetchAllNovelCollections()])
      .then(([n, c, m]) => {
        setNovels(n);
        setCollections(c);
        setCollectionMap(m);
        // keep the result of an import or update check on screen
        setStatus((s) => (!n.length ? EMPTY : s === LOADING || s === EMPTY ? "" : s));
      })
      .catch((e) => setStatus(`Failed to load library: ${e}`));

  useEffect(() => {
    void reload();
    // Refresh badges if the background update check finds new chapters
    // while this screen is open.
    return subscribeLibraryUpdates(() => void reload());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function importNovel() {
    const path = await open({
      title: "Import a novel",
      filters: [{ name: "Novel files", extensions: ["epub", "pdf", "txt"] }],
    });
    if (!path || Array.isArray(path)) return;
    setImporting(true);
    setStatus("Importing…");
    try {
      const bytes = await readFile(path);
      const fileName = path.replace(/\\/g, "/").split("/").pop() ?? "";
      const imported = await importLocalNovel(fileName, bytes, loadImportSettings());
      await addImportedNovel(imported);
      setStatus(`Imported "${imported.title}" (${imported.chapters.length} chapters).`);
      await reload();
    } catch (e) {
      setStatus(`Import failed: ${e}`);
    } finally {
      setImporting(false);
    }
  }

  async function checkAllForUpdates() {
    const sources = await listSources();
    const books = new Set(sources.filter((s) => s.kind === "book").map((s) => s.id));
    const targets = novels.filter((n) => n.source_id !== "local" && !books.has(n.source_id));
    if (targets.length === 0) return;
    setCheckingUpdates(true);
    let novelsWithNew = 0;
    let chaptersAdded = 0;
    let failed = 0;
    for (let i = 0; i < targets.length; i++) {
      const n = targets[i];
      setStatus(`Checking for updates… (${i + 1}/${targets.length}) ${n.title}`);
      try {
        const details = await getNovelDetails(n.source_id, n.novel_url);
        const added = await mergeChapters(n.id, details);
        if (added > 0) {
          novelsWithNew++;
          chaptersAdded += added;
        }
      } catch {
        // offline, rate-limited or the site is down; still check the rest
        failed++;
      }
    }
    const missed = failed ? ` ${failed} of ${targets.length} could not be checked.` : "";
    setStatus(
      (novelsWithNew > 0
        ? `Found ${chaptersAdded} new chapter${chaptersAdded === 1 ? "" : "s"} across ${novelsWithNew} novel${novelsWithNew === 1 ? "" : "s"}.`
        : "No new chapters.") + missed,
    );
    setCheckingUpdates(false);
    await reload();
  }

  async function newCollection(name: string) {
    await createCollection(name);
    await reload();
  }

  async function removeCollection(c: Collection) {
    if (!window.confirm(`Delete the collection "${c.name}"? Novels stay in your library.`))
      return;
    await deleteCollection(c.id);
    if (activeCollection === c.id) setActiveCollection("all");
    await reload();
  }

  // most recent book that isn't finished or dropped
  const current = recents
    .map((r) => ({ r, n: novels.find((n) => n.id === r.id) }))
    .find(({ n }) => n && readStatus(n) === "reading");

  const picked = collections.find((c) => c.id === activeCollection);
  const stacks = useMemo(
    () => [
      { id: "all" as const, name: "All books", novels },
      ...collections.map((c) => ({
        ...c,
        novels: novels.filter((n) => collectionMap.get(n.id)?.includes(c.id)),
      })),
    ],
    [novels, collections, collectionMap],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = novels;
    if (activeCollection !== "all") {
      list = list.filter((n) => collectionMap.get(n.id)?.includes(activeCollection));
    }
    if (statusFilter !== "all") list = list.filter((n) => readStatus(n) === statusFilter);
    if (q) {
      list = list.filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          (n.author ?? "").toLowerCase().includes(q),
      );
    }
    const sorted = [...list];
    switch (sortBy) {
      case "title":
        sorted.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case "author":
        sorted.sort((a, b) => (a.author ?? "").localeCompare(b.author ?? ""));
        break;
      case "progress":
        sorted.sort((a, b) => completion(b) - completion(a));
        break;
      case "rating":
        sorted.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
        break;
      case "read":
        sorted.sort((a, b) => (b.last_read_at ?? "").localeCompare(a.last_read_at ?? ""));
        break;
      case "recent":
      default:
        sorted.sort((a, b) => b.added_at.localeCompare(a.added_at));
    }
    return sorted;
  }, [novels, activeCollection, collectionMap, statusFilter, search, sortBy]);

  return (
    <div ref={rootRef} className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold">Library</h2>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={checkAllForUpdates}
            disabled={checkingUpdates || novels.length === 0}
            className="rounded-md bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
            title="Re-check every novel's source for new chapters"
          >
            {checkingUpdates ? "Checking…" : "Check Updates"}
          </button>
          <button
            onClick={importNovel}
            disabled={importing}
            className="rounded-md bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
            title="Import a local .epub, .pdf or .txt file"
          >
            {importing ? "Importing…" : "Import Novel"}
          </button>
        </div>
      </div>

      {/* wide screens have this in the sidebar */}
      {current?.n && (
        <button
          onClick={() => onRead(current.r)}
          className="flex w-full items-center gap-3 rounded-lg bg-zinc-900 p-3 text-left md:hidden"
        >
          {(current.n.shelf_cover || current.n.cover_url) && (
            <img
              src={current.n.shelf_cover || current.n.cover_url!}
              alt=""
              className="h-20 w-14 shrink-0 rounded object-cover"
            />
          )}
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-sm font-medium">{current.n.title}</span>
            <span className="mt-0.5 block text-xs text-zinc-400">
              Chapter {current.n.last_read_chapter} of {current.n.chapter_count}
            </span>
            <span className="mt-2 block h-1 overflow-hidden rounded-full bg-zinc-800">
              <span
                className="block h-full bg-orange-600"
                style={{ width: `${Math.round(completion(current.n) * 100)}%` }}
              />
            </span>
          </span>
          <span className="shrink-0 rounded-full bg-orange-600 px-4 py-2.5 text-sm font-medium text-white">
            Continue
          </span>
        </button>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search your library…"
          className="min-w-48 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ReadStatus | "all")}
          aria-label="Filter by status"
          className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm"
        >
          <option value="all">Any status</option>
          {Object.entries(STATUS_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        {view === "grid" && (
          <select
            value={sortBy}
            aria-label="Sort by"
            onChange={(e) => {
              setSortBy(e.target.value as SortBy);
              localStorage.setItem(SORT_KEY, e.target.value);
            }}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm"
          >
            {Object.entries(SORT_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        )}
        <div className="flex overflow-hidden rounded-md border border-zinc-700 text-sm">
          {(["grid", "shelf"] as const).map((v) => (
            <button
              key={v}
              onClick={() => changeView(v)}
              className={`px-3 py-1.5 ${view === v ? "bg-orange-600 text-white" : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800"}`}
              title={v === "shelf" ? "Experimental bookshelf view" : "Cover grid"}
            >
              {v === "grid" ? "Grid" : "Shelf"}
            </button>
          ))}
        </div>
      </div>

      {collections.length === 0 ? (
        <NewCollection onCreate={newCollection} />
      ) : (
        <div className="space-y-2">
          <CollectionStacks stacks={stacks} active={activeCollection} onPick={setActiveCollection} />
          <div className="flex flex-wrap items-center gap-2">
            <NewCollection onCreate={newCollection} />
            {picked && (
              <button
                onClick={() => removeCollection(picked)}
                className="rounded-full px-4 py-2 text-xs text-red-400 hover:bg-zinc-800"
              >
                Delete “{picked.name}”
              </button>
            )}
          </div>
        </div>
      )}

      {status && <p className="text-sm text-zinc-500">{status}</p>}
      {novels.length > 0 && visible.length === 0 && (
        <p className="py-8 text-center text-sm text-zinc-500">
          Nothing here.{" "}
          <button
            onClick={() => {
              setSearch("");
              setStatusFilter("all");
              setActiveCollection("all");
            }}
            className="text-orange-400 underline underline-offset-2 hover:text-orange-300"
          >
            Show all books
          </button>
        </p>
      )}

      {view === "shelf" && (
        <ShelfView
          novels={visible}
          filtered={activeCollection !== "all" || statusFilter !== "all" || search.trim() !== ""}
          onOpen={onOpen}
          onChanged={() => void reload()}
        />
      )}

      <div
        className={
          view === "shelf"
            ? "hidden"
            : "grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4"
        }
      >
        {visible.map((n) => (
          <div key={n.id} className="group relative">
            <button
              onClick={() => onOpen(n.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setCoverFor(n);
              }}
              className="flex w-full flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 text-left transition-colors hover:border-zinc-600"
            >
              <div className="relative flex aspect-[2/3] w-full items-center justify-center bg-zinc-800">
                {n.shelf_cover || n.cover_url ? (
                  <img
                    src={n.shelf_cover || n.cover_url!}
                    alt={n.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-5xl font-bold text-zinc-600">{n.title.charAt(0)}</span>
                )}
                {n.new_chapters_count > 0 && (
                  <span className="absolute right-1.5 top-1.5 rounded-full bg-orange-600 px-2 py-0.5 text-[11px] font-semibold text-white shadow">
                    +{n.new_chapters_count} new
                  </span>
                )}
              </div>
              <div className="w-full p-3">
                <div className="truncate text-sm font-medium" title={n.title}>
                  {n.title}
                </div>
                <div className="truncate text-xs text-zinc-500">
                  {n.author ?? "Unknown"} · {n.chapter_count} ch
                </div>
                <div className="mt-1 flex items-center justify-between text-xs text-zinc-400">
                  {STATUS_LABELS[readStatus(n)]}
                  {n.rating != null && (
                    <span className="flex items-center gap-1 tabular-nums" aria-label={`Rated ${n.rating} of 5`}>
                      <StarIcon width={12} height={12} className="text-orange-500" />
                      {n.rating}
                    </span>
                  )}
                </div>
                {n.last_read_chapter != null && n.chapter_count > 0 && (
                  <div className="mt-1.5">
                    <div className="flex items-center justify-between text-[11px] text-zinc-500">
                      <span>{Math.round(completion(n) * 100)}%</span>
                      <span className="tabular-nums">
                        {n.last_read_chapter}/{n.chapter_count}
                      </span>
                    </div>
                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-zinc-800">
                      <div
                        className="h-full bg-orange-600"
                        style={{ width: `${Math.round(completion(n) * 100)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </button>
            <button
              onClick={() => setCoverFor(n)}
              className="absolute left-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white pointer-coarse:h-10 pointer-coarse:w-10 opacity-100 transition-opacity hover:bg-black/80 hover:text-orange-400 sm:opacity-0 sm:group-hover:opacity-100"
              title="Change cover"
              aria-label="Change cover"
            >
              <EditIcon width={14} height={14} />
            </button>
          </div>
        ))}
      </div>

      {coverFor && (
        <BookCustomizer
          novel={coverFor}
          coverOnly
          onClose={() => setCoverFor(null)}
          onSaved={() => {
            setCoverFor(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}
