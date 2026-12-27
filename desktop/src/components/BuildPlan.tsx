import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import type { ArtifactSummary, Task } from "../types";
import { Problem, useLoaded } from "./pageParts";
import { Button } from "./ui";

/** Whether there is something to do with a plan here: build it, or go to what was built. */
export const hasWayOn = (plan: ArtifactSummary) => plan.kind === "plan" && Boolean(plan.buildable || plan.built_by);

/** Have a kept plan built: a new task that takes the plan as it stands. Once built, the way on is to that task. */
export function BuildPlan({ plan }: { plan: ArtifactSummary }) {
  const { t } = useTranslation();
  const buildPlan = useStore((s) => s.buildPlan);
  const project = useStore((s) => s.projects.find((p) => p.id === plan.project_id));
  const select = useStore((s) => s.select);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const build = async () => {
    setBusy(true);
    setError(null);
    try {
      await buildPlan(plan.project_id, plan.id);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (plan.built_by) {
    return <div><Button variant="primary" onClick={() => select(plan.built_by!)}>{t("discussion.plan.openTask")}</Button></div>;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button variant="primary" disabled={busy} onClick={() => void build()}>
          {t(busy ? "discussion.plan.implementing" : "discussion.plan.implement")}
        </Button>
        <p className="min-w-0 flex-1 basis-56 text-small text-ink-soft">
          {t(project && !project.is_repo ? "plan.buildLaterPlain" : "plan.buildLater")}
        </p>
      </div>
      {error != null && <Problem error={error} />}
    </div>
  );
}

/**
 * A project's artifacts, read again when what can be done with its plans may
 * have changed: an artifact was added (a run keeps its plan just after it
 * ends), or a task's work was finished, accepted or thrown away. What was read
 * before stays in view meanwhile.
 */
export function useArtifacts(project: string) {
  const api = useStore((s) => s.api);
  const count = useStore((s) => s.projects.find((p) => p.id === project)?.counts.artifacts ?? 0);
  const work = useStore((s) => s.tasks.filter((t) => t.project_id === project).map((t) => `${t.id}${t.status}${t.review}`).join());
  const loaded = useLoaded(project, () => api!.artifacts(project));
  const state = `${count}:${work}`;
  const read = useRef(state);
  useEffect(() => {
    if (read.current === state) return;
    read.current = state;
    loaded.reload();
    // Only the state decides; `reload` is a fresh closure each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
  return loaded;
}

/** The same, on the page of the task that stopped at its plan. */
export function BuildTaskPlan({ task, project }: { task: Task; project: string }) {
  const plan = useArtifacts(project).value?.find((a) => a.task_id === task.id && hasWayOn(a));
  return plan ? <BuildPlan plan={plan} /> : null;
}
