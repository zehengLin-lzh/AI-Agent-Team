import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isDesktopApp } from "../platform";
import { useStore } from "../state/store";
import { Composer } from "./Composer";
import { ModelPicker } from "./ModelPicker";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import { TaskView } from "./TaskView";
import { Button } from "./ui";

function ConnectionNotice({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const connection = useStore((s) => s.connection);
  const url = useStore((s) => s.backend?.url ?? "");
  const refresh = useStore((s) => s.refresh);
  if (connection === "ok" || connection === "failed") return null;

  return (
    <div
      role={connection === "connecting" ? "status" : "alert"}
      className={`flex flex-wrap items-center gap-3 px-5 py-2 sm:px-8 ${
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

/** Desktop app only: the backend could not be started, so nothing else can work. */
function StartupFailure() {
  const { t } = useTranslation();
  const reason = useStore((s) => s.startupError);
  const restart = useStore((s) => s.restart);
  return (
    <div role="alert" className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 p-5 sm:p-8">
      <h1 className="text-2xl font-bold leading-tight text-fail">{t("startup.failed")}</h1>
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

export function App() {
  const { t } = useTranslation();
  const init = useStore((s) => s.init);
  const selected = useStore((s) => s.selected);
  const failed = useStore((s) => s.connection === "failed");
  const title = useStore((s) => s.tasks.find((x) => x.id === s.selected)?.title);
  const waiting = useStore((s) => s.tasks.filter((x) => x.status === "waiting_for_user").length);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const base = t("app.name");
    document.title = waiting ? `(${waiting}) ${base}` : base;
  }, [waiting, t]);

  return (
    <div className="flex h-full">
      {/* On a wide window the task list is always there; on a narrow one it is a drawer. */}
      <aside
        className={`fixed inset-y-0 left-0 z-20 w-[19rem] max-w-[85vw] border-r border-line transition-transform md:static md:translate-x-0 ${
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
          className="fixed inset-0 z-10 bg-black/40 md:hidden"
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-line bg-surface px-3 py-2 sm:px-5">
          <Button
            className="md:hidden"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
          >
            {t("nav.tasks")}
            {waiting > 0 && <span className="ml-1.5 text-wait">({waiting})</span>}
          </Button>
          <h1 className="min-w-0 flex-1 truncate font-bold">{selected ? title : t("nav.newTask")}</h1>
          <div className="hidden sm:block">
            <ModelPicker />
          </div>
          <Button onClick={() => setSettingsOpen(true)}>{t("nav.settings")}</Button>
        </header>
        <div className="border-b border-line bg-surface px-3 py-2 sm:hidden">
          <ModelPicker />
        </div>

        <ConnectionNotice onSettings={() => setSettingsOpen(true)} />

        <main className="min-h-0 flex-1 overflow-y-auto">
          {failed ? <StartupFailure /> : selected ? <TaskView key={selected} taskId={selected} /> : <Composer />}
        </main>
      </div>

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}
