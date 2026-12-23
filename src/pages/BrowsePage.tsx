import { useEffect, useRef, useState } from "react";
import { getNovelDetails, listSources, searchNovels } from "../lib/api";
import { addToLibrary, fetchLibrary } from "../lib/db";
import { searchAllSources, titleScore } from "../lib/migrate";
import { addBookToLibrary } from "../lib/books";
import type { SearchResult, SourceInfo } from "../types";

const ALL = "__all";
const LAST_SOURCE = "browse-source";
const keyOf = (n: { source_id: string; novel_url: string }) => n.source_id + n.novel_url;

export default function BrowsePage() {
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [owned, setOwned] = useState<Set<string>>(new Set());
  // only the newest search may show its results
  const searchId = useRef(0);

  useEffect(() => {
    fetchLibrary()
      .then((l) => setOwned(new Set(l.map(keyOf))))
      .catch(() => {});
    listSources()
      .then((s) => {
        setSources(s);
        const last = localStorage.getItem(LAST_SOURCE);
        const first = last === ALL || s.some((x) => x.id === last) ? last! : (s[0]?.id ?? "");
        setSourceId(first);
        // Empty query = popular/ranking novels as the initial view.
        if (first) void search(first, "");
      })
      .catch((e) => setStatus(`Failed to load sources: ${e}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function search(sid = sourceId, q = query) {
    const id = ++searchId.current;
    setResults([]);
    if (sid === ALL) return searchAll(q, id);
    setSearching(true);
    setStatus(q.trim() ? "Searching…" : "Loading popular novels…");
    try {
      const r = await searchNovels(sid, q);
      if (id !== searchId.current) return;
      setResults(r);
      setStatus(r.length ? "" : "No results.");
    } catch (e) {
      if (id === searchId.current) setStatus(`Search failed: ${e}`);
    } finally {
      if (id === searchId.current) setSearching(false);
    }
  }

  async function searchAll(q: string, id: number) {
    if (!q.trim()) {
      setSearching(false);
      setStatus("Type a title to search every source.");
      return;
    }
    setSearching(true);
    setStatus("Searching all sources…");
    const hits = await searchAllSources(
      q,
      (h) => {
        if (id !== searchId.current) return;
        const merged = h
          .flatMap((x) => x.results)
          .sort((a, b) => titleScore(q, b.title) - titleScore(q, a.title));
        setResults(merged);
      },
      { kinds: ["novel", "book"] },
    );
    if (id !== searchId.current) return;
    const failed = hits.filter((h) => h.error).map((h) => h.source.name);
    const total = hits.reduce((n, h) => n + h.results.length, 0);
    setStatus(
      (total ? "" : "No results.") + (failed.length ? ` Failed: ${failed.join(", ")}.` : ""),
    );
    setSearching(false);
  }

  const sourceName = (id: string) => sources.find((s) => s.id === id)?.name ?? id;

  async function add(r: SearchResult) {
    setBusy(r.novel_url);
    setStatus(`Adding "${r.title}"…`);
    try {
      if (sources.find((s) => s.id === r.source_id)?.kind === "book") {
        setStatus(`Downloading "${r.title}"…`);
        await addBookToLibrary(r.source_id, r.novel_url);
        setOwned((o) => new Set(o).add(keyOf(r)));
        setStatus(`Added "${r.title}"`);
        return;
      }
      const details = await getNovelDetails(r.source_id, r.novel_url);
      await addToLibrary(details);
      setOwned((o) => new Set(o).add(keyOf(r)));
      setStatus(`Added "${details.title}" (${details.chapters.length} chapters)`);
    } catch (e) {
      setStatus(`Add failed: ${e}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h2 className="text-xl font-semibold">Browse</h2>
      <div className="flex flex-wrap gap-2">
        <select
          value={sourceId}
          onChange={(e) => {
            setSourceId(e.target.value);
            localStorage.setItem(LAST_SOURCE, e.target.value);
            void search(e.target.value);
          }}
          className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm sm:w-auto"
        >
          <option value={ALL}>All sources</option>
          <optgroup label="Web novels">
            {sources.filter((s) => s.kind !== "book").map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="Books">
            {sources.filter((s) => s.kind === "book").map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </optgroup>
        </select>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && search()}
          placeholder="Search by title"
          className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm"
        />
        <button
          onClick={() => search()}
          disabled={searching}
          className="rounded-md bg-orange-600 px-4 py-2 text-sm font-medium hover:bg-orange-500 disabled:opacity-50"
        >
          Search
        </button>
      </div>

      {status && (
        <p role="status" className="sticky -top-4 z-10 bg-zinc-950 py-2 text-sm text-zinc-400 md:-top-6">
          {status}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
        {results.map((r) => (
          <div
            key={r.source_id + r.novel_url}
            className="flex flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900"
          >
            <div className="flex aspect-[2/3] w-full items-center justify-center bg-zinc-800">
              {r.cover_url ? (
                <img
                  src={r.cover_url}
                  alt={r.title}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="text-5xl font-bold text-zinc-600">
                  {r.title.charAt(0)}
                </span>
              )}
            </div>
            <div className="flex flex-1 flex-col gap-1 p-3">
              <div className="truncate text-sm font-medium" title={r.title}>
                {r.title}
              </div>
              <div className="text-xs text-zinc-500">
                {[
                  sourceId === ALL ? sourceName(r.source_id) : null,
                  r.chapter_count != null ? `${r.chapter_count} ch` : null,
                  r.status,
                  r.author,
                ]
                  .filter(Boolean)
                  .join(" · ") || " "}
              </div>
              <button
                onClick={() => add(r)}
                disabled={busy !== null || owned.has(keyOf(r))}
                className="mt-2 rounded-md bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
              >
                {busy === r.novel_url
                  ? "Adding…"
                  : owned.has(keyOf(r))
                    ? "In Library"
                  : sources.find((s) => s.id === r.source_id)?.kind === "book"
                    ? "Download Book"
                    : "Add to Library"}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
