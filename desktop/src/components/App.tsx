import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { isDesktopApp } from "../platform";
import { useOnboarding } from "../state/onboarding";
import { LAYOUT_LIMITS, useStore } from "../state/store";
import { Composer } from "./Composer";
import { DiscussionPage } from "./DiscussionPage";
import { ImportDialog } from "./ImportDialog";
import { ChatsPanel } from "./ChatsPanel";
import { JumpPalette } from "./JumpPalette";
import { ProjectView } from "./ProjectView";
import { Rail } from "./Rail";
import { Resizer } from "./Resizer";
import { ReviewPanel } from "./ReviewPanel";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { Tabs } from "./Tabs";
import { TaskView } from "./TaskView";
import { TopBar } from "./TopBar";
import { Tour } from "./Tour";
import { Button } from "./ui";
import { Welcome } from "./Welcome";

function ConnectionNotice({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const connection = useStore((s) => s.connection);
  const url = useStore((s) => s.backend?.url ?? "");
  const refresh = useStore((s) => s.refresh);
  if (connection === "ok" || connection === "failed") return null;

  return (
    <div
      role={connection === "connecting" ? "status" : "alert"}
      className={`flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-small ${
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
    <div role="status" className="mx-auto flex w-full max-w-[36rem] flex-col gap-3 px-6 pt-[14vh]">
      <h1 className="text-title font-semibold">{t("startup.preparing")}</h1>
      <p className="text-read text-ink-soft">{t("startup.preparingHint")}</p>
      <div className="h-1 overflow-hidden rounded-full bg-line" aria-hidden>
        <div className="progress-slide h-full w-1/3 rounded-full bg-accent-solid" />
      </div>
      <p className="min-h-[1.25rem] truncate font-mono text-small text-ink-faint">{detail}</p>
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
    setup.active_provider === "ollama" && setup.ollama_empty
      ? t("setup.ollamaEmpty")
      : setup.active_provider === "ollama"
      ? setup.has_any_key
        ? t("setup.ollamaDownHaveKey")
        : t("setup.ollamaDownNoKey")
      : setup.needs_key === false
        ? t("setup.sourceDown", { provider: setup.active_provider === "auto" ? t("model.auto") : setup.active_provider })
        : t("setup.keyMissing", { provider: setup.active_provider });
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-wait-line bg-wait-wash px-3 py-1.5 text-small">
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
    <div role="alert" className="mx-auto flex w-full max-w-[44rem] flex-col gap-3 px-6 py-10">
      <h1 className="text-title font-semibold text-fail">{t("startup.failed")}</h1>
      <p className="text-read text-ink-soft">{t("startup.failedHint")}</p>
      <pre className="selectable overflow-x-auto whitespace-pre-wrap rounded-lg border border-line bg-code p-3 font-mono text-small leading-snug">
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
  const page = useStore((s) => s.page);
  const importOpen = useStore((s) => s.importOpen);
  const setImportOpen = useStore((s) => s.setImportOpen);
  const task = useStore((s) => s.tasks.find((x) => x.id === s.selected));
  const failed = useStore((s) => s.connection === "failed");
  const preparing = useStore((s) => s.connection === "connecting" && s.startup?.step === "preparing");
  const refreshSetup = useStore((s) => s.refreshSetup);
  const waiting = useStore((s) => s.tasks.filter((x) => x.status === "waiting_for_user").length);
  const layout = useStore((s) => s.layout);
  const setLayout = useStore((s) => s.setLayout);
  const togglePanel = useStore((s) => s.togglePanel);
  // The welcome and the tour lie over the window, which is not to be reached meanwhile.
  const stage = useOnboarding((s) => s.stage);
  const connected = useStore((s) => s.connection === "ok");
  const covered = stage === "welcome" || (stage === "tour" && connected);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  // Beside the conversation on a wide window; over it on a narrow one.
  const roomy = useMediaQuery("(min-width: 1024px)");
  const [overlayReview, setOverlayReview] = useState(false);
  const listPane = useRef<HTMLElement>(null);
  const changesPane = useRef<HTMLElement>(null);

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
        if (!covered) setJumpOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [covered]);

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

  const reviewToggle = reviewable ? { shown: reviewShown, toggle: toggleReview } : undefined;
  const openSettings = () => setSettingsOpen(true);

  return (
    <>
    <div className="flex h-full flex-col" style={widths} inert={covered}>
      <TopBar
        review={reviewToggle}
        waiting={waiting}
        onMenu={() => setMenuOpen(true)}
        onSearch={() => setJumpOpen(true)}
        onSettings={openSettings}
      />

      {!preparing && <ConnectionNotice onSettings={openSettings} />}
      <SetupNotice onSettings={openSettings} />

      <div className="flex min-h-0 flex-1">
        <Rail
          panel={layout.sidebarOpen ? layout.panel : null}
          waiting={waiting}
          review={reviewToggle}
          onPanel={togglePanel}
          onSearch={() => setJumpOpen(true)}
          onSettings={openSettings}
        />
        {/* Beside the conversation on a wide window; a drawer on a narrow one. */}
        <aside
          ref={listPane}
          data-tour="list"
          className={`fixed inset-y-0 left-0 z-30 w-[18rem] max-w-[85vw] border-r border-line transition-transform md:static md:z-auto md:w-[var(--sidebar-w)] md:min-w-[200px] md:max-w-none md:shrink md:translate-x-0 md:border-r-0 ${
            menuOpen ? "translate-x-0" : "-translate-x-full"
          } ${layout.sidebarOpen ? "" : "md:hidden"}`}
        >
          {layout.panel === "chats" ? (
            <ChatsPanel onNavigate={() => setMenuOpen(false)} />
          ) : (
            <Sidebar onNavigate={() => setMenuOpen(false)} />
          )}
        </aside>
        {menuOpen && (
          <button
            type="button"
            aria-label={t("nav.closeMenu")}
            onClick={() => setMenuOpen(false)}
            className="fixed inset-0 z-20 bg-black/45 md:hidden"
          />
        )}
        {layout.sidebarOpen && (
          <Resizer
            label={t("layout.resizeList")}
            value={layout.sidebar}
            limits={LAYOUT_LIMITS.sidebar}
            grows="right"
            shown={() => listPane.current?.getBoundingClientRect().width}
            onChange={(sidebar) => setLayout({ sidebar })}
            className="hidden md:block"
          />
        )}

        {/*
          The task page keeps a width it can be read at. When the list and the
          changes panel ask for more than the window has, they give way instead
          of the page: first the panel, down to its minimum, then the list
          (their minimums are those of LAYOUT_LIMITS).
        */}
        <div className="flex min-w-0 flex-1 flex-col md:min-w-[22rem]">
          <Tabs />
          <main className="min-h-0 flex-1 overflow-y-auto bg-canvas">
            {failed ? (
              <StartupFailure />
            ) : preparing ? (
              <StartupPreparing />
            ) : page?.kind === "project" ? (
              <ProjectView key={`${page.id}:${page.page}`} id={page.id} page={page.page} />
            ) : page?.kind === "discussion" ? (
              <DiscussionPage key={page.id} id={page.id} />
            ) : page?.kind === "newDiscussion" ? (
              <DiscussionPage key={`new:${page.project}`} project={page.project} />
            ) : page?.kind === "newChat" ? (
              <DiscussionPage key="chat:new" free />
            ) : selected ? (
              <TaskView key={selected} taskId={selected} />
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
              shown={() => changesPane.current?.getBoundingClientRect().width}
              onChange={(review) => setLayout({ review })}
              className="hidden lg:block"
            />
            <aside ref={changesPane} className="fixed inset-y-0 right-0 z-30 w-[min(36rem,100vw)] border-l border-line shadow-pop lg:static lg:z-auto lg:w-[var(--review-w)] lg:min-w-[320px] lg:shrink-[1000] lg:border-l-0 lg:shadow-none">
              <ReviewPanel key={task.id} task={task} onClose={toggleReview} />
            </aside>
          </>
        )}
      </div>

      <StatusBar />
    </div>

      <JumpPalette open={jumpOpen} onClose={() => setJumpOpen(false)} />
      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
          // Something may have changed outside the app meanwhile, such as Ollama being started.
          void refreshSetup();
        }}
      />
      <Welcome onSettings={openSettings} />
      {stage === "tour" && connected && <Tour />}
    </>
  );
}
