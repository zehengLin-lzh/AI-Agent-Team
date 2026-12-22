import { GitBranch, PanelRight, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { emptyTimeline } from "../state/timeline";
import { isActive } from "../types";
import { ReplyBar } from "./ReplyBar";
import { Timeline } from "./Timeline";
import { Button, StatusLabel, errorMessage } from "./ui";

const EMPTY = emptyTimeline();

export interface ReviewToggle {
  shown: boolean;
  toggle: () => void;
}

export function TaskView({ taskId, review }: { taskId: string; review?: ReviewToggle }) {
  const { t } = useTranslation();
  const task = useStore((s) => s.tasks.find((x) => x.id === taskId));
  const timeline = useStore((s) => s.timelines[taskId]) ?? EMPTY;
  const streamState = useStore((s) => s.streamStates[taskId]);
  const reply = useStore((s) => s.reply);
  const cancel = useStore((s) => s.cancel);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");

  // Follow new output only while the reader is already at the bottom, so
  // scrolling up to read is never interrupted.
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [timeline]);
  useEffect(() => {
    pinned.current = true;
  }, [taskId]);

  // The stream is the freshest source of status; the polled list fills in before it connects.
  const status = timeline.status ?? task?.status;
  const active = status ? isActive(status) : false;

  const question = timeline.items.findLast((i) => i.kind === "question" && i.answer === undefined);
  const asker =
    question?.kind === "question"
      ? timeline.items.findLast((i) => i.kind === "agent" && i.agent === question.agent)
      : undefined;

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
      <header className="flex min-h-10 shrink-0 items-center gap-3 border-b border-line px-5 py-1.5 sm:px-8">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-0.5">
          {status && <StatusLabel status={status} className="font-bold" />}
          {task && (
            <>
              <span className="text-ink-soft">{t(`mode.${task.mode}`, task.mode)}</span>
              {task.plan_only || !task.execution_path ? (
                <span className="text-ink-soft">{task.plan_only ? t("task.planOnly") : t("task.noFolder")}</span>
              ) : task.isolated ? (
                task.branch && (
                  <span className="inline-flex min-w-0 items-center gap-1 text-ink-soft" title={task.execution_path}>
                    <GitBranch size={13} aria-hidden className="shrink-0" />
                    <span className="truncate font-mono text-[13px]">{task.branch}</span>
                  </span>
                )
              ) : (
                <>
                  <span className="min-w-0 truncate font-mono text-[13px] text-ink-soft" title={task.execution_path}>
                    {task.execution_path}
                  </span>
                  <span className="text-run" title={t("task.notIsolatedHint")}>
                    {t("task.notIsolated")}
                  </span>
                </>
              )}
            </>
          )}
        </div>
        {review && (
          <Button aria-pressed={review.shown} className="shrink-0 py-1" onClick={review.toggle}>
            <PanelRight size={15} aria-hidden />
            {t("review.title")}
            {task && task.review === "pending" && <span className="text-accent">{task.review_files}</span>}
          </Button>
        )}
        {active && (
          <Button variant="danger" className="shrink-0 py-1" disabled={cancelling} onClick={onCancel}>
            <Square size={13} aria-hidden />
            {cancelling ? t("task.cancelling") : t("task.cancel")}
          </Button>
        )}
      </header>

      {streamState === "reconnecting" && (
        <p role="status" className="bg-wait-wash px-5 py-2 text-wait sm:px-8">
          {t("task.reconnecting")}
        </p>
      )}
      {error && (
        <p role="alert" className="bg-fail-wash px-5 py-2 text-fail sm:px-8">
          {error}
        </p>
      )}

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-8"
      >
        <Timeline items={timeline.items} waiting={status === "waiting_for_user"} />
      </div>

      {status === "waiting_for_user" && (
        <ReplyBar
          key={question?.id}
          asker={asker?.kind === "agent" ? asker.name : undefined}
          onReply={(text) => reply(taskId, text)}
        />
      )}
    </div>
  );
}
