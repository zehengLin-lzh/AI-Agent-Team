import { CornerDownLeft, Folder } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { canPickDirectory, pickDirectory } from "../platform";
import { useOnboarding } from "../state/onboarding";
import { useStore } from "../state/store";
import type { RepoStatus } from "../types";
import { Button, composingKey, errorMessage } from "./ui";

/** What the backend says about the folder typed so far; null until it has answered. */
export function useFolderStatus(path: string): RepoStatus | null {
  const api = useStore((s) => s.api);
  const [found, setFound] = useState<{ path: string; status: RepoStatus } | null>(null);

  useEffect(() => {
    if (!api || !path) return;
    let stale = false;
    const ask = () =>
      api.repoStatus(path).then(
        (status) => !stale && setFound({ path, status }),
        () => !stale && setFound(null),
      );
    // Wait for a pause in typing before asking.
    const timer = setTimeout(ask, 350);
    // The folder can appear, vanish or change branch while the window is away.
    window.addEventListener("focus", ask);
    return () => {
      stale = true;
      clearTimeout(timer);
      window.removeEventListener("focus", ask);
    };
  }, [api, path]);

  return path && found?.path === path ? found.status : null;
}

/**
 * What will happen to the chosen folder: a git repository is worked on in a
 * branch of its own; anything else is written to directly.
 */
export function FolderNote({ status }: { status: RepoStatus | null }) {
  const { t } = useTranslation();
  if (!status) return null;
  if (!status.exists) return <p className="text-fail">{t("compose.repo.missing")}</p>;
  if (status.git_problem === "missing") return <p className="text-fail">{t("compose.repo.noGit")}</p>;
  if (status.git_problem) return <p className="text-fail">{t("compose.repo.gitRefused", { reason: status.git_detail })}</p>;
  if (!status.can_isolate) return <p className="text-warn">{t("compose.repo.plain")}</p>;
  return (
    <p className="text-ink-soft">
      {status.branch
        ? t("compose.repo.isolated", { branch: status.branch })
        : t("compose.repo.isolatedDetached")}
      {status.dirty_files > 0 && (
        <span className="text-warn"> {t("compose.repo.dirty", { count: status.dirty_files })}</span>
      )}
    </p>
  );
}

export function Composer() {
  const { t } = useTranslation();
  // Talking a thing through without writing code is a discussion now, not a kind of task.
  const modes = (useStore((s) => s.meta?.modes) ?? ["coding"]).filter((m) => m !== "brainstorming");
  const recentFolders = useStore((s) => s.recentFolders);
  const projects = useStore((s) => s.projects);
  // The folders offered: the projects already known, then others used lately.
  const folders = [...new Set([...projects.map((p) => p.root), ...recentFolders])];
  const createTask = useStore((s) => s.createTask);
  const ready = useStore((s) => s.connection === "ok");

  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState("coding");
  // Kept in the store so the top bar can say which branch the task would start from.
  const folder = useStore((s) => s.composeFolder);
  const setFolder = useStore((s) => s.setComposeFolder);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A request picked in the welcome is written here once; what someone has typed is left alone.
  const starter = useOnboarding((s) => s.starter);
  const setStarter = useOnboarding((s) => s.setStarter);
  useEffect(() => {
    if (!starter) return;
    setPrompt((typed) => typed.trim() ? typed : starter);
    setStarter("");
  }, [starter, setStarter]);
  const folderStatus = useFolderStatus(folder.trim());
  // A task cannot start in a folder that is not there.
  const folderUnusable = folderStatus !== null && (!folderStatus.exists || Boolean(folderStatus.git_problem));
  // What was refused is about what was typed then: once the request, the
  // folder or the mode changes, the message no longer applies.
  useEffect(() => setError(""), [prompt, folder, mode]);

  // Said to the list beside the form: opening a project there does not move a task already being written.
  const setComposing = useStore((s) => s.setComposing);
  const composing = prompt.trim() !== "";
  useEffect(() => {
    setComposing(composing);
    return () => setComposing(false);
  }, [composing, setComposing]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const path = folder.trim();
    if (!path) {
      setError(t("compose.folderNeeded"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await createTask({ prompt, mode, execution_path: path, plan_only: false });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const bare = "min-w-0 bg-transparent placeholder:text-ink-faint focus-visible:outline-none";

  return (
    <form onSubmit={submit} className="mx-auto flex w-full max-w-[44rem] flex-col gap-3 px-5 pb-8 pt-[11vh]">
      <h1 className="text-title font-semibold">{t("compose.heading")}</h1>

      {/* One box, top to bottom: where, what, how. */}
      <div className="overflow-hidden rounded-xl border border-line-strong bg-surface shadow-pop focus-within:border-accent">
        <div data-tour="folder" className="flex items-center gap-2 border-b border-line py-1.5 pl-3 pr-1.5">
          <Folder size={14} aria-hidden className="shrink-0 text-ink-soft" />
          <input
            id="project-folder"
            value={folder}
            onChange={(e) => {
              setFolder(e.target.value);
              // What was wrong with the folder is being put right.
              setError("");
            }}
            list="recent-folders"
            spellCheck={false}
            autoComplete="off"
            aria-label={t("compose.folder")}
            placeholder={t("compose.folderPlaceholder")}
            className={`${bare} h-7 flex-1 font-mono text-small`}
          />
          {canPickDirectory && (
            <Button
              className="shrink-0"
              onClick={async () => {
                const picked = await pickDirectory(folder.trim());
                if (picked) setFolder(picked);
              }}
            >
              {t("compose.choose")}
            </Button>
          )}
          <datalist id="recent-folders">
            {folders.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
        </div>

        <textarea
          data-tour="request"
          autoFocus
          required
          rows={6}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !composingKey(e)) e.currentTarget.form?.requestSubmit();
          }}
          aria-label={t("compose.heading")}
          placeholder={t("compose.placeholder")}
          className={`${bare} block w-full resize-none px-3.5 py-3 text-read`}
        />

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5 pl-2 pr-1.5 text-small">
          <select
            aria-label={t("compose.mode")}
            value={mode}
            onChange={(e) => setMode(e.target.value)}
            className="h-7 cursor-pointer rounded-md bg-transparent bg-[image:var(--chevron)] bg-[length:0.8rem] bg-[right_0.3rem_center] bg-no-repeat pl-2 pr-6 text-ink-soft hover:bg-hover hover:text-ink"
          >
            {modes.map((m) => (
              <option key={m} value={m}>
                {t(`mode.${m}`, m)}
              </option>
            ))}
          </select>
          <Button
            type="submit"
            data-tour="start"
            variant="primary"
            disabled={busy || !ready || !prompt.trim() || folderUnusable}
            className="ml-auto"
            title={isMac ? "⌘ Return" : "Ctrl Enter"}
          >
            {busy ? t("compose.starting") : t("compose.start")}
            <CornerDownLeft size={13} aria-hidden />
          </Button>
        </div>
      </div>

      <div className="min-h-[1.25rem] px-1 text-small">
        <FolderNote status={folderStatus} />
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-fail-wash px-3 py-2 text-fail">
          {error}
        </p>
      )}
    </form>
  );
}
