import { Check } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { setLanguageChoice } from "../i18n";
import { canPickDirectory, isDesktopApp, pickDirectory } from "../platform";
import { useOnboarding, WELCOME_STEPS, type WelcomeStep } from "../state/onboarding";
import { useStore } from "../state/store";
import type { Project } from "../types";
import { FolderNote, useFolderStatus } from "./Composer";
import { ConnectModel } from "./ConnectModel";
import { Choice, Problem } from "./pageParts";
import { PracticeRun } from "./PracticeRun";
import { Button, fieldClass } from "./ui";

const PRACTICE_FOLDER = "~/carma-practice";
const IDEAS = ["shop", "split", "pack"] as const;
const TEAM = [["Lumusi", "lumusi"], ["Soren", "soren"], ["Atlas", "atlas"], ["Kai", "kai"], ["Quinn", "quinn"]] as const;

/** One page of the welcome: its heading, what is on it, and the buttons that stay in view under it. */
function Page({ title, lead, children, footer }: { title: string; lead?: string; children: ReactNode; footer: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // A new page is read from its heading; its first button is one Tab away.
  useEffect(() => heading.current?.focus(), []);
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[42rem] px-6 pb-8 pt-6 md:pt-10">
          <h1 id="welcome-title" ref={heading} tabIndex={-1} className="text-[1.625rem] font-semibold leading-tight tracking-tight text-balance focus-visible:outline-none">
            {title}
          </h1>
          {lead && <p className="mt-2.5 text-[0.9375rem] leading-relaxed text-ink-soft">{lead}</p>}
          <div className="mt-6">{children}</div>
        </div>
      </div>
      <footer className="shrink-0 border-t border-line bg-surface">
        <div className="mx-auto flex w-full max-w-[42rem] items-center gap-2 px-6 py-3">{footer}</div>
      </footer>
    </>
  );
}

const big = "h-9 px-4 text-ui";

function Back({ to, disabled }: { to: WelcomeStep; disabled?: boolean }) {
  const { t } = useTranslation();
  const go = useOnboarding((s) => s.go);
  return <Button className={`${big} mr-auto`} disabled={disabled} onClick={() => go(to)}>{t("welcome.back")}</Button>;
}

/** Said in both languages at once: neither has been chosen yet. */
function LanguagePage() {
  const go = useOnboarding((s) => s.go);
  const pick = (language: "en" | "zh") => {
    setLanguageChoice(language);
    go("meet");
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-10">
      <div className="w-full max-w-[30rem]">
        <h1 id="welcome-title" className="text-[1.875rem] font-semibold leading-tight tracking-tight">
          Welcome to Carma
          <span lang="zh-CN" className="mt-1 block">欢迎使用 Carma</span>
        </h1>
        <p className="mt-6 text-read text-ink-soft">
          Choose the language of the app.
          <span lang="zh-CN" className="block">请选择界面语言。</span>
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {([["en", "English", "en"], ["zh", "中文", "zh-CN"]] as const).map(([language, name, lang]) => (
            <button
              key={language}
              type="button"
              lang={lang}
              onClick={() => pick(language)}
              className="h-16 cursor-pointer rounded-xl border border-line-strong bg-raised text-[1.125rem] font-semibold hover:border-accent hover:bg-accent-wash"
            >
              {name}
            </button>
          ))}
        </div>
        <p className="mt-6 text-ink-soft">
          You can change this later in Settings. Tasks can be written in any language.
          <span lang="zh-CN" className="mt-0.5 block">以后可以在设置里更改。提要求时用哪种语言都可以。</span>
        </p>
      </div>
    </div>
  );
}

function MeetPage() {
  const { t } = useTranslation();
  const go = useOnboarding((s) => s.go);
  return (
    <Page
      title={t("welcome.meet.title")}
      lead={t("welcome.meet.lead")}
      footer={<><Back to="language" /><Button variant="primary" className={big} onClick={() => go("practice")}>{t("welcome.next")}</Button></>}
    >
      <h2 className="font-semibold">{t("welcome.meet.canTitle")}</h2>
      <ul className="mt-2 space-y-1.5 text-read">
        {(["make", "change", "ask"] as const).map((key) => <li key={key}>{t(`welcome.meet.can.${key}`)}</li>)}
      </ul>
      <h2 className="mt-7 font-semibold">{t("welcome.meet.teamTitle")}</h2>
      <dl className="mt-2 text-read">
        {TEAM.map(([name, key]) => (
          <div key={key} className="flex gap-4 border-t border-line py-2 first:border-t-0">
            <dt className="w-16 shrink-0 font-semibold">{name}</dt>
            <dd className="text-ink-soft">{t(`welcome.meet.team.${key}`)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-5 text-read font-semibold">{t("welcome.meet.promise")}</p>
    </Page>
  );
}

function PracticePage() {
  const { t } = useTranslation();
  const go = useOnboarding((s) => s.go);
  const [done, setDone] = useState(false);
  return (
    <Page
      title={t("welcome.practice.title")}
      lead={t("welcome.practice.lead")}
      footer={
        <>
          <Back to="meet" />
          {/* Quiet until the run is over, so the blue button is the one to press next. */}
          <Button variant={done ? "primary" : "quiet"} className={big} onClick={() => go("model")}>{t("welcome.next")}</Button>
        </>
      }
    >
      <PracticeRun onDone={() => setDone(true)} />
    </Page>
  );
}

/** What needs the backend waits here until it is up; the first start takes a minute or two. */
function WhenConnected({ children, onSettings }: { children: ReactNode; onSettings: () => void }) {
  const { t } = useTranslation();
  const connection = useStore((s) => s.connection);
  const reason = useStore((s) => s.startupError);
  const url = useStore((s) => s.backend?.url ?? "");
  const preparing = useStore((s) => s.startup?.step === "preparing");
  const restart = useStore((s) => s.restart);
  const refresh = useStore((s) => s.refresh);
  if (connection === "ok") return children;
  if (connection === "connecting") {
    return (
      <div role="status" className="flex flex-col gap-3">
        <p className="text-read">{t(preparing ? "welcome.waiting.preparing" : "welcome.waiting.connecting")}</p>
        <div className="h-1 overflow-hidden rounded-full bg-line" aria-hidden>
          <div className="progress-slide h-full w-1/3 rounded-full bg-accent-solid" />
        </div>
      </div>
    );
  }
  const failed = connection === "failed";
  return (
    <div role="alert" className="flex flex-col items-start gap-3">
      <p className="text-read text-fail">{failed ? t("startup.failed") : t(`conn.${connection}`, { url })}</p>
      {failed && (
        <>
          <p className="text-ink-soft">{t("startup.failedHint")}</p>
          <pre className="selectable max-h-48 w-full overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-code p-3 font-mono text-small">{reason}</pre>
        </>
      )}
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => void (failed ? restart() : refresh())}>{t("conn.retry")}</Button>
        {!isDesktopApp && <Button onClick={onSettings}>{t("conn.openSettings")}</Button>}
      </div>
    </div>
  );
}

function ModelPage({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const go = useOnboarding((s) => s.go);
  const ready = useStore((s) => s.connection === "ok" && Boolean(s.setup?.ready));
  return (
    <Page
      title={t("welcome.model.title")}
      lead={t("welcome.model.lead")}
      footer={
        <>
          <Back to="practice" />
          <Button variant={ready ? "primary" : "quiet"} className={big} onClick={() => go("folder")}>
            {t(ready ? "welcome.next" : "welcome.model.later")}
          </Button>
        </>
      }
    >
      <WhenConnected onSettings={onSettings}><ConnectModel /></WhenConnected>
    </Page>
  );
}

function FolderPage({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const go = useOnboarding((s) => s.go);
  const connected = useStore((s) => s.connection === "ok");
  const importProject = useStore((s) => s.importProject);
  const current = useStore((s) => s.composeFolder.trim());
  const setComposeFolder = useStore((s) => s.setComposeFolder);
  const [kind, setKind] = useState<"practice" | "keep" | "own">(current ? "keep" : "practice");
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // The folder in use can be gone by now, just as a typed one can be wrong.
  const status = useFolderStatus(kind === "own" ? path.trim() : kind === "keep" ? current : "");
  const refused = status !== null && (!status.exists || Boolean(status.git_problem));
  const unusable = refused || (kind === "own" && !path.trim());

  /** The practice folder: made, or the one from an earlier try with files in it. */
  const practice = async (): Promise<Project> => {
    try {
      return await importProject({ source: "new", path: PRACTICE_FOLDER });
    } catch (failure) {
      try {
        return await importProject({ source: "local", path: PRACTICE_FOLDER, analyze: false });
      } catch {
        throw failure;
      }
    }
  };
  const next = async () => {
    if (kind === "keep") return go("first");
    setBusy(true);
    setError(null);
    try {
      const project = kind === "practice"
        ? await practice()
        : await importProject({ source: "local", path: path.trim(), analyze: false });
      setComposeFolder(project.root);
      go("first");
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };
  const pick = (to: typeof kind) => {
    setKind(to);
    setError(null);
  };

  return (
    <Page
      title={t("welcome.folder.title")}
      lead={t("welcome.folder.lead")}
      footer={
        <>
          <Back to="model" disabled={busy} />
          {connected ? (
            <Button variant="primary" className={big} disabled={busy || unusable} onClick={() => void next()}>
              {t(busy ? "welcome.folder.making" : "welcome.next")}
            </Button>
          ) : (
            <Button className={big} onClick={() => go("first")}>{t("welcome.folder.later")}</Button>
          )}
        </>
      }
    >
      <WhenConnected onSettings={onSettings}>
        <div role="radiogroup" aria-label={t("welcome.folder.title")} className="flex flex-col gap-2">
          {current && <Choice name="welcome-folder" checked={kind === "keep"} onPick={() => pick("keep")} title={t("welcome.folder.keep")} hint={current} />}
          <Choice name="welcome-folder" checked={kind === "practice"} onPick={() => pick("practice")} title={t("welcome.folder.practice")} hint={t("welcome.folder.practiceHint")} />
          <Choice name="welcome-folder" checked={kind === "own"} onPick={() => pick("own")} title={t("welcome.folder.own")} hint={t("welcome.folder.ownHint")} />
        </div>
        {kind === "own" && (
          <div className="mt-3">
            <div className="flex gap-2">
              <input
                value={path}
                onChange={(e) => {
                  setPath(e.target.value);
                  setError(null);
                }}
                spellCheck={false}
                autoComplete="off"
                aria-label={t("welcome.folder.path")}
                placeholder={t("compose.folderPlaceholder")}
                className={`${fieldClass} h-8 py-0 font-mono`}
              />
              {canPickDirectory && (
                <Button className="h-8 shrink-0" onClick={() => void pickDirectory(path.trim()).then((picked) => picked && setPath(picked))}>
                  {t("welcome.folder.choose")}
                </Button>
              )}
            </div>
            <div className="mt-2"><FolderNote status={status} /></div>
          </div>
        )}
        {kind === "keep" && refused && <div role="alert" className="mt-3"><FolderNote status={status} /></div>}
        {error != null && <div className="mt-3"><Problem error={error} /></div>}
      </WhenConnected>
    </Page>
  );
}

function FirstPage() {
  const { t } = useTranslation();
  const go = useOnboarding((s) => s.go);
  const startTour = useOnboarding((s) => s.startTour);
  const setStarter = useOnboarding((s) => s.setStarter);
  const show = useStore((s) => s.show);
  const setLayout = useStore((s) => s.setLayout);
  const noModel = useStore((s) => s.connection === "ok" && s.setup !== null && !s.setup.ready);
  const [idea, setIdea] = useState<(typeof IDEAS)[number] | null>("shop");
  const open = () => {
    if (idea) setStarter(t(`welcome.first.ideas.${idea}.text`));
    // What the tour points at has to be in view.
    show({ kind: "compose" });
    setLayout({ sidebarOpen: true, panel: "tasks" });
    startTour();
  };
  return (
    <Page
      title={t("welcome.first.title")}
      lead={t("welcome.first.lead")}
      footer={<><Back to="folder" /><Button variant="primary" className={big} onClick={open}>{t("welcome.first.open")}</Button></>}
    >
      <div role="radiogroup" aria-label={t("welcome.first.title")} className="flex flex-col gap-2">
        {IDEAS.map((key) => (
          <Choice key={key} name="welcome-idea" checked={idea === key} onPick={() => setIdea(key)} title={t(`welcome.first.ideas.${key}.title`)} hint={t(`welcome.first.ideas.${key}.text`)} />
        ))}
        <Choice name="welcome-idea" checked={idea === null} onPick={() => setIdea(null)} title={t("welcome.first.own")} hint={t("welcome.first.anyLanguage")} />
      </div>
      {noModel && (
        <p className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-wait-line bg-wait-wash px-3 py-2">
          {t("welcome.first.noModel")}
          <Button onClick={() => go("model")}>{t("welcome.first.connect")}</Button>
        </p>
      )}
    </Page>
  );
}

/**
 * The first thing someone sees: what this is, a rehearsal, and the two things
 * it cannot work without. It lies over the window, which starts up behind it.
 */
export function Welcome({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const stage = useOnboarding((s) => s.stage);
  const step = useOnboarding((s) => s.step);
  const go = useOnboarding((s) => s.go);
  const finish = useOnboarding((s) => s.finish);
  const preparing = useStore((s) => s.connection === "connecting" && s.startup?.step === "preparing");
  if (stage !== "welcome") return null;
  const at = WELCOME_STEPS.indexOf(step);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="welcome-title" className="fixed inset-0 z-40 flex flex-col bg-canvas text-ink">
      {/* The desktop window has no title bar of its own: this strip moves it, and clears its buttons. */}
      {isDesktopApp && <div data-tauri-drag-region className="h-10 shrink-0 bg-surface" />}
      {step === "language" ? (
        <LanguagePage />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav aria-label={t("welcome.label")} className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-6 py-2 md:w-60 md:flex-col md:items-stretch md:border-b-0 md:border-r md:px-3 md:py-5">
            <p className="px-2 font-semibold max-md:hidden">{t("app.name")}</p>
            <p className="text-small text-ink-soft md:hidden">{t("welcome.progress", { n: at + 1, total: WELCOME_STEPS.length })}</p>
            <ol className="flex flex-col gap-0.5 max-md:hidden">
              {WELCOME_STEPS.map((name, i) => (
                <li key={name}>
                  {/* Back to any page already seen; the ones ahead come in order. */}
                  <button
                    type="button"
                    disabled={i > at}
                    aria-current={i === at ? "step" : undefined}
                    onClick={() => go(name)}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-ink-soft enabled:hover:bg-hover aria-[current=step]:bg-accent-wash aria-[current=step]:font-semibold aria-[current=step]:text-ink"
                  >
                    <span aria-hidden className="flex w-4 shrink-0 justify-center tabular-nums">
                      {i < at ? <Check size={14} className="text-done" /> : i + 1}
                    </span>
                    {t(`welcome.steps.${name}`)}
                  </button>
                </li>
              ))}
            </ol>
            <span className="flex-1" />
            {preparing && <p role="status" className="px-2 text-small text-ink-soft max-md:hidden">{t("welcome.background")}</p>}
            <div className="px-2">
              <button type="button" title={t("welcome.skipHint")} onClick={finish} className="cursor-pointer text-small text-ink-soft underline hover:text-ink">
                {t("welcome.skip")}
              </button>
              <p className="mt-1 text-mini text-ink-soft max-md:hidden">{t("welcome.skipHint")}</p>
            </div>
          </nav>
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {step === "meet" ? <MeetPage />
              : step === "practice" ? <PracticePage />
              : step === "model" ? <ModelPage onSettings={onSettings} />
              : step === "folder" ? <FolderPage onSettings={onSettings} />
              : <FirstPage />}
          </main>
        </div>
      )}
    </div>
  );
}
