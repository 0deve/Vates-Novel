// Full-screen player for listening: the cover, the sentence being read and big buttons.
import { useEffect, useMemo, useRef } from "react";
import { activeWordRange, splitSentences } from "../lib/highlight";
import { formatMinutes } from "../lib/format";
import { screenColor } from "../lib/nativeMedia";
import { coverOf } from "../lib/shelf";
import type { NovelRow } from "../types";
import { useSpineColor } from "./shelf/ShelfBook";
import { ChevronDownIcon, ListIcon, MoonIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon } from "./icons";

const SLEEP_LABELS = {
  off: "Off",
  "15": "15 min",
  "30": "30 min",
  "60": "60 min",
  chapter: "End of chapter",
};
export type SleepMode = keyof typeof SLEEP_LABELS;

const RATES = Array.from({ length: 26 }, (_, i) => -50 + i * 10);

/** Cover color, dark enough for light text. */
function deep(hex: string): string {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const k = Math.min(1, 84 / Math.max(...rgb, 1));
  return "#" + rgb.map((c) => Math.round(c * k).toString(16).padStart(2, "0")).join("");
}

interface Props {
  novel: NovelRow;
  title: string;
  /** Paragraphs of the chapter; "" for ones that aren't read out. */
  segments: string[];
  segment: number;
  boundaries: { text: string }[];
  activeWord: number;
  speaking: boolean;
  minutesDone: number;
  minutesLeft: number;
  rate: number;
  onRate: (rate: number) => void;
  sleep: SleepMode;
  onSleep: (mode: SleepMode) => void;
  onToggle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onChapters: () => void;
  onClose: () => void;
}

export default function ListenView(p: Props) {
  const cover = coverOf(p.novel);
  const bg = deep(useSpineColor(p.novel));
  useEffect(() => screenColor(bg), [bg]);

  const text = p.segments[p.segment] ?? "";
  const pieces = useMemo(() => splitSentences(text), [text]);
  const range = activeWordRange(text, p.boundaries, p.activeWord);
  // no word is active between words or while paused; stay on the last sentence
  const at = useRef({ text, i: 0 });
  if (at.current.text !== text) at.current = { text, i: 0 };
  if (range) at.current.i = Math.max(0, pieces.findIndex((x) => range[0] < x.start + x.text.length));
  const now = pieces[at.current.i] ?? { text, start: 0 };

  const before =
    pieces[at.current.i - 1]?.text ??
    splitSentences(p.segments.slice(0, p.segment).reverse().find(Boolean) ?? "").pop()?.text;
  const after =
    pieces[at.current.i + 1]?.text ??
    splitSentences(p.segments.slice(p.segment + 1).find(Boolean) ?? "")[0]?.text;

  const size = now.text.length > 260 ? 17 : now.text.length > 150 ? 20 : now.text.length > 90 ? 23 : 27;
  const total = p.minutesDone + p.minutesLeft;

  // swipe down closes, unless it was scrolling a long sentence
  const touch = useRef<{ x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);

  const side = "line-clamp-2 text-base opacity-70 md:text-lg";
  const iconBtn = "flex items-center justify-center rounded-full p-3 hover:bg-white/10";

  return (
    <div
      role="dialog"
      aria-label="Listening"
      className="listen-view fixed inset-0 z-40 flex flex-col px-6 pb-6 pt-2 text-[#f5efe2]"
      style={{ backgroundColor: bg, colorScheme: "dark" }}
      onTouchStart={(e) => {
        e.stopPropagation();
        const inText = scroller.current?.contains(e.target as Node) && scroller.current.scrollTop > 0;
        touch.current = inText ? null : { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }}
      onTouchEnd={(e) => {
        e.stopPropagation();
        if (!touch.current) return;
        const dx = e.changedTouches[0].clientX - touch.current.x;
        const dy = e.changedTouches[0].clientY - touch.current.y;
        if (dy > 80 && dy > Math.abs(dx) * 1.5) p.onClose();
      }}
    >
      <div className="-mx-3 flex items-center gap-2">
        <button onClick={p.onClose} className={iconBtn} aria-label="Back to the page">
          <ChevronDownIcon width={24} height={24} />
        </button>
        <span className="min-w-0 flex-1 truncate text-center text-sm">{p.title}</span>
        <button onClick={p.onChapters} className={iconBtn} aria-label="Chapters">
          <ListIcon width={24} height={24} />
        </button>
      </div>

      <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col landscape:flex-row landscape:items-center landscape:gap-12">
        {cover && (
          <img
            src={cover}
            alt=""
            className="mx-auto mt-2 aspect-[2/3] h-[28vh] shrink-0 rounded-md object-cover shadow-2xl shadow-black/50 landscape:mt-0 landscape:h-[60vh]"
          />
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col landscape:h-full landscape:max-h-[36rem]">
          <div ref={scroller} className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain py-4 font-serif leading-snug">
            <div className="my-auto space-y-4">
              {before && <p className={side}>{before}</p>}
              <p
                key={`${p.segment}-${now.start}`}
                className="listen-line"
                style={{ fontSize: `clamp(${size}px, ${size / 8}vw, ${size * 1.4}px)` }}
              >
                {range ? (
                  <>
                    {text.slice(now.start, range[0])}
                    <span className="rounded bg-[#f5efe2]" style={{ color: bg }}>
                      {text.slice(...range)}
                    </span>
                    {text.slice(range[1], now.start + now.text.length)}
                  </>
                ) : (
                  now.text
                )}
              </p>
              {after && <p className={side}>{after}</p>}
            </div>
          </div>

          <div className="h-1 overflow-hidden rounded-full bg-white/20">
            <div
              className="h-full bg-[#f5efe2] transition-[width]"
              style={{ width: `${total ? (p.minutesDone / total) * 100 : 0}%` }}
            />
          </div>
          <div className="mt-2 flex justify-between text-xs tabular-nums opacity-80">
            <span>{formatMinutes(p.minutesDone)}</span>
            <span>{formatMinutes(p.minutesLeft)} left in chapter</span>
          </div>

          <div className="mt-3 flex items-center justify-between">
            <select
              value={p.rate}
              onChange={(e) => p.onRate(Number(e.target.value))}
              aria-label="Speed"
              className="w-16 appearance-none rounded-md bg-transparent py-2 text-base tabular-nums hover:bg-white/10"
            >
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {(1 + r / 100).toFixed(1)}x
                </option>
              ))}
            </select>
            <button onClick={p.onPrev} className={iconBtn} aria-label="Previous paragraph">
              <PrevIcon width={32} height={32} />
            </button>
            <button
              autoFocus
              onClick={p.onToggle}
              className="flex h-19 w-19 items-center justify-center rounded-full bg-[#f5efe2]"
              style={{ color: bg }}
              aria-label={p.speaking ? "Pause" : "Play"}
            >
              {p.speaking ? <PauseIcon width={38} height={38} /> : <PlayIcon width={38} height={38} />}
            </button>
            <button onClick={p.onNext} className={iconBtn} aria-label="Next paragraph">
              <NextIcon width={32} height={32} />
            </button>
            {/* the native list sits invisibly over the icon */}
            <span className="relative flex h-11 w-16 items-center justify-end rounded-md text-right text-xs outline-orange-500 hover:bg-white/10 has-focus-visible:outline-2">
              {p.sleep === "off" ? <MoonIcon width={24} height={24} /> : SLEEP_LABELS[p.sleep]}
              <select
                value={p.sleep}
                onChange={(e) => p.onSleep(e.target.value as SleepMode)}
                aria-label="Sleep timer"
                className="absolute inset-0 h-full w-full opacity-0"
              >
                {Object.entries(SLEEP_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
