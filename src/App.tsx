import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import logo from "./assets/logo.png";
import LibraryPage from "./pages/LibraryPage";
import BrowsePage from "./pages/BrowsePage";
import SpikePage from "./pages/SpikePage";
import NovelPage from "./pages/NovelPage";
import ReaderPage from "./pages/ReaderPage";
import SettingsPage from "./pages/SettingsPage";
import StatisticsPage from "./pages/StatisticsPage";
import DownloadToast from "./components/DownloadToast";
import LogViewer from "./components/LogViewer";
import { logError } from "./lib/log";
import { getDownloadJob } from "./lib/downloads";
import { BooksIcon, ChartIcon, SearchIcon, TuneIcon } from "./components/icons";
import { fetchNovel, fetchRecents, type RecentNovel, backfillWordCounts } from "./lib/db";
import { BACKGROUNDS, loadUpdateCheckHours } from "./lib/settings";
import { onMediaAction, screenColor } from "./lib/nativeMedia";
import { useAppTheme } from "./lib/theme";
import { startAutoSync } from "./lib/sync";
import { maybeCheckForUpdates } from "./lib/updates";
import { syncWidget } from "./lib/widget";

type Route =
  | { page: "library" }
  | { page: "browse" }
  | { page: "spike" }
  | { page: "settings" }
  | { page: "statistics" }
  | { page: "novel"; novelId: number }
  | {
      page: "reader";
      novelId: number;
      chapterIdx: number | null;
      segment: number | null;
      play?: boolean;
    };

/** History states are either a route or a marker that a reader overlay (e.g.
 * the chapter panel) is open; its owner's popstate listener closes it. */
type HistoryState = Route | { overlay: string };

const TABS = [
  { id: "library", label: "Library", Icon: BooksIcon },
  { id: "browse", label: "Browse", Icon: SearchIcon },
  { id: "statistics", label: "Statistics", Icon: ChartIcon },
  { id: "settings", label: "Settings", Icon: TuneIcon },
] as const;

/** Stable identity of a screen; animation re-runs only when this changes. */
const pageKeyOf = (r: Route) =>
  "novelId" in r ? `${r.page}-${r.novelId}` : r.page;

export default function App() {
  const [route, setRoute] = useState<Route>({ page: "library" });
  const [recents, setRecents] = useState<RecentNovel[]>([]);
  // Direction of the last navigation, for the page slide animation.
  const [navAnim, setNavAnim] = useState<"fwd" | "back">("fwd");

  const routeRef = useRef(route);
  routeRef.current = route;
  // Routing goes through the browser history so back works everywhere:
  // Android's hardware/gesture back triggers webview goBack() -> popstate,
  // and in-app Back buttons call history.back() so both paths behave
  // identically.
  const navigate = useCallback((r: Route) => {
    if (pageKeyOf(r) !== pageKeyOf(routeRef.current)) setNavAnim("fwd");
    window.history.pushState(r, "");
    setRoute(r);
  }, []);

  useEffect(() => {
    window.history.replaceState({ page: "library" } satisfies Route, "");
    const onPop = (e: PopStateEvent) => {
      const s = e.state as HistoryState | null;
      if (!s || "overlay" in s) return;
      if (pageKeyOf(s) !== pageKeyOf(routeRef.current)) setNavAnim("back");
      setRoute(s);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    fetchRecents().then(setRecents).catch(() => {});
  }, [route]);

  // the reader keeps the widget up to date itself
  useEffect(() => {
    if (route.page === "reader") return;
    const sync = () => void syncWidget().catch(() => {});
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [route]);

  // Opened from a button on the home screen widget.
  useEffect(() => {
    const open = async () => {
      const [kind, id] = (window.NativeMedia?.takeLaunch?.() ?? "").split(":");
      const novelId = Number(id);
      if (!novelId) return;
      const now = routeRef.current;
      if (now.page === "reader" && now.novelId === novelId) {
        if (kind === "play")
          window.dispatchEvent(new CustomEvent("native-media", { detail: { action: "play" } }));
        return;
      }
      const n = await fetchNovel(novelId).catch(() => null); // removed since
      if (!n) return;
      const r = {
        page: "reader" as const,
        novelId,
        chapterIdx: n.last_read_chapter,
        segment: n.last_read_segment,
      };
      navigate(r);
      // left out of the history, or going back here would start the voice again
      if (kind === "play") setRoute({ ...r, play: true });
    };
    void open();
    return onMediaAction((a) => a === "launch" && void open());
  }, [navigate]);

  // Background new-chapter check on launch, throttled by the Settings
  // interval; results show as "+N new" badges in the Library.
  useEffect(() => {
    void maybeCheckForUpdates(loadUpdateCheckHours());
    // Chapters saved before word counts existed get counted once, in the
    // background, after startup settles and never during a download.
    const t = setTimeout(() => {
      backfillWordCounts(() => {
        const j = getDownloadJob();
        return !!j && (j.state === "running" || j.state === "retrying");
      }).catch((e) => logError("words", e));
    }, 15000);
    return () => clearTimeout(t);
  }, []);

  // Progress sync on launch/focus (no-op unless enabled in Settings); a
  // merge that moved positions re-fetches recents so the sidebar reflects
  // reading done on the other device.
  useEffect(() => {
    startAutoSync(() => {
      fetchRecents().then(setRecents).catch(() => {});
    });
  }, []);

  // the reader picks its own
  const theme = useAppTheme();
  const reading = route.page === "reader";
  useEffect(() => {
    if (!reading) screenColor(BACKGROUNDS[theme].page);
  }, [theme, reading]);

  const pageKey = pageKeyOf(route);
  // pages share one scroller; a new one starts at the top
  const mainRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    mainRef.current?.scrollTo(0, 0);
  }, [pageKey]);
  const animClass = navAnim === "fwd" ? "page-fwd" : "page-back";

  const openRecent = (r: RecentNovel) =>
    navigate({
      page: "reader",
      novelId: r.id,
      chapterIdx: r.last_read_chapter,
      segment: r.last_read_segment,
    });

  const goTab = (id: (typeof TABS)[number]["id"]) => {
    if (route.page !== id) navigate({ page: id });
    else mainRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  // The reader owns the whole window (no sidebar) for distraction-free reading.
  if (route.page === "reader") {
    return (
      <>
        <div key={pageKey} className={animClass}>
          <ReaderPage
            novelId={route.novelId}
            startChapterIdx={route.chapterIdx}
            startSegment={route.segment}
            play={route.play}
            onBack={() => window.history.back()}
          />
        </div>
        <DownloadToast raised />
        <LogViewer />
      </>
    );
  }

  // Sidebar on wide viewports, tabs at the bottom on narrow ones (phones, but
  // also a squeezed desktop window). Width-driven, not platform-driven.
  return (
    <div className="flex h-screen flex-col md:flex-row">
      <header className="flex shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-4 py-2 md:hidden">
        <img src={logo} alt="" className="h-7 w-7" />
        <h1 className="text-lg font-bold tracking-tight">Vates Novel</h1>
      </header>

      <nav className="hidden w-[15.6rem] shrink-0 flex-col gap-1 border-r border-zinc-800 bg-zinc-900 p-4 md:flex">
        <div className="mb-4 flex items-center gap-2 px-2">
          <img src={logo} alt="" className="h-8 w-8" />
          <h1 className="text-[1.3rem] font-bold tracking-tight">Vates Novel</h1>
        </div>
        {[...TABS, { id: "spike", label: "Voice Test" } as const].map((t) => (
          <button
            key={t.id}
            onClick={() => (t.id === "spike" ? navigate({ page: "spike" }) : goTab(t.id))}
            aria-current={route.page === t.id ? "page" : undefined}
            className={`rounded-md px-4 py-2.5 text-left text-[1.15rem] transition-colors ${
              route.page === t.id
                ? "bg-orange-600 text-white"
                : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
          >
            {t.label}
          </button>
        ))}

        {recents.length > 0 && (
          <div className="mt-auto border-t border-zinc-800 pt-4">
            <div className="mb-1 px-2 text-[0.98rem] font-semibold text-zinc-500">
              Continue reading
            </div>
            {recents.map((r) => (
              <button
                key={r.id}
                onClick={() => openRecent(r)}
                title={r.title}
                className="w-full truncate rounded-md px-2 py-2 text-left text-[0.98rem] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                {r.title}
              </button>
            ))}
          </div>
        )}
      </nav>

      <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <div key={pageKey} className={animClass}>
          {route.page === "library" && (
            <LibraryPage
              onOpen={(novelId) => navigate({ page: "novel", novelId })}
              recents={recents}
              onRead={openRecent}
            />
          )}
          {route.page === "browse" && <BrowsePage />}
          {route.page === "statistics" && <StatisticsPage />}
          {route.page === "settings" && <SettingsPage />}
          {route.page === "spike" && <SpikePage />}
          {route.page === "novel" && (
            <NovelPage
              novelId={route.novelId}
              onBack={() => window.history.back()}
              onRead={(chapterIdx, segment) =>
                navigate({
                  page: "reader",
                  novelId: route.novelId,
                  chapterIdx,
                  segment,
                })
              }
            />
          )}
        </div>
      </main>

      <nav className="flex shrink-0 border-t border-zinc-800 bg-zinc-900 md:hidden">
        {TABS.map(({ id, label, Icon }) => {
          const on = route.page === id || (id === "library" && route.page === "novel");
          return (
            <button
              key={id}
              onClick={() => goTab(id)}
              aria-current={on ? "page" : undefined}
              className={`flex flex-1 flex-col items-center gap-1 py-2 text-xs ${
                on ? "text-orange-400" : "text-zinc-400"
              }`}
            >
              <Icon width={22} height={22} />
              {label}
            </button>
          );
        })}
      </nav>
      <DownloadToast />
      <LogViewer />
    </div>
  );
}
