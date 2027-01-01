// Small "% through this chapter" label over the reader. Owns its scroll
// listener so scrolling doesn't re-render the whole reader.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { loadReaderSettings, saveReaderSettings } from "../lib/settings";

// press this long before the label can be dragged
const HOLD_MS = 350;
const MOVE_SLOP = 8;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function chapterPercent(container: HTMLElement): { percent: number; ordinal: number } | null {
  const view = container.getBoundingClientRect();
  const middle = view.top + view.height / 2;
  let current: DOMRect | null = null;
  let ordinal = -1;
  for (const section of container.querySelectorAll<HTMLElement>("[data-chapter-start]")) {
    const rect = section.getBoundingClientRect();
    if (rect.top > middle) break;
    current = rect;
    ordinal = Number(section.dataset.chapterStart);
  }
  if (!current) return null;
  const travel = current.height - view.height;
  if (travel <= 0) return { percent: 100, ordinal };
  return { percent: Math.round(clamp01((view.top - current.top) / travel) * 100), ordinal };
}

interface Props {
  containerRef: RefObject<HTMLDivElement>;
  /** Changes whenever chapters are added or removed. */
  contentKey: unknown;
  /** Label lines for a chapter at a given %, in display order. */
  lines: (ordinal: number, percent: number) => string[];
  /** One item per line, else joined on one line. */
  stacked: boolean;
}

export default function ChapterProgress({ containerRef, contentKey, lines, stacked }: Props) {
  const [at, setAt] = useState<{ percent: number; ordinal: number } | null>(null);
  const percent = at?.percent ?? null;
  const [pos, setPos] = useState(() => {
    const s = loadReaderSettings();
    return { x: s.progressX, y: s.progressY };
  });
  const [dragging, setDragging] = useState(false);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
  const grabRef = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const holdRef = useRef(0);
  const draggingRef = useRef(false);
  const draggedRef = useRef(false);
  const posRef = useRef(pos);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setAt(chapterPercent(container));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [containerRef, contentKey]);

  useEffect(() => () => window.clearTimeout(holdRef.current), []);

  // react's touchmove is passive, and only a blocked one keeps a drag from scrolling
  const setLabel = useCallback((el: HTMLDivElement | null) => {
    labelRef.current = el;
    el?.addEventListener(
      "touchmove",
      (e) => {
        if (draggingRef.current) e.preventDefault();
      },
      { passive: false },
    );
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0) return;
    const el = e.currentTarget;
    const { pointerId, clientX, clientY } = e;
    const rect = el.getBoundingClientRect();
    grabRef.current = {
      x: clientX,
      y: clientY,
      dx: clientX - rect.left,
      dy: clientY - rect.top,
    };
    draggedRef.current = false;
    window.clearTimeout(holdRef.current);
    holdRef.current = window.setTimeout(() => {
      draggingRef.current = true;
      draggedRef.current = true;
      setDragging(true);
      el.setPointerCapture(pointerId);
    }, HOLD_MS);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const grab = grabRef.current;
    if (!grab) return;
    if (!draggingRef.current) {
      // moved before the hold: it's a scroll, not a drag
      if (Math.hypot(e.clientX - grab.x, e.clientY - grab.y) > MOVE_SLOP) onPointerEnd();
      return;
    }
    const area = areaRef.current?.getBoundingClientRect();
    const label = labelRef.current;
    if (!area || !label) return;
    // offset size ignores the drag scale-up
    const next = {
      x: clamp01((e.clientX - area.left - grab.dx) / (area.width - label.offsetWidth)),
      y: clamp01((e.clientY - area.top - grab.dy) / (area.height - label.offsetHeight)),
    };
    posRef.current = next;
    setPos(next);
  };

  const onPointerEnd = () => {
    window.clearTimeout(holdRef.current);
    grabRef.current = null;
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    saveReaderSettings({
      ...loadReaderSettings(),
      progressX: posRef.current.x,
      progressY: posRef.current.y,
    });
  };

  if (percent === null || !at) return null;
  const items = lines(at.ordinal, at.percent);
  if (items.length === 0) return null;

  // inside the scroller, so a swipe that starts on the label still scrolls
  return (
    <div className="pointer-events-none sticky top-0 z-10 h-0">
      <div
        ref={areaRef}
        className={`absolute inset-x-2 top-2 h-[calc(100cqh-1rem)] rounded-lg ${
          dragging ? "outline-1 outline-dashed outline-orange-500/40" : ""
        }`}
      >
        <div
          ref={setLabel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onContextMenu={(e) => e.preventDefault()}
          // a drag near the screen edge must not open the chapter panel
          onTouchEnd={(e) => {
            if (draggedRef.current) e.stopPropagation();
          }}
          title="Hold, then drag to move"
          // w-max: without it the label is squeezed and wraps near the right edge
          className={`pointer-events-auto absolute w-max max-w-full cursor-grab select-none rounded px-1.5 py-0.5 text-xs tabular-nums transition-[scale,background-color,color,box-shadow] ${
            dragging
              ? "scale-110 cursor-grabbing bg-zinc-900 text-orange-400 shadow-xl ring-2 ring-orange-500"
              : "bg-zinc-950/90 text-zinc-500"
          }`}
          style={{
            left: `${pos.x * 100}%`,
            top: `${pos.y * 100}%`,
            transform: `translate(${-pos.x * 100}%, ${-pos.y * 100}%)`,
          }}
        >
          {stacked
            ? items.map((t, i) => (
                <div key={i} className={i === 0 || dragging ? "" : "text-zinc-500"}>
                  {t}
                </div>
              ))
            : items.join(" · ")}
        </div>
      </div>
    </div>
  );
}
