// Collections as small fans of their own covers; tapping one filters the library.
import type { LibraryNovel } from "../types";

export interface CollectionStack {
  id: number | "all";
  name: string;
  novels: LibraryNovel[];
}

const FAN = ["", "-translate-x-3 -rotate-6 scale-95", "translate-x-3 rotate-6 scale-95"];
const FAN_OPEN = ["", "-translate-x-5 -rotate-12 scale-95", "translate-x-5 rotate-12 scale-95"];

export default function CollectionStacks({
  stacks,
  active,
  onPick,
}: {
  stacks: CollectionStack[];
  active: number | "all";
  onPick: (id: number | "all") => void;
}) {
  return (
    <div className="-mx-4 flex gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] px-4 pb-1 md:mx-0 md:flex-wrap md:px-0">
      {stacks.map((s) => {
        const on = s.id === active;
        // books with a cover first, so the fan isn't blank when it needn't be
        const top = [...s.novels]
          .sort((a, b) => Number(!!(b.shelf_cover || b.cover_url)) - Number(!!(a.shelf_cover || a.cover_url)))
          .slice(0, 3);
        return (
          <button
            key={s.id}
            onClick={() => onPick(on ? "all" : s.id)}
            aria-pressed={on}
            className={`group w-28 shrink-0 rounded-lg px-2 pb-2 pt-3 text-center ${
              on ? "bg-zinc-900" : "hover:bg-zinc-900/60"
            }`}
          >
            <span className="relative mx-auto block h-[4.5rem] w-12">
              {top.length === 0 && (
                <span className="absolute inset-0 rounded border border-dashed border-zinc-700" />
              )}
              {top.map((n, i) => {
                const cover = n.shelf_cover || n.cover_url;
                const cls = `absolute inset-0 h-full w-full rounded bg-zinc-800 object-cover shadow-md shadow-black/50 ring-1 ring-black/40 transition-transform duration-200 ease-out ${
                  (on ? FAN_OPEN : FAN)[i]
                }`;
                return cover ? (
                  <img key={n.id} src={cover} alt="" loading="lazy" className={cls} style={{ zIndex: 3 - i }} />
                ) : (
                  <span
                    key={n.id}
                    className={`${cls} flex items-center justify-center text-lg font-bold text-zinc-500`}
                    style={{ zIndex: 3 - i }}
                  >
                    {n.title.charAt(0)}
                  </span>
                );
              })}
            </span>
            <span
              className={`mt-3 block truncate text-xs font-medium ${on ? "text-orange-400" : "text-zinc-300"}`}
              title={s.name}
            >
              {s.name}
            </span>
            <span className="block text-xs tabular-nums text-zinc-500">
              {s.novels.length} {s.novels.length === 1 ? "book" : "books"}
            </span>
          </button>
        );
      })}
    </div>
  );
}
