import { ChevronDown, ChevronRight, MessageCircle, MessagesSquare } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RulePatch } from "../api/client";
import { useStore } from "../state/store";
import type { ProjectContext, Rule, Task } from "../types";
import { Problem, useLoaded } from "./pageParts";
import { ProposedRule, RuleText, useStageNames } from "./RulesPage";
import { Button, chipClass } from "./ui";

/** "Used 4 project rules": which ones, which stages got them, and how many were left out. */
function UsedRules({ context, projectId }: { context: ProjectContext; projectId: string | null }) {
  const { t } = useTranslation();
  const body = useId();
  const stageNames = useStageNames();
  const openProject = useStore((s) => s.openProject);
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  const unused = Math.max(0, context.available - context.rules.length);

  return (
    <div className="mb-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? body : undefined}
          onClick={() => setOpen(!open)}
          className={`${chipClass} cursor-pointer hover:bg-hover aria-expanded:border-accent aria-expanded:bg-accent-wash aria-expanded:text-ink`}
        >
          {t("taskRules.used", { count: context.rules.length })}
          <Chevron size={12} aria-hidden className="shrink-0" />
        </button>
        {context.brief && <span className={chipClass}>{t("taskRules.brief")}</span>}
      </div>
      {open && (
        <div id={body} className="mt-2 rounded-lg border border-line-strong shadow-pop">
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-small font-semibold text-ink-soft">
            <span className="mr-auto">{t("taskRules.title")}</span>
            {projectId && (
              <button type="button" onClick={() => openProject(projectId, "rules")} className="cursor-pointer font-medium text-accent hover:underline">
                {t("taskRules.seeAll", { count: context.available })}
              </button>
            )}
          </div>
          <ul>
            {context.rules.map((rule) => (
              <li key={rule.id} className="flex flex-wrap items-baseline gap-x-3 border-t border-line px-3 py-1.5">
                <span className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]"><RuleText text={rule.text} origin={rule.origin} /></span>
                <span className="shrink-0 text-small text-ink-soft">{stageNames(rule.stages)}</span>
              </li>
            ))}
          </ul>
          {unused > 0 && (
            <p className="border-t border-line px-3 py-2 text-small text-ink-soft">{t("taskRules.unused", { count: unused })}</p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * What the discussion agreed on, offered as rules for the whole project.
 * They are asked about here, on the task that carries the plan out, because
 * this is where the user next looks.
 */
function AgreedRules({ projectId, discussionId }: { projectId: string; discussionId: string }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const refreshProject = useStore((s) => s.refreshProject);
  const loaded = useLoaded(`${projectId}:${discussionId}`, () => api!.rules(projectId));
  const [error, setError] = useState<unknown>(null);
  const [touched, setTouched] = useState(false);

  const mine = (loaded.value ?? []).filter(
    (rule) => rule.origin === "discussion" && rule.status === "proposed" && rule.discussion_id === discussionId,
  );
  const change = async (act: () => Promise<Rule[]>) => {
    setError(null);
    try {
      loaded.set(await act());
      setTouched(true);
      void refreshProject(projectId);
    } catch (failure) {
      setError(failure);
    }
  };
  const patch = (rule: Rule, body: RulePatch) =>
    change(async () => {
      const fresh = await api!.patchRule(projectId, rule.id, body);
      return (loaded.value ?? []).map((r) => (r.id === fresh.id ? fresh : r));
    });

  if (mine.length === 0) {
    // Once the last one is answered, say where the accepted ones went; before that, nothing to ask.
    return touched ? <p role="status" className="mb-3 text-small text-ink-soft">{t("taskRules.agreedDone")}</p> : null;
  }
  return (
    <section aria-label={t("taskRules.agreed")} className="mb-3 rounded-lg border border-dashed border-line-strong">
      <header className="flex flex-wrap items-center gap-2 px-3 py-2">
        <h2 className="mr-auto font-semibold">{t("taskRules.agreed")}</h2>
        {mine.length > 1 && (
          <Button
            className="h-6"
            onClick={() =>
              void change(async () => {
                await api!.acceptAllRules(projectId, discussionId);
                return api!.rules(projectId);
              })
            }
          >
            {t("rules.acceptAll")}
          </Button>
        )}
      </header>
      <ul>
        {mine.map((rule) => (
          <ProposedRule key={rule.id} rule={rule} compact onPatch={(body) => patch(rule, body)} />
        ))}
      </ul>
      {error != null && <div className="px-3 pb-2"><Problem error={error} /></div>}
      <p className="border-t border-line px-3 py-2 text-small text-ink-soft">{t("taskRules.agreedHint")}</p>
    </section>
  );
}

/** What ties a task to its project: the discussion it came from, the rules it carried, the rules it proposes. */
export function TaskProject({ task, context }: { task: Task; context: ProjectContext | null }) {
  const { t } = useTranslation();
  const discussion = useStore((s) => s.discussions.find((d) => d.id === task.discussion_id));
  const openDiscussion = useStore((s) => s.openDiscussion);
  const projectId = task.project_id ?? null;
  // A chat belongs to no project; the task it led to still says where it came from.
  const Icon = discussion?.project_id === null ? MessageCircle : MessagesSquare;

  return (
    <>
      {task.discussion_id &&
        (discussion ? (
          <button
            type="button"
            onClick={() => openDiscussion(discussion.id)}
            className="mb-2 inline-flex max-w-full cursor-pointer items-center gap-1.5 text-small text-accent hover:underline"
          >
            <Icon size={13} aria-hidden className="shrink-0" />
            <span className="truncate">
              {t(discussion.project_id === null ? "taskRules.fromChat" : "taskRules.fromDiscussion", { title: discussion.title })}
            </span>
          </button>
        ) : (
          // Deleted since: there is nothing to open, so it is said and not linked.
          <p data-from-deleted className="mb-2 flex max-w-full items-center gap-1.5 text-small text-ink-faint">
            <MessagesSquare size={13} aria-hidden className="shrink-0" />
            <span className="truncate">{t("taskRules.fromDeleted")}</span>
          </p>
        ))}
      {context && context.rules.length > 0 && <UsedRules context={context} projectId={projectId} />}
      {task.discussion_id && projectId && <AgreedRules projectId={projectId} discussionId={task.discussion_id} />}
    </>
  );
}
