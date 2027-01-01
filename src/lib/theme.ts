// Colors of the whole app; the reader can follow them or use its own background.
import { useSyncExternalStore } from "react";
import { BACKGROUNDS, backgroundVars } from "./settings";

export interface AppTheme {
  /** key into BACKGROUNDS, used unless `auto` is on */
  theme: string;
  auto: boolean;
  day: string;
  night: string;
  /** "HH:MM" */
  dayFrom: string;
  nightFrom: string;
}

const KEY = "app-theme";
const DEFAULTS: AppTheme = {
  theme: "default",
  auto: false,
  day: "paper",
  night: "black",
  dayFrom: "07:00",
  nightFrom: "20:00",
};

export function loadAppTheme(): AppTheme {
  try {
    const t: AppTheme = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
    for (const k of ["theme", "day", "night"] as const) if (!BACKGROUNDS[t[k]]) t[k] = DEFAULTS[k];
    for (const k of ["dayFrom", "nightFrom"] as const)
      if (!/^\d\d:\d\d$/.test(t[k])) t[k] = DEFAULTS[k];
    return t;
  } catch {
    return DEFAULTS;
  }
}

export function themeAt(t: AppTheme, now: Date): string {
  if (!t.auto) return t.theme;
  const time = now.toTimeString().slice(0, 5);
  const isDay =
    t.dayFrom <= t.nightFrom
      ? time >= t.dayFrom && time < t.nightFrom
      : time >= t.dayFrom || time < t.nightFrom;
  return isDay ? t.day : t.night;
}

let current = "default";
const listeners = new Set<() => void>();

function apply() {
  current = themeAt(loadAppTheme(), new Date());
  const { colorScheme, backgroundColor, color, ...vars } = backgroundVars(current);
  const style = document.documentElement.style;
  Object.assign(style, { colorScheme, backgroundColor });
  for (const [name, value] of Object.entries(vars)) style.setProperty(name, String(value));
  listeners.forEach((f) => f());
}

export function saveAppTheme(t: AppTheme): void {
  localStorage.setItem(KEY, JSON.stringify(t));
  apply();
}

/** Call once before the first render. */
export function startTheme(): void {
  const check = () => {
    if (themeAt(loadAppTheme(), new Date()) !== current) apply();
  };
  apply();
  setInterval(check, 30_000);
  // timers sleep while the app is in the background
  document.addEventListener("visibilitychange", check);
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

/** The app's current background key. */
export const useAppTheme = () => useSyncExternalStore(subscribe, () => current);
