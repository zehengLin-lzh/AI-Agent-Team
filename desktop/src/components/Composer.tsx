import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { canPickDirectory, pickDirectory } from "../platform";
import { useStore } from "../state/store";
import type { RepoStatus } from "../types";
import { Button, errorMessage, fieldClass } from "./ui";

/**
 * What will happen to the chosen folder: a git repository is worked on in a
 * branch of its own; anything else is written to directly.
 */
function FolderNote({ path }: { path: string }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const [found, setFound] = useState<{ path: string; status: RepoStatus } | null>(null);

  useEffect(() => {
    if (!api || !path) return;
    let stale = false;
    // Wait for a pause in typing before asking.
    const timer = setTimeout(() => {
      api.repoStatus(path).then(
        (status) => !stale && setFound({ path, status }),
        () => !stale && setFound(null),
      );
    }, 350);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [api, path]);

  const status = found?.path === path ? found.status : null;
  if (!path || !status) return null;
  if (!status.exists) return <p className="text-fail">{t("compose.repo.missing")}</p>;
  if (!status.can_isolate) return <p className="text-run">{t("compose.repo.plain")}</p>;
  return (
    <p className="text-ink-soft">
      {status.branch
        ? t("compose.repo.isolated", { branch: status.branch })
        : t("compose.repo.isolatedDetached")}
      {status.dirty_files > 0 && (
        <span className="text-run"> {t("compose.repo.dirty", { count: status.dirty_files })}</span>
      )}
    </p>
  );
}

export function Composer() {
  const { t } = useTranslation();
  const modes = useStore((s) => s.meta?.modes) ?? ["coding"];
  const recentFolders = useStore((s) => s.recentFolders);
  const createTask = useStore((s) => s.createTask);
  const ready = useStore((s) => s.connection === "ok");

  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState("coding");
  const [folder, setFolder] = useState(recentFolders[0] ?? "");
  const [planOnly, setPlanOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const path = folder.trim();
    if (!path && !planOnly) {
      setError(t("compose.folderNeeded"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await createTask({ prompt, mode, execution_path: path || null, plan_only: planOnly });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mx-auto flex w-full max-w-[44rem] flex-col gap-4 px-5 py-8 sm:px-8">
      <h1 className="text-[1.6rem] font-bold leading-tight">{t("compose.heading")}</h1>

      <textarea
        autoFocus
        required
        rows={7}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
        }}
        aria-label={t("compose.heading")}
        placeholder={t("compose.placeholder")}
        className={`${fieldClass} resize-y text-base`}
      />

      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <label className="flex flex-col gap-1">
          <span className="font-bold">{t("compose.mode")}</span>
          <select value={mode} onChange={(e) => setMode(e.target.value)} className={fieldClass}>
            {modes.map((m) => (
              <option key={m} value={m}>
                {t(`mode.${m}`, m)}
              </option>
            ))}
          </select>
        </label>

        <div className="flex flex-col gap-1">
          <label htmlFor="project-folder" className="font-bold">
            {t("compose.folder")}
          </label>
          <span className="flex gap-2">
            <input
              id="project-folder"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              list="recent-folders"
              spellCheck={false}
              autoComplete="off"
              placeholder={t("compose.folderPlaceholder")}
              className={`${fieldClass} font-mono text-sm`}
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
          </span>
          <datalist id="recent-folders">
            {recentFolders.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
          {!planOnly && <FolderNote path={folder.trim()} />}
        </div>
      </div>

      <label className="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={planOnly}
          onChange={(e) => setPlanOnly(e.target.checked)}
          className="size-4 accent-[var(--accent)]"
        />
        {t("compose.planOnly")}
      </label>

      {error && (
        <p role="alert" className="rounded-md bg-fail-wash px-3 py-2 text-fail">
          {error}
        </p>
      )}

      <div>
        <Button type="submit" variant="primary" disabled={busy || !ready || !prompt.trim()} className="px-5 py-2">
          {busy ? t("compose.starting") : t("compose.start")}
        </Button>
      </div>
    </form>
  );
}
