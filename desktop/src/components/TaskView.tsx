import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { emptyTimeline } from "../state/timeline";
import { isActive } from "../types";
import { Timeline } from "./Timeline";
import { Button, StatusLabel, errorMessage } from "./ui";

const EMPTY = emptyTimeline();

export function TaskView({ taskId }: { taskId: string }) {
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
      <header className="flex items-center gap-4 border-b border-line px-5 py-3 sm:px-8">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        {status && <StatusLabel status={status} className="font-bold" />}
        {task && (
          <>
            <span className="text-ink-soft">{t(`mode.${task.mode}`, task.mode)}</span>
            {task.plan_only || !task.execution_path ? (
              <span className="text-ink-soft">{task.plan_only ? t("task.planOnly") : t("task.noFolder")}</span>
            ) : (
              <span className="min-w-0 truncate font-mono text-sm text-ink-soft" title={task.execution_path}>
                {task.execution_path}
              </span>
            )}
          </>
        )}
        {timeline.totalTokens != null && (
          <span className="text-sm text-ink-soft">
            {t("task.tokens", { count: timeline.totalTokens, formatParams: { count: {} } })}
          </span>
        )}
        </div>
        {active && (
          <Button variant="danger" className="shrink-0" disabled={cancelling} onClick={onCancel}>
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
        className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8"
      >
        <Timeline
          items={timeline.items}
          onReply={status === "waiting_for_user" ? (text) => reply(taskId, text) : undefined}
        />
      </div>
    </div>
  );
}
