// Where a name in the text came up before: first and last time, and every chapter between.
import { useEffect, useState } from "react";
import { lookUpName, nameWords, type NameInfo, type NameSpot } from "../lib/names";
import { CloseIcon } from "./icons";

interface Props {
  novelId: number;
  name: string;
  /** The chapter it was held in, and its paragraphs before that one. */
  idx: number;
  title: string;
  before: string[];
  /** Chapters between `idx` and this one. */
  distance: (idx: number) => number;
  /** `segment` is null for the first paragraph with the name. */
  onJump: (idx: number, segment: number | null, name: string) => void;
  onClose: () => void;
}

export default function NameSheet(p: Props) {
  const [name, setName] = useState(p.name);
  const [info, setInfo] = useState<NameInfo | null>(null);
  const [error, setError] = useState("");
  const [all, setAll] = useState(false);
  const words = nameWords(p.name);

  useEffect(() => {
    let stale = false;
    setInfo(null);
    setError("");
    setAll(false);
    lookUpName(p.novelId, p.idx, p.title, p.before, name)
      .then((r) => !stale && setInfo(r))
      .catch((e) => !stale && setError(String(e)));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  const count = info?.chapters.length ?? 0;
  const ago = info?.last ? p.distance(info.last.idx) : 0;
  const same = info?.first?.idx === info?.last?.idx && info?.first?.segment === info?.last?.segment;

  const spot = (label: string, s: NameSpot) => (
    <button
      onClick={() => p.onJump(s.idx, s.segment, name)}
      title="Go to this place"
      className="-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-2 text-left hover:bg-zinc-800"
    >
      <span className="block truncate text-sm text-orange-400">
        {label}, {s.title}
      </span>
      <span className="mt-1 block font-serif leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">
        {s.excerpt}
      </span>
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" onClick={p.onClose}>
      <div className="absolute inset-0 bg-black/60" />
      <div
        role="dialog"
        aria-label={name}
        onClick={(e) => e.stopPropagation()}
        className="listen-view relative flex max-h-[75vh] w-full max-w-xl flex-col rounded-t-2xl border-t border-zinc-700 bg-zinc-900 px-5 pt-4 md:mb-6 md:rounded-2xl md:border"
      >
        <div className="flex items-start gap-3">
          <h3 className="min-w-0 flex-1 font-serif text-2xl font-bold [overflow-wrap:anywhere]">{name}</h3>
          <button
            autoFocus
            onClick={p.onClose}
            className="-mr-2 shrink-0 rounded p-2 text-zinc-400 hover:bg-zinc-800"
            aria-label="Close"
          >
            <CloseIcon width={20} height={20} />
          </button>
        </div>
        {words.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2 text-sm">
            {[p.name, ...words].map((w) => (
              <button
                key={w}
                onClick={() => setName(w)}
                aria-pressed={w === name}
                className={`rounded-full border px-3 py-1 ${
                  w === name ? "border-orange-500 text-orange-400" : "border-zinc-700 text-zinc-400 hover:border-zinc-500"
                }`}
              >
                {w}
              </button>
            ))}
          </div>
        )}
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-5 pt-2">
          {error ? (
            <p className="text-sm text-red-400">{error}</p>
          ) : !info ? (
            <p className="text-sm text-zinc-400">Looking through the chapters…</p>
          ) : (
            <>
              <p className="text-sm text-zinc-400">
                {count > 0
                  ? `In ${count} earlier chapter${count === 1 ? "" : "s"}, last seen ${ago} chapter${ago === 1 ? "" : "s"} ago.`
                  : info.first
                    ? "New in this chapter."
                    : "This is the first time it comes up."}
                {info.missing > 0 &&
                  ` ${info.missing} earlier chapter${info.missing === 1 ? " is" : "s are"} not downloaded, so not searched.`}
              </p>
              {info.first && spot(same ? "Seen once" : "First seen", info.first)}
              {info.last && !same && spot("Last seen", info.last)}
              {count > 2 &&
                (all ? (
                  <ul>
                    {info.chapters.map((c) => (
                      <li key={c.idx}>
                        <button
                          onClick={() => p.onJump(c.idx, null, name)}
                          className="-mx-2 w-[calc(100%+1rem)] truncate rounded-md px-2 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-800"
                        >
                          {c.title}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <button
                    onClick={() => setAll(true)}
                    className="w-full rounded-md bg-zinc-800 py-3 text-sm hover:bg-zinc-700"
                  >
                    All {count} chapters
                  </button>
                ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
