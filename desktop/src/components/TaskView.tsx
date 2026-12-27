import { FolderOpen, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isDesktopApp, revealPath } from "../platform";
import { useStore } from "../state/store";
import { currentStatus, isCatchingUp, waitsForPlan } from "../state/tasks";
import { emptyTimeline, type Timeline as TimelineState } from "../state/timeline";
import { isActive, type Task } from "../types";
import { BuildTaskPlan } from "./BuildPlan";
import { adviceOn } from "../state/report";
import { ReviewActions } from "./ReviewPanel";
import { TaskProject } from "./TaskProject";
import { Timeline } from "./Timeline";
import { Button, StatusLabel, errorMessage } from "./ui";

const EMPTY = emptyTimeline();

/** The column the conversation is set in: wide enough for code, narrow enough to read. */
const COLUMN = "mx-auto w-full max-w-[54rem] px-5";

/** Desktop app only: the way to the files a task has put in the user's own folder. */
function RevealFiles({ task, timeline }: { task: Task; timeline: TimelineState }) {
  const { t } = useTranslation();
  // On a branch of its own the files are not in the folder until they are merged.
  const inFolder = task.status === "completed" && task.execution_path && (!task.isolated || task.review === "merged");
  const written = timeline.items.flatMap((item) => (item.kind === "files" ? item.files : []));
  const file = written[written.length - 1];
  if (!isDesktopApp || !inFolder || !file) return null;
  const path = file.path.startsWith("/") ? file.path : `${task.execution_path}/${file.path}`;
  return (
    <div>
      {/* The file may have been moved since: the folder is still there. */}
      <Button onClick={() => void revealPath(path).catch(() => revealPath(task.execution_path!))}>
        <FolderOpen size={13} aria-hidden />
        {t("result.reveal")}
      </Button>
    </div>
  );
}

export function TaskView({ taskId }: { taskId: string }) {
  const { t } = useTranslation();
  const task = useStore((s) => s.tasks.find((x) => x.id === taskId));
  const timeline = useStore((s) => s.timelines[taskId]) ?? EMPTY;
  const streamState = useStore((s) => s.streamStates[taskId]);
  const reply = useStore((s) => s.reply);
  const cancel = useStore((s) => s.cancel);
  const changes = useStore((s) => s.changes[taskId]);
  const loadChanges = useStore((s) => s.loadChanges);
  const openFile = useStore((s) => s.openFile);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");

  const status = currentStatus(task?.status, timeline.status);
  const active = status ? isActive(status) : false;
  // Opening a task that has ended replays its events one by one. Until the
  // last has come the page waits, so the task's past is not shown as if it
  // were happening. A page that was already showing the run is left alone.
  const shown = useRef<string | null>(null);
  const catchingUp = isCatchingUp(task?.status, timeline.status, streamState);
  if (!catchingUp) shown.current = taskId;
  const loading = catchingUp && shown.current !== taskId;

  // While a stage is being written, follow it, but only while the reader is
  // already at the bottom: scrolling up to read is never interrupted.
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (el && active && pinned.current) el.scrollTop = el.scrollHeight;
  }, [timeline, active]);

  // The result page lists what the task's branch changed, panel open or not.
  const onBranch = Boolean(task?.worktree_path);
  const settled = task?.review === "merged" || task?.review === "kept" || task?.review === "discarded";
  useEffect(() => {
    if (onBranch && !active && !settled) void loadChanges(taskId).catch(() => {});
  }, [taskId, onBranch, active, settled, loadChanges]);

  const onCancel = async () => {
    setCancelling(true);
    setError("");
    try {
      await cancel(taskId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* The branch and the changes are in the top bar; this strip is about the run itself. */}
      <header className="shrink-0 border-b border-line">
        <div className={`${COLUMN} flex h-8 items-center gap-3 text-small`}>
          {status && <StatusLabel status={status} text={status === "waiting_for_user" && task && waitsForPlan(task) ? t("status.waiting_plan") : undefined} className="shrink-0 font-medium" />}
          {task && (
            <span className="flex min-w-0 flex-1 items-center gap-3 text-ink-soft">
              <span className="shrink-0">{t(`mode.${task.mode}`, task.mode)}</span>
              {task.plan_only || !task.execution_path ? (
                <span className="truncate">{task.plan_only ? t("task.planOnly") : t("task.noFolder")}</span>
              ) : (
                !task.isolated && (
                  <>
                    <span className="min-w-0 truncate font-mono" title={task.execution_path}>
                      {task.execution_path}
                    </span>
                    <span className="shrink-0 text-warn" title={t("task.notIsolatedHint")}>
                      {t("task.notIsolated")}
                    </span>
                  </>
                )
              )}
            </span>
          )}
          {active && (
            <Button variant="danger" className="ml-auto h-6 shrink-0" disabled={cancelling} onClick={onCancel}>
              <Square size={11} aria-hidden />
              {cancelling ? t("task.cancelling") : t("task.cancel")}
            </Button>
          )}
        </div>
      </header>

      {streamState === "reconnecting" && (
        <p role="status" className="border-b border-wait-line bg-wait-wash py-1.5 text-small text-wait">
          <span className={`${COLUMN} block`}>{t("task.reconnecting")}</span>
        </p>
      )}
      {error && (
        <p role="alert" className="bg-fail-wash py-1.5 text-small text-fail">
          <span className={`${COLUMN} block`}>{error}</span>
        </p>
      )}

      <div
        ref={scroller}
        data-scroll
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className={`${COLUMN} selectable py-5`}>
          {loading ? (
            <p role="status" className="text-ink-soft">{t("model.loading")}</p>
          ) : (
            <>
            {task && <TaskProject task={task} context={timeline.projectContext} />}
            <Timeline
              timeline={timeline.status === status ? timeline : { ...timeline, status: status ?? null }}
              onReply={(content, answers) => reply(taskId, content, answers)}
              // Kept after a merge too: the branch is gone, what it changed is still worth reading.
              changes={changes}
              onOpenFile={onBranch && !settled ? (path) => openFile(taskId, path) : undefined}
              actions={task && !active && (
                <>
                  <ReviewActions
                    task={task}
                    unsafe={timeline.report ? adviceOn(timeline.report, timeline.outcome, timeline.tests, 0).tone === "stop" : undefined}
                  />
                  <RevealFiles task={task} timeline={timeline} />
                </>
              )}
              planActions={task?.project_id && status === "completed" && timeline.stages.includes("planner") && !timeline.stages.includes("executor")
                ? <BuildTaskPlan task={task} project={task.project_id} /> : null}
            />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
