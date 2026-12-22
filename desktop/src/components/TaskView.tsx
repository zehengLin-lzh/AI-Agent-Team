import { Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { emptyTimeline } from "../state/timeline";
import { isActive } from "../types";
import { ReplyBar } from "./ReplyBar";
import { Timeline } from "./Timeline";
import { Button, StatusLabel, errorMessage } from "./ui";

const EMPTY = emptyTimeline();

/** The column the conversation is set in: wide enough for code, narrow enough to read. */
const COLUMN = "mx-auto w-full max-w-[54rem] px-5";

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
      {/* The branch and the changes are in the top bar; this strip is about the run itself. */}
      <header className="shrink-0 border-b border-line">
        <div className={`${COLUMN} flex h-8 items-center gap-3 text-small`}>
          {status && <StatusLabel status={status} className="shrink-0 font-medium" />}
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
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className={`${COLUMN} selectable py-5`}>
          <Timeline items={timeline.items} waiting={status === "waiting_for_user"} />
        </div>
      </div>

      {status === "waiting_for_user" && (
        <div className={`${COLUMN} shrink-0 pb-4`}>
          <ReplyBar
            key={question?.id}
            asker={asker?.kind === "agent" ? asker.name : undefined}
            onReply={(text) => reply(taskId, text)}
          />
        </div>
      )}
    </div>
  );
}
