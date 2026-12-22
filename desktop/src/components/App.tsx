import { Menu, Search, Settings } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { isDesktopApp } from "../platform";
import { LAYOUT_LIMITS, useStore } from "../state/store";
import { Composer } from "./Composer";
import { JumpPalette } from "./JumpPalette";
import { Resizer } from "./Resizer";
import { ReviewPanel } from "./ReviewPanel";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { Tabs } from "./Tabs";
import { TaskView } from "./TaskView";
import { Button, IconButton } from "./ui";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function ConnectionNotice({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const connection = useStore((s) => s.connection);
  const url = useStore((s) => s.backend?.url ?? "");
  const refresh = useStore((s) => s.refresh);
  if (connection === "ok" || connection === "failed") return null;

  return (
    <div
      role={connection === "connecting" ? "status" : "alert"}
      className={`flex shrink-0 flex-wrap items-center gap-3 px-4 py-2 ${
        connection === "connecting" ? "bg-surface text-ink-soft" : "bg-fail-wash text-fail"
      }`}
    >
      <span className="min-w-0 flex-1">
        {connection === "connecting" && isDesktopApp ? t("startup.starting") : t(`conn.${connection}`, { url })}
      </span>
      {connection !== "connecting" && (
        <>
          <Button onClick={() => void refresh()}>{t("conn.retry")}</Button>
          <Button onClick={onSettings}>{t("conn.openSettings")}</Button>
        </>
      )}
    </div>
  );
}

/** Desktop app only: the first start downloads Python and the libraries. */
function StartupPreparing() {
  const { t } = useTranslation();
  const detail = useStore((s) => s.startup?.detail ?? "");
  return (
    <div role="status" className="mx-auto flex w-full max-w-[40rem] flex-col gap-4 p-5 sm:p-8">
      <h1 className="text-2xl font-bold leading-tight">{t("startup.preparing")}</h1>
      <p className="text-ink-soft">{t("startup.preparingHint")}</p>
      <div className="h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
        <div className="progress-slide h-full w-1/3 rounded-full bg-accent" />
      </div>
      <p className="min-h-[1.5rem] truncate font-mono text-sm text-ink-soft">{detail}</p>
    </div>
  );
}

/** No model can answer yet: say what to do before the first task fails. */
function SetupNotice({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const setup = useStore((s) => s.setup);
  const connected = useStore((s) => s.connection === "ok");
  const refreshSetup = useStore((s) => s.refreshSetup);
  if (!connected || !setup || setup.ready) return null;
  const message =
    setup.active_provider === "ollama"
      ? setup.has_any_key
        ? t("setup.ollamaDownHaveKey")
        : t("setup.ollamaDownNoKey")
      : t("setup.keyMissing", { provider: setup.active_provider });
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-3 bg-wait-wash px-4 py-2">
      <span className="min-w-0 flex-1">{message}</span>
      <Button onClick={onSettings}>{t("conn.openSettings")}</Button>
      <Button onClick={() => void refreshSetup()}>{t("setup.recheck")}</Button>
    </div>
  );
}

/** Desktop app only: the backend could not be started, so nothing else can work. */
function StartupFailure() {
  const { t } = useTranslation();
  const reason = useStore((s) => s.startupError);
  const restart = useStore((s) => s.restart);
  return (
    <div role="alert" className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 p-5 sm:p-8">
      <h1 className="text-2xl font-bold leading-tight text-fail">{t("startup.failed")}</h1>
      <p className="text-ink-soft">{t("startup.failedHint")}</p>
      <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-line bg-code p-4 font-mono text-sm leading-snug">
        {reason}
      </pre>
      <div>
        <Button variant="primary" onClick={() => void restart()}>
          {t("startup.retry")}
        </Button>
      </div>
    </div>
  );
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? true);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function App() {
  const { t } = useTranslation();
  const init = useStore((s) => s.init);
  const selected = useStore((s) => s.selected);
  const task = useStore((s) => s.tasks.find((x) => x.id === s.selected));
  const failed = useStore((s) => s.connection === "failed");
  const preparing = useStore((s) => s.connection === "connecting" && s.startup?.step === "preparing");
  const refreshSetup = useStore((s) => s.refreshSetup);
  const waiting = useStore((s) => s.tasks.filter((x) => x.status === "waiting_for_user").length);
  const layout = useStore((s) => s.layout);
  const setLayout = useStore((s) => s.setLayout);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  // Beside the conversation on a wide window; over it on a narrow one.
  const roomy = useMediaQuery("(min-width: 1024px)");
  const [overlayReview, setOverlayReview] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const base = t("app.name");
    document.title = waiting ? `(${waiting}) ${base}` : base;
  }, [waiting, t]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setJumpOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => setOverlayReview(false), [selected]);

  // Only an isolated task that has (or had) changes has anything to review.
  const reviewable = Boolean(task && task.isolated && (task.worktree_path || task.review !== "none"));
  const reviewShown = reviewable && (roomy ? layout.reviewOpen : overlayReview);
  const toggleReview = () =>
    roomy ? setLayout({ reviewOpen: !layout.reviewOpen }) : setOverlayReview((open) => !open);

  const widths = {
    "--sidebar-w": `${layout.sidebar}px`,
    "--review-w": `${layout.review}px`,
  } as CSSProperties;

  return (
    <div className="flex h-full flex-col" style={widths}>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-2">
        <IconButton
          label={t("nav.openMenu")}
          aria-expanded={menuOpen}
          className="relative md:hidden"
          onClick={() => setMenuOpen(true)}
        >
          <Menu size={18} aria-hidden />
          {waiting > 0 && <span className="absolute right-1 top-1 size-2 rounded-full bg-wait" />}
        </IconButton>
        <span className="hidden px-2 font-bold sm:block">{t("app.name")}</span>
        <button
          type="button"
          onClick={() => setJumpOpen(true)}
          className="mx-auto flex h-8 w-[min(26rem,100%)] min-w-0 cursor-pointer items-center gap-2 rounded-md border border-line bg-canvas px-3 text-ink-soft hover:border-ink-soft"
        >
          <Search size={15} aria-hidden className="shrink-0" />
          <span className="truncate">{t("jump.open")}</span>
          <kbd className="ml-auto shrink-0 font-sans text-[13px]">{isMac ? "⌘K" : "Ctrl K"}</kbd>
        </button>
        <IconButton label={t("nav.settings")} onClick={() => setSettingsOpen(true)}>
          <Settings size={18} aria-hidden />
        </IconButton>
      </header>

      {!preparing && <ConnectionNotice onSettings={() => setSettingsOpen(true)} />}
      <SetupNotice onSettings={() => setSettingsOpen(true)} />

      <div className="flex min-h-0 flex-1">
        {/* On a wide window the task list is always there; on a narrow one it is a drawer. */}
        <aside
          className={`fixed inset-y-0 left-0 z-30 w-[19rem] max-w-[85vw] border-r border-line transition-transform md:static md:z-auto md:w-[var(--sidebar-w)] md:max-w-none md:shrink-0 md:translate-x-0 md:border-r-0 ${
            menuOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <Sidebar onNavigate={() => setMenuOpen(false)} />
        </aside>
        {menuOpen && (
          <button
            type="button"
            aria-label={t("nav.closeMenu")}
            onClick={() => setMenuOpen(false)}
            className="fixed inset-0 z-20 bg-black/45 md:hidden"
          />
        )}
        <Resizer
          label={t("layout.resizeList")}
          value={layout.sidebar}
          limits={LAYOUT_LIMITS.sidebar}
          grows="right"
          onChange={(sidebar) => setLayout({ sidebar })}
          className="hidden md:block"
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <Tabs />
          <main className="min-h-0 flex-1 overflow-y-auto">
            {failed ? (
              <StartupFailure />
            ) : preparing ? (
              <StartupPreparing />
            ) : selected ? (
              <TaskView
                key={selected}
                taskId={selected}
                review={reviewable ? { shown: reviewShown, toggle: toggleReview } : undefined}
              />
            ) : (
              <Composer />
            )}
          </main>
        </div>

        {reviewShown && task && (
          <>
            <Resizer
              label={t("layout.resizeChanges")}
              value={layout.review}
              limits={LAYOUT_LIMITS.review}
              grows="left"
              onChange={(review) => setLayout({ review })}
              className="hidden lg:block"
            />
            <aside className="fixed inset-y-0 right-0 z-30 w-[min(36rem,100vw)] border-l border-line lg:static lg:z-auto lg:w-[var(--review-w)] lg:shrink-0 lg:border-l-0">
              <ReviewPanel key={task.id} task={task} onClose={toggleReview} />
            </aside>
          </>
        )}
      </div>

      <StatusBar />

      <JumpPalette open={jumpOpen} onClose={() => setJumpOpen(false)} />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
          // A key may just have been added.
          void refreshSetup();
        }}
      />
    </div>
  );
}
