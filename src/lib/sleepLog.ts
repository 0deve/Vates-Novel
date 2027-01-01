// What the voice read before a sleep timer stopped it, to find the last thing you heard.

export interface TrailPoint {
  at: number; // ms timestamp
  idx: number; // source chapter idx
  segment: number;
}

export interface SleepMoment extends TrailPoint {
  kind: "play" | "touch" | "playing" | "stop";
}

export interface SleepLog {
  novelId: number;
  stoppedAt: number;
  moments: SleepMoment[];
}

const MIN = 60_000;
/** Touching the app this soon after the timer means you were still awake. */
export const AWAKE_MS = 5 * MIN;
const FORGET_MS = 3 * 24 * 60 * MIN;
const KEY = "sleep-log";

/** Moments to choose from, or null when you were active until shortly before the stop. */
export function sleepMoments(
  trail: TrailPoint[],
  lastTouch: number,
  stoppedAt: number,
): SleepMoment[] | null {
  const span = stoppedAt - lastTouch;
  if (trail.length === 0 || span < AWAKE_MS) return null;
  const at = (time: number, kind: SleepMoment["kind"]): SleepMoment => {
    let spot = trail[0];
    for (const p of trail) if (p.at <= time) spot = p;
    return { ...spot, at: time, kind };
  };
  const steps = Math.min(5, Math.max(1, Math.round(span / (10 * MIN)) - 1));
  const list = [
    ...(lastTouch - trail[0].at > 3 * MIN ? [at(trail[0].at, "play")] : []),
    at(lastTouch, "touch"),
    ...Array.from({ length: steps }, (_, i) =>
      at(lastTouch + (span * (i + 1)) / (steps + 1), "playing"),
    ),
    at(stoppedAt, "stop"),
  ];
  // a long paragraph can cover two of them
  return list.filter(
    (m, i) =>
      m.kind !== "playing" ||
      ![list[i - 1], list[list.length - 1]].some((o) => o.idx === m.idx && o.segment === m.segment),
  );
}

export const saveSleepLog = (log: SleepLog) => localStorage.setItem(KEY, JSON.stringify(log));
export const clearSleepLog = () => localStorage.removeItem(KEY);

export function loadSleepLog(novelId: number): SleepLog | null {
  try {
    const log = JSON.parse(localStorage.getItem(KEY) || "null") as SleepLog | null;
    return log?.novelId === novelId && Date.now() - log.stoppedAt < FORGET_MS ? log : null;
  } catch {
    return null;
  }
}
