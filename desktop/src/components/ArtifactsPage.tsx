import { useState } from "react";
import { useTranslation } from "react-i18next";
import { readableText } from "../state/sections";
import { useStore } from "../state/store";
import type { ArtifactKind, ArtifactSummary, Project } from "../types";
import { COLUMN, FilterChip, PageHead, Problem, relativeTime, useLoaded } from "./pageParts";
import { Prose } from "./Timeline";
import { Button } from "./ui";

const KINDS: readonly ArtifactKind[] = ["plan", "answer", "document", "query"];

/** One artifact, read in full: fetched when it is picked, since the list carries no content. */
function Reader({ project, summary }: { project: Project; summary: ArtifactSummary }) {
  const { t, i18n } = useTranslation();
  const api = useStore((s) => s.api);
  const select = useStore((s) => s.select);
  const hasTask = useStore((s) => Boolean(summary.task_id && s.tasks.some((task) => task.id === summary.task_id)));
  const loaded = useLoaded(`${project.id}:${summary.id}`, () => api!.artifact(project.id, summary.id));
  const [copied, setCopied] = useState(false);
  const artifact = loaded.value;
  // A plan or an answer is what an agent of the team wrote: read here as on its
  // task's page, without what it wrote for the next stage and with its fixed
  // labels in the reader's language. A document or a query is a file's content
  // and stays as it was written.
  const said = artifact && (artifact.kind === "plan" || artifact.kind === "answer");
  const text = artifact ? (said ? readableText(artifact.content, i18n.language) : artifact.content) : "";

  const copy = async () => {
    if (!artifact) return;
    try {
      // What is copied is what is read.
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* no clipboard here: the text can still be selected */
    }
  };

  return (
    <article aria-label={summary.title} className="min-w-0">
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-line pb-2">
        <div className="min-w-0 flex-1 basis-48">
          <h2 className="font-semibold [overflow-wrap:anywhere]">{summary.title}</h2>
          <p className="text-small text-ink-soft">
            {t(`artifacts.kind.${summary.kind}`)} · {t("artifacts.by", { agent: summary.agent })}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {hasTask && <Button onClick={() => select(summary.task_id)}>{t("artifacts.openTask")}</Button>}
          <Button disabled={!artifact} onClick={() => void copy()}>{t(copied ? "artifacts.copied" : "artifacts.copy")}</Button>
        </div>
      </header>
      <div className="selectable pt-3">
        {loaded.error != null ? (
          <Problem error={loaded.error} onRetry={loaded.reload} />
        ) : !artifact ? (
          <p role="status" className="text-ink-soft">{t("model.loading")}</p>
        ) : artifact.kind === "query" ? (
          // A query is code, not prose.
          <pre className="overflow-x-auto rounded-md border border-line bg-code p-3 font-mono text-small leading-relaxed">{artifact.content}</pre>
        ) : (
          <Prose plain={!said} text={text} />
        )}
      </div>
    </article>
  );
}

/** What a project's tasks wrote that is not code: plans, answers, documents, queries. */
export function ArtifactsPage({ project }: { project: Project }) {
  const { t, i18n } = useTranslation();
  const api = useStore((s) => s.api);
  // The count moves when a task leaves something: that is when the list is read again.
  const loaded = useLoaded(`${project.id}:${project.counts.artifacts}`, () => api!.artifacts(project.id));
  const [kind, setKind] = useState<ArtifactKind | "all">("all");
  const [picked, setPicked] = useState<string | null>(null);

  const all = loaded.value ?? [];
  const shown = all.filter((a) => kind === "all" || a.kind === kind);
  const current = shown.find((a) => a.id === picked) ?? shown[0];

  return (
    <div className={`${COLUMN} @container pb-8`}>
      <PageHead title={t("artifacts.title", { project: project.name })} hint={t("artifacts.hint")} />

      <div role="group" aria-label={t("artifacts.filter")} className="flex flex-wrap gap-1.5">
        <FilterChip pressed={kind === "all"} onClick={() => setKind("all")}>{t("artifacts.all")} {all.length}</FilterChip>
        {KINDS.map((name) => {
          const count = all.filter((a) => a.kind === name).length;
          return count > 0 && (
            <FilterChip key={name} pressed={kind === name} onClick={() => setKind(name)}>
              {t(`artifacts.kind.${name}`)} {count}
            </FilterChip>
          );
        })}
      </div>

      {loaded.error != null && <div className="mt-3"><Problem error={loaded.error} onRetry={loaded.reload} /></div>}
      {loaded.value === undefined && loaded.error == null && <p role="status" className="mt-4 text-ink-soft">{t("model.loading")}</p>}
      {loaded.value !== undefined && all.length === 0 && (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-ink-soft">{t("artifacts.none")}</p>
      )}

      {current && (
        // Side by side when the page has the room; the list above the reader when it does not.
        <div className="mt-3 flex flex-col gap-4 @2xl:flex-row">
          <ul aria-label={t("artifacts.list")} className="max-h-56 shrink-0 overflow-y-auto rounded-lg border border-line @2xl:max-h-none @2xl:w-64 @2xl:self-start">
            {shown.map((a) => (
              <li key={a.id} className="border-t border-line first:border-t-0">
                <button
                  type="button"
                  aria-current={a.id === current.id ? "true" : undefined}
                  onClick={() => setPicked(a.id)}
                  className={`block w-full cursor-pointer px-3 py-2 text-left ${
                    a.id === current.id ? "bg-accent-wash shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-hover"
                  }`}
                >
                  <span className={`block truncate ${a.id === current.id ? "font-medium" : ""}`}>{a.title}</span>
                  <span className="mt-0.5 flex justify-between gap-2 text-small text-ink-soft">
                    <span className="truncate">{t(`artifacts.kind.${a.kind}`)} · {t("artifacts.by", { agent: a.agent })}</span>
                    <span className="shrink-0 text-ink-faint">{relativeTime(a.created_at, i18n.language)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0 flex-1">
            <Reader key={current.id} project={project} summary={current} />
          </div>
        </div>
      )}
    </div>
  );
}
