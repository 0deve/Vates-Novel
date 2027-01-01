// After a sleep timer: pick the last thing you remember and go on from there.
import { useEffect, useState } from "react";
import { getChapterRow } from "../lib/db";
import { formatMinutes } from "../lib/format";
import { segmentChapter } from "../lib/segment";
import { screenColor } from "../lib/nativeMedia";
import type { SleepLog, SleepMoment } from "../lib/sleepLog";
import { CloseIcon, MoonIcon } from "./icons";

const LABELS: Record<SleepMoment["kind"], string> = {
  play: "You pressed Play",
  touch: "Last tap or button press",
  playing: "Still playing",
  stop: "The sleep timer stopped it",
};

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

interface Props {
  log: SleepLog;
  onPick: (m: SleepMoment) => void;
  onClose: () => void;
}

export default function SleepSheet({ log, onPick, onClose }: Props) {
  const { moments } = log;
  const touch = moments.findIndex((m) => m.kind === "touch");
  const [picked, setPicked] = useState(touch);
  const [texts, setTexts] = useState<{ title: string; text: string }[]>([]);

  useEffect(() => screenColor("#0e0d1b"), []);
  useEffect(() => {
    let stale = false;
    void (async () => {
      const chapters = new Map<number, { title: string; segments: string[] }>();
      for (const { idx } of moments) {
        if (chapters.has(idx)) continue;
        const row = await getChapterRow(log.novelId, idx).catch(() => null);
        chapters.set(idx, { title: row?.title ?? "", segments: segmentChapter(row?.content ?? "") });
      }
      if (stale) return;
      setTexts(
        moments.map((m) => {
          const c = chapters.get(m.idx)!;
          return { title: c.title, text: c.segments[m.segment] ?? "" };
        }),
      );
    })();
    return () => {
      stale = true;
    };
  }, [log, moments]);

  return (
    <div
      role="dialog"
      aria-label="Where did you fall asleep?"
      className="listen-view fixed inset-0 z-50 flex flex-col bg-[#0e0d1b] text-[#efeafc]"
      style={{ colorScheme: "dark" }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-xl px-6 pt-6">
          <div className="flex items-start justify-between">
            <MoonIcon width={28} height={28} className="text-[#c9bef0]" />
            <button
              onClick={onClose}
              className="-mr-2 -mt-2 rounded-full p-3 hover:bg-white/10"
              aria-label="Stay where it stopped"
              title="Stay where it stopped"
            >
              <CloseIcon width={20} height={20} />
            </button>
          </div>
          <h2 className="mt-3 font-serif text-3xl font-bold">Where did you fall asleep?</h2>
          <p className="mt-2 text-sm text-[#aaa3c4]">
            You were last active at {clock(moments[touch].at)}. The voice went on for {formatMinutes((log.stoppedAt - moments[touch].at) / 60_000)} after that.
          </p>
          <div role="radiogroup" className="space-y-3 py-6">
            {moments.map((m, i) => (
              <button
                key={i}
                role="radio"
                aria-checked={i === picked}
                onClick={() => setPicked(i)}
                className={`flex w-full gap-4 rounded-xl border-2 px-4 py-3 text-left ${
                  i === picked ? "border-[#c9bef0] bg-[#2d2650]" : "border-transparent bg-[#191728] hover:bg-[#221f38]"
                }`}
              >
                <span className="w-17 shrink-0 text-sm tabular-nums text-[#aaa3c4]">{clock(m.at)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{LABELS[m.kind]}</span>
                  <span className="block truncate text-xs text-[#aaa3c4]">{texts[i]?.title}</span>
                  <span className="mt-1 line-clamp-2 font-serif text-sm text-[#cfc8e6] [overflow-wrap:anywhere]">
                    {texts[i]?.text}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="mx-auto w-full max-w-xl px-6 pb-6 pt-2">
        <button
          onClick={() => onPick(moments[picked])}
          className="w-full rounded-xl bg-[#c9bef0] py-3.5 font-medium text-[#17132b] hover:bg-[#d8d0f5]"
        >
          Go on from {clock(moments[picked].at)}
        </button>
      </div>
    </div>
  );
}
