// Reader appearance settings, persisted in localStorage.

export type ChapterInfoKey = "percent" | "words" | "read" | "listen";

export const CHAPTER_INFO_LABELS: Record<ChapterInfoKey, string> = {
  percent: "% read",
  words: "Word count",
  read: "Reading time",
  listen: "Listening time",
};

export interface ReaderSettings {
  fontSize: number; // px
  lineHeight: number; // multiplier
  font: string; // key into FONT_FAMILIES
  width: "narrow" | "medium" | "full";
  color: string; // key into TEXT_COLORS
  background: string; // key into BACKGROUNDS, or "app" to follow the app's theme
  /** Play opens the full-screen listening view. */
  listenScreen: boolean;
  /** After a sleep timer, ask where you fell asleep. */
  askAsleep: boolean;
  /** Chapters to silently download ahead of your reading position. 0 = off. */
  prefetch: number;
  bookmarksEnabled: boolean;
  findEnabled: boolean;
  progressEnabled: boolean;
  /** Where the chapter % sits: 0 = left/top edge, 1 = right/bottom edge. */
  progressX: number;
  progressY: number;
  /** Chapter info label items, in display order. */
  chapterInfo: { key: ChapterInfoKey; on: boolean }[];
  /** One item per line instead of one line joined with dots. */
  chapterInfoStacked: boolean;
  /** Times for the whole chapter, or only what's left after the current spot. */
  chapterTimeMode: "total" | "left";
  /** Show hidden paragraphs dimmed (to unhide them) instead of removing them. */
  showHidden: boolean;
  /** Reader bars and chapter info hidden for a clean page. */
  hudHidden: boolean;
  /** Silent reading speed for time estimates. */
  readingWpm: number;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  fontSize: 18,
  lineHeight: 1.7,
  font: "serif",
  width: "full",
  color: "default",
  background: "app",
  listenScreen: false,
  askAsleep: true,
  prefetch: 0,
  bookmarksEnabled: true,
  findEnabled: true,
  progressEnabled: true,
  progressX: 1,
  progressY: 1,
  chapterInfo: [
    { key: "percent", on: true },
    { key: "words", on: false },
    { key: "read", on: false },
    { key: "listen", on: false },
  ],
  chapterInfoStacked: true,
  chapterTimeMode: "total",
  showHidden: false,
  hudHidden: false,
  readingWpm: 238,
};

export const PROGRESS_POSITIONS = [
  { label: "Top left", x: 0, y: 0 },
  { label: "Top center", x: 0.5, y: 0 },
  { label: "Top right", x: 1, y: 0 },
  { label: "Bottom left", x: 0, y: 1 },
  { label: "Bottom center", x: 0.5, y: 1 },
  { label: "Bottom right", x: 1, y: 1 },
];

const KEY = "reader-settings";

export function loadReaderSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_READER_SETTINGS;
    const parsed = { ...DEFAULT_READER_SETTINGS, ...JSON.parse(raw) };
    if (!FONT_FAMILIES[parsed.font]) parsed.font = DEFAULT_READER_SETTINGS.font;
    if (!TEXT_COLORS[parsed.color]) parsed.color = DEFAULT_READER_SETTINGS.color;
    if (parsed.background !== "app" && !BACKGROUNDS[parsed.background])
      parsed.background = DEFAULT_READER_SETTINGS.background;
    // Keep every item exactly once, in the saved order.
    const saved = Array.isArray(parsed.chapterInfo) ? parsed.chapterInfo : [];
    const keys = DEFAULT_READER_SETTINGS.chapterInfo.map((i) => i.key);
    parsed.chapterInfo = [
      ...saved.filter((i: any, n: number) => keys.includes(i?.key) && saved.findIndex((j: any) => j?.key === i.key) === n),
      ...DEFAULT_READER_SETTINGS.chapterInfo.filter((d) => !saved.some((i: any) => i?.key === d.key)),
    ];
    return parsed;
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}

export function saveReaderSettings(s: ReaderSettings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export const FONT_FAMILIES: Record<string, { label: string; css: string }> = {
  serif: { label: "Georgia", css: "Georgia, 'Times New Roman', serif" },
  palatino: {
    label: "Palatino",
    css: "'Palatino Linotype', 'Book Antiqua', Palatino, serif",
  },
  garamond: { label: "Garamond", css: "Garamond, 'EB Garamond', serif" },
  times: { label: "Times New Roman", css: "'Times New Roman', Times, serif" },
  cambria: { label: "Cambria", css: "Cambria, 'Liberation Serif', serif" },
  sans: { label: "Segoe UI", css: "'Segoe UI', system-ui, sans-serif" },
  verdana: { label: "Verdana", css: "Verdana, Geneva, sans-serif" },
  tahoma: { label: "Tahoma", css: "Tahoma, Geneva, sans-serif" },
  mono: { label: "Monospace", css: "Consolas, 'Courier New', monospace" },
};

/** `css` is for dark backgrounds, `onLight` the same tint for light ones. */
const TEXT_COLORS: Record<string, { label: string; css: string; onLight: string }> = {
  default: { label: "Default", css: "#e4e4e7", onLight: "#27272a" },
  white: { label: "Strongest", css: "#ffffff", onLight: "#000000" },
  sepia: { label: "Sepia", css: "#d8c8a8", onLight: "#4a3826" },
  amber: { label: "Warm amber", css: "#ddb88a", onLight: "#6b3f10" },
  gray: { label: "Soft gray", css: "#a1a1aa", onLight: "#57534e" },
  sage: { label: "Sage green", css: "#b6c7ad", onLight: "#35502f" },
  blue: { label: "Cool blue", css: "#a8bfd4", onLight: "#24466a" },
  rose: { label: "Dusty rose", css: "#d4b0b8", onLight: "#7a2f42" },
};

const DARK_GRAYS = ["#27272a", "#3f3f46", "#52525b", "#8b8b95", "#a1a1aa", "#d4d4d8", "#e4e4e7"];

/** `page` is behind the text, `bar` the bars and panels around it. Light ones
 * also turn the other grays (zinc 800 to 200) around. */
export const BACKGROUNDS: Record<
  string,
  { label: string; page: string; bar: string; grays?: string[] }
> = {
  default: { label: "Dark", page: "#09090b", bar: "#18181b" },
  black: { label: "OLED black", page: "#000000", bar: "#0c0c0e" },
  charcoal: { label: "Charcoal", page: "#1a1a1d", bar: "#232327" },
  brown: { label: "Brown", page: "#17110c", bar: "#241b14" },
  navy: { label: "Navy", page: "#0a1020", bar: "#141c32" },
  green: { label: "Green", page: "#0b130e", bar: "#152119" },
  paper: {
    label: "Paper",
    page: "#f6efe0",
    bar: "#ece2cd",
    grays: ["#dccfb4", "#b9a988", "#8f8067", "#66583f", "#574a37", "#453a2b", "#33291c"],
  },
  white: {
    label: "White",
    page: "#ffffff",
    bar: "#f4f4f5",
    grays: ["#e4e4e7", "#a1a1aa", "#85858f", "#5f5f69", "#52525b", "#3f3f46", "#27272a"],
  },
};

export const textColor = (color: string, background: string) =>
  TEXT_COLORS[color][BACKGROUNDS[background].grays ? "onLight" : "css"];

export const swatches = {
  text: (background: string) =>
    Object.entries(TEXT_COLORS).map(([key, c]) => ({
      key,
      label: c.label,
      color: textColor(key, background),
      background: BACKGROUNDS[background].page,
    })),
  background: (color = "default") =>
    Object.entries(BACKGROUNDS).map(([key, b]) => ({
      key,
      label: b.label,
      color: textColor(color, key),
      background: b.page,
    })),
  /** For the reader, with the app's current theme as the first choice. */
  readerBackground: (color: string, appTheme: string) => [
    {
      key: "app",
      label: "Same as app",
      color: textColor(color, appTheme),
      background: BACKGROUNDS[appTheme].page,
    },
    ...swatches.background(color),
  ],
};

/** Re-tints everything inside an element by overriding the theme's colors. Sets
 * all of them, so a dark reader also works inside a light app. */
export function backgroundVars(key: string): React.CSSProperties {
  const { page, bar, grays } = BACKGROUNDS[key];
  const shades = grays ?? DARK_GRAYS;
  const accents = grays
    ? { 500: "#c2410c", 400: "#9a3412", 300: "#7c2d12", red: "#b91c1c", amber: "#92400e" }
    : { 500: "#ff6900", 400: "#ff8904", 300: "#ffb86a", red: "#ff6467", amber: "#ffd230" };
  const vars: Record<string, string> = {
    "--color-zinc-950": page,
    "--color-zinc-900": bar,
    "--color-zinc-100": grays ? shades[6] : "#f4f4f5",
    "--color-orange-500": accents[500],
    "--color-orange-400": accents[400],
    "--color-orange-300": accents[300],
    "--color-red-400": accents.red,
    "--color-amber-300": accents.amber,
    "--press": grays ? "0.9" : "1.35",
    backgroundColor: page,
    color: grays ? shades[6] : "#f4f4f5",
    colorScheme: grays ? "light" : "dark",
  };
  shades.forEach((g, i) => (vars[`--color-zinc-${800 - i * 100}`] = g));
  return vars;
}

export const TEXT_WIDTHS: Record<ReaderSettings["width"], string> = {
  narrow: "38rem",
  medium: "52rem",
  full: "100%",
};

// How often (hours) the app auto-checks sources for new chapters on launch.
// 0 = off. Persisted separately from ReaderSettings since it's not about
// the reader.
const UPDATE_CHECK_KEY = "update-check-hours";

export function loadUpdateCheckHours(): number {
  const raw = localStorage.getItem(UPDATE_CHECK_KEY);
  if (raw === null) return 6;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : 6;
}

export function saveUpdateCheckHours(hours: number): void {
  localStorage.setItem(UPDATE_CHECK_KEY, String(hours));
}

/** How imported epub/pdf/txt files are cleaned up (see import_clean.rs). */
export interface ImportSettings {
  /** Remove repeated contents lists, running headers, page numbers, title echoes. */
  clean: boolean;
  /** Skip cover, copyright, praise, dedication and ad pages. */
  skipExtras: boolean;
}

const IMPORT_KEY = "import-settings";

export function loadImportSettings(): ImportSettings {
  try {
    return { clean: true, skipExtras: true, ...JSON.parse(localStorage.getItem(IMPORT_KEY) || "{}") };
  } catch {
    return { clean: true, skipExtras: true };
  }
}

export function saveImportSettings(s: ImportSettings): void {
  localStorage.setItem(IMPORT_KEY, JSON.stringify(s));
}
