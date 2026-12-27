import { FolderOpen, GitBranch, GitMerge, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api/client";
import { isDesktopApp, revealPath } from "../platform";
import { parseDiff } from "../state/diff";
import { useStore } from "../state/store";
import type { ChangedFile, Task } from "../types";
import { isActive } from "../types";
import { Button, IconButton, PanelHeader, errorMessage } from "./ui";

const MARK = { added: "A", modified: "M", deleted: "D" } as const;
const MARK_COLOR = { added: "text-done", modified: "text-warn", deleted: "text-fail" } as const;

function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="shrink-0 font-mono text-mini">
      <span className="text-done">+{additions}</span> <span className="text-fail">−{deletions}</span>
    </span>
  );
}

function Diff({ file }: { file: ChangedFile }) {
  const { t } = useTranslation();
  const lines = useMemo(() => parseDiff(file.diff), [file.diff]);
  if (file.binary) return <p className="p-3 text-ink-soft">{t("review.binary")}</p>;
  if (!lines.length) return <p className="p-3 text-ink-soft">{t("review.emptyFile")}</p>;
  const num = "w-10 shrink-0 select-none pr-2 text-right text-ink-faint";
  return (
    <div className="selectable min-w-max py-1 font-mono text-small leading-[1.6]">
      {lines.map((line, i) =>
        line.kind === "hunk" ? (
          <div key={i} className="mt-1 border-t border-line px-3 py-0.5 text-ink-faint first:mt-0 first:border-t-0">
            ⋯ {line.text}
          </div>
        ) : (
          <div
            key={i}
            className={`flex ${line.kind === "add" ? "bg-add-wash" : line.kind === "del" ? "bg-del-wash" : ""}`}
          >
            <span className={num}>{line.oldNo ?? ""}</span>
            <span className={num}>{line.newNo ?? ""}</span>
            {/* The sign carries the meaning for anyone who cannot tell the two washes apart. */}
            <span
              className={`w-4 shrink-0 select-none ${
                line.kind === "add" ? "text-done" : line.kind === "del" ? "text-fail" : ""
              }`}
            >
              {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
            </span>
            <span className="whitespace-pre pr-4">{line.text || " "}</span>
          </div>
        ),
      )}
      {file.truncated && <p className="px-3 py-2 font-sans text-ink-soft">{t("review.truncated")}</p>}
    </div>
  );
}

/** Why accepting was refused, in the user's language where the reason is a known one. */
function Refusal({ error, task }: { error: unknown; task: Task }) {
  const { t } = useTranslation();
  const known = error instanceof ApiError && error.code && error.code !== "git_error";
  const files = error instanceof ApiError ? error.files : [];
  return (
    <div role="alert" className="selectable rounded-lg bg-fail-wash px-3 py-2 text-fail">
      <p>
        {known
          ? t(`review.refused.${(error as ApiError).code}`, {
              branch: task.base_branch ?? "",
              defaultValue: errorMessage(error),
            })
          : errorMessage(error)}
      </p>
      {files.length > 0 && (
        <ul className="mt-1 font-mono text-small">
          {files.map((path) => (
            <li key={path} className="[overflow-wrap:anywhere]">
              {path}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * What to do with a finished task's changes: merge them, keep the branch,
 * or throw them away. Shown under the diff and on the task's result page.
 */
export function ReviewActions({ task, unsafe }: { task: Task; /** The result says not to use the changes yet: then no button invites it. */ unsafe?: boolean }) {
  const { t } = useTranslation();
  const accept = useStore((s) => s.accept);
  const discard = useStore((s) => s.discard);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setRefusal(null);
    try {
      await action();
    } catch (e) {
      setRefusal(e);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  if (task.review !== "pending") return null;
  return (
    <div className="flex flex-col gap-2 text-small">
      {refusal != null && <Refusal error={refusal} task={task} />}
      {confirming ? (
        <>
          <p>{t("review.confirmDiscard")}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" disabled={busy} onClick={() => void run(() => discard(task.id))}>
              <Trash2 size={13} aria-hidden />
              {t("review.discardYes")}
            </Button>
            <Button disabled={busy} onClick={() => setConfirming(false)}>
              {t("review.cancel")}
            </Button>
          </div>
        </>
      ) : (
        <>
          {!task.base_branch && <p className="text-ink-soft">{t("review.detached")}</p>}
          <div className="flex flex-wrap gap-2">
            {task.base_branch && (
              <Button variant={unsafe ? "quiet" : "primary"} disabled={busy} onClick={() => void run(() => accept(task.id, "merge"))}>
                <GitMerge size={13} aria-hidden />
                {t("review.merge", { branch: task.base_branch })}
              </Button>
            )}
            <Button
              variant={task.base_branch || unsafe ? "quiet" : "primary"}
              disabled={busy}
              onClick={() => void run(() => accept(task.id, "keep"))}
            >
              {t("review.keep")}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => setConfirming(true)}>
              {t("review.discard")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * What an isolated task changed, and what to do about it. The changes live
 * on the task's own branch until the user accepts them here.
 */
export function ReviewPanel({ task, onClose }: { task: Task; onClose: () => void }) {
  const { t } = useTranslation();
  const files = useStore((s) => s.changes[task.id]);
  const loadChanges = useStore((s) => s.loadChanges);
  const asked = useStore((s) => (s.pickedFile?.task === task.id ? s.pickedFile.path : null));
  const [picked, setPicked] = useState<string | null>(asked);
  const [loadError, setLoadError] = useState("");
  // The task page pointed at a file: show that one.
  useEffect(() => {
    if (asked) setPicked(asked);
  }, [asked]);

  const active = isActive(task.status);
  const settled = task.review === "merged" || task.review === "kept" || task.review === "discarded";
  const hasWorktree = Boolean(task.worktree_path);

  useEffect(() => {
    if (settled || !hasWorktree) return;
    let stopped = false;
    const load = () =>
      loadChanges(task.id).then(
        () => !stopped && setLoadError(""),
        (e) => !stopped && setLoadError(errorMessage(e)),
      );
    void load();
    // While agents are still writing, the list keeps up with them.
    const timer = active ? setInterval(load, 4000) : null;
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
    };
  }, [task.id, task.review, hasWorktree, active, settled, loadChanges]);

  const current = files?.find((f) => f.path === picked) ?? files?.[0];
  const additions = files?.reduce((n, f) => n + f.additions, 0) ?? 0;
  const deletions = files?.reduce((n, f) => n + f.deletions, 0) ?? 0;

  return (
    <section aria-label={t("review.title")} className="flex h-full min-h-0 flex-col bg-surface">
      <PanelHeader title={t("review.title")}>
        {files && files.length > 0 && !settled && (
          <span className="mr-1 flex items-center gap-2 text-small text-ink-soft">
            {t("review.fileCount", { count: files.length })}
            <Counts additions={additions} deletions={deletions} />
          </span>
        )}
        {isDesktopApp && task.worktree_path && (
          <IconButton label={t("review.reveal")} onClick={() => void revealPath(task.worktree_path!)}>
            <FolderOpen size={15} aria-hidden />
          </IconButton>
        )}
        <IconButton label={t("review.hide")} onClick={onClose}>
          <X size={15} aria-hidden />
        </IconButton>
      </PanelHeader>

      {/* On a wide window the top bar already says which branch this is. */}
      {task.branch && (
        <p className="flex items-center gap-1.5 border-b border-line px-3 py-1.5 text-small text-ink-soft lg:hidden">
          <GitBranch size={13} aria-hidden className="shrink-0" />
          <span className="truncate font-mono" title={task.branch}>
            {task.branch}
          </span>
          {task.base_branch && !settled && (
            <span className="shrink-0">{t("review.from", { branch: task.base_branch })}</span>
          )}
        </p>
      )}

      {settled ? (
        <div className="selectable p-3">
          <p className={`font-medium ${task.review === "merged" ? "text-done" : ""}`}>
            {t(`review.done.${task.review}`, { branch: task.branch ?? "", base: task.base_branch ?? "" })}
          </p>
          {task.review === "kept" && <p className="mt-1 text-ink-soft">{t("review.keptHint")}</p>}
        </div>
      ) : (
        <>
          {loadError && (
            <p role="alert" className="bg-fail-wash px-3 py-2 text-small text-fail">
              {loadError}
            </p>
          )}
          {!files && !loadError && <p className="p-3 text-ink-soft">{t("model.loading")}</p>}
          {files && files.length === 0 && (
            <p className="p-3 text-ink-soft">{active ? t("review.noneYet") : t("review.none")}</p>
          )}
          {files && files.length > 0 && (
            <>
              <ul className="max-h-[32%] shrink-0 overflow-y-auto border-b border-line py-1">
                {files.map((file) => {
                  const slash = file.path.lastIndexOf("/") + 1;
                  return (
                    <li key={file.path}>
                      <button
                        type="button"
                        aria-current={file === current ? "true" : undefined}
                        onClick={() => setPicked(file.path)}
                        className={`flex h-7 w-full cursor-pointer items-center gap-2 px-3 text-left ${
                          file === current ? "bg-accent-wash" : "hover:bg-hover"
                        }`}
                      >
                        <span
                          className={`w-3 shrink-0 font-mono text-mini font-semibold ${MARK_COLOR[file.status]}`}
                          title={t(`review.status.${file.status}`)}
                        >
                          {MARK[file.status]}
                          <span className="sr-only">{t(`review.status.${file.status}`)}</span>
                        </span>
                        <span className="min-w-0 flex-1 truncate font-mono text-small" title={file.path}>
                          <span className="text-ink-faint">{file.path.slice(0, slash)}</span>
                          {file.path.slice(slash)}
                        </span>
                        {!file.binary && <Counts additions={file.additions} deletions={file.deletions} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="min-h-0 flex-1 overflow-auto bg-canvas">{current && <Diff file={current} />}</div>
            </>
          )}
          {files && files.length === 0 && <span className="flex-1" />}

          <footer className="flex shrink-0 flex-col gap-2 border-t border-line p-2.5 text-small empty:hidden">
            {active ? (
              <p className="text-ink-soft">{t("review.whenDone")}</p>
            ) : (
              <ReviewActions task={task} />
            )}
          </footer>
        </>
      )}
    </section>
  );
}
