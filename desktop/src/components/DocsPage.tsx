import { Check, Circle } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import type { AnalysisState, DocDiagram, DocGroup, DocSection, Project, ProjectDocs } from "../types";
import { analysisRunning } from "../types";
import { Mermaid } from "./Mermaid";
import { COLUMN, FilterChip, PageHead, Problem, relativeTime, useLoaded } from "./pageParts";
import { Prose } from "./Timeline";
import { Button, chipClass, FailureReason } from "./ui";

const GROUPS: readonly DocGroup[] = ["onboarding", "architecture", "context"];

/** One line of the first-minute list: done, under way, or still to come. */
function Step({ state, title, hint }: { state: "done" | "now" | "todo"; title: ReactNode; hint: ReactNode }) {
  return (
    <li data-state={state} className="flex gap-2.5">
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
        {state === "done" ? (
          <Check size={14} aria-hidden className="text-done" />
        ) : state === "now" ? (
          <span aria-hidden className="breathe inline-block size-2 rounded-full bg-run" />
        ) : (
          <Circle size={11} aria-hidden className="text-ink-faint" />
        )}
      </span>
      <span className="min-w-0">
        <span className={`block ${state === "now" ? "font-medium" : state === "todo" ? "text-ink-soft" : ""}`}>{title}</span>
        <span className="block text-small text-ink-soft">{hint}</span>
      </span>
    </li>
  );
}

/**
 * What is happening while Carma Doc reads a project. The rules read from
 * the repository's own files are in force from the first second; the docs
 * and the suggested rules come later, and nothing waits for them.
 */
function Progress({ project, analysis }: { project: Project; analysis: AnalysisState }) {
  const { t } = useTranslation();
  const writing = analysis.status === "running";
  const part = analysis.total > 0 ? Math.min(1, analysis.step / analysis.total) : 0;
  return (
    <section aria-label={t("docs.progress.title")} className="rounded-lg border border-line bg-surface p-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <span aria-hidden className="breathe inline-block size-2 rounded-full bg-run" />
        {t("docs.progress.title")}
      </h2>
      <ol className="mt-3 flex flex-col gap-2.5">
        <Step state="done" title={t("docs.progress.repo")} hint={t("docs.progress.repoHint")} />
        <Step
          state="done"
          // Only what was read from configuration files is meant here; an older backend counts every rule in force.
          title={t("docs.progress.extracted", { count: project.counts.rules_extracted ?? project.counts.rules_active })}
          hint={t("docs.progress.extractedHint")}
        />
        <Step
          state="now"
          title={
            writing && analysis.total > 0
              ? t("docs.progress.writingAt", { step: analysis.step, total: analysis.total })
              : t(writing ? "docs.progress.writing" : "docs.progress.queued")
          }
          hint={analysis.message || t("docs.progress.writingHint")}
        />
        <Step state="todo" title={t("docs.progress.suggest")} hint={t("docs.progress.suggestHint")} />
      </ol>
      <div
        role="progressbar"
        aria-label={t("docs.progress.title")}
        aria-valuemin={0}
        aria-valuemax={analysis.total || 1}
        aria-valuenow={analysis.step}
        className="mt-3 h-1 overflow-hidden rounded-full bg-line"
      >
        <div className="h-full rounded-full bg-run transition-[width]" style={{ width: `${Math.round(part * 100)}%` }} />
      </div>
      <p className="mt-3 text-small text-ink-soft">{t("docs.progress.noWait")}</p>
    </section>
  );
}

/** Something to read in a group: a diagram, or a written section. */
type Piece = { key: string; title: string; diagram?: DocDiagram; section?: DocSection };

function piecesOf(docs: ProjectDocs, group: DocGroup): Piece[] {
  return [
    // The diagrams are what the architecture is opened for, so they come first.
    ...(group === "architecture" ? docs.diagrams.map((d) => ({ key: `diagram:${d.key}`, title: d.title, diagram: d })) : []),
    ...docs.sections.filter((s) => s.group === group).map((s) => ({ key: `section:${s.key}`, title: s.title, section: s })),
  ];
}

/** The docs themselves: a tab per group, then the group's diagrams and sections one at a time. */
function Reader({ docs }: { docs: ProjectDocs }) {
  const { t } = useTranslation();
  const groups = GROUPS.filter((group) => piecesOf(docs, group).length > 0);
  const [group, setGroup] = useState<DocGroup>(groups[0]);
  const [picked, setPicked] = useState<string | null>(null);
  const current = groups.includes(group) ? group : groups[0];
  const pieces = current ? piecesOf(docs, current) : [];
  const piece = pieces.find((p) => p.key === picked) ?? pieces[0];

  if (!current || !piece) return <p className="text-ink-soft">{t("docs.empty")}</p>;
  return (
    <>
      <div role="tablist" aria-label={t("docs.groups")} className="flex gap-1 border-b border-line">
        {groups.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={name === current}
            onClick={() => {
              setGroup(name);
              setPicked(null);
            }}
            className="-mb-px cursor-pointer border-b-2 border-transparent px-2.5 py-1.5 text-ink-soft hover:text-ink aria-selected:border-accent aria-selected:font-medium aria-selected:text-ink"
          >
            {t(`docs.group.${name}`)}
          </button>
        ))}
      </div>

      <div role="tabpanel" aria-label={t(`docs.group.${current}`)} className="pt-3">
        {pieces.length > 1 && (
          <div role="group" aria-label={t("docs.sections")} className="mb-3 flex flex-wrap gap-1.5">
            {pieces.map((p) => (
              <FilterChip key={p.key} pressed={p.key === piece.key} onClick={() => setPicked(p.key)}>
                {p.title}
              </FilterChip>
            ))}
          </div>
        )}
        {docs.warnings.length > 0 && (
          <details className="mb-3 rounded-md border border-wait-line bg-wait-wash px-3 py-2 text-wait">
            <summary className="cursor-pointer font-medium">{t("docs.warnings", { count: docs.warnings.length })}</summary>
            <ul className="mt-1.5 list-disc pl-5 text-small">
              {docs.warnings.map((warning, i) => (
                <li key={i} className="break-words">{warning}</li>
              ))}
            </ul>
          </details>
        )}
        <article className="selectable">
          {piece.diagram ? (
            <Mermaid key={piece.key} source={piece.diagram.mermaid} title={piece.diagram.title} />
          ) : (
            <Prose plain text={piece.section?.markdown ?? ""} />
          )}
        </article>
        {docs.sources.length > 0 && (
          <p className="mt-4 border-t border-line pt-2 text-small text-ink-soft" title={docs.sources.join("\n")}>
            {t("docs.sources", { count: docs.sources.length })}{" "}
            <span className="break-words font-mono">{docs.sources.slice(0, 4).join(" · ")}</span>
            {docs.sources.length > 4 && ` ${t("docs.andMore")}`}
          </p>
        )}
      </div>
    </>
  );
}

/** What Carma Doc wrote about a project, or how far it has got, or the way to start it. */
export function DocsPage({ project }: { project: Project }) {
  const { t, i18n } = useTranslation();
  const api = useStore((s) => s.api);
  const analyze = useStore((s) => s.analyze);
  const { analysis } = project;
  // Read again whenever the analysis changes state: when it ends, there is something new to read.
  const loaded = useLoaded(`${project.id}:${analysis.status}:${analysis.finished_at ?? ""}`, () => api!.projectDocs(project.id));
  const [starting, setStarting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setConfirming(false), [analysis.status]);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await analyze(project.id);
      setConfirming(false);
    } catch (failure) {
      setError(failure);
    } finally {
      setStarting(false);
    }
  };

  const docs = loaded.value;
  const written = docs !== undefined && docs.version > 0;
  const running = analysisRunning(analysis);
  const broke = analysis.status === "failed" || analysis.status === "interrupted";

  return (
    <div className={`${COLUMN} pb-8`}>
      <PageHead title={t("docs.title", { project: project.name })} hint={t("docs.hint")}>
        {written && !running && (
          <>
            <span className={chipClass}>
              v{docs.version}
              {analysis.commit && (
                <>
                  {" · "}
                  <span className="font-mono">{analysis.commit.slice(0, 7)}</span>
                </>
              )}
              {docs.generated_at && ` · ${relativeTime(docs.generated_at, i18n.language)}`}
            </span>
            {project.stale && <span className={`${chipClass} border-wait-line bg-wait-wash text-wait`}>{t("docs.stale")}</span>}
            {!confirming && <Button onClick={() => setConfirming(true)}>{t("docs.regenerate")}</Button>}
          </>
        )}
      </PageHead>

      <div className="flex flex-col gap-3">
        {confirming && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-line bg-surface px-3 py-2">
            <span className="min-w-0 flex-1 basis-56 text-ink-soft">{t("docs.regenerateAsk")}</span>
            <span className="flex shrink-0 gap-2">
              <Button variant="primary" disabled={starting} onClick={() => void start()}>{t("docs.regenerateYes")}</Button>
              <Button onClick={() => setConfirming(false)}>{t("docs.regenerateNo")}</Button>
            </span>
          </p>
        )}
        {error != null && <Problem error={error} />}
        {loaded.error != null && <Problem error={loaded.error} onRetry={loaded.reload} />}

        {running && <Progress project={project} analysis={analysis} />}

        {broke && (
          <div role="alert" className="rounded-lg border border-fail/40 bg-fail-wash p-4">
            <h2 className="font-semibold text-fail">{t(`docs.${analysis.status}`)}</h2>
            {analysis.error && <div className="mt-1 break-words text-small text-fail"><FailureReason text={analysis.error} /></div>}
            <p className="mt-1 text-small text-ink-soft">{t("docs.brokeHint")}</p>
            <Button className="mt-3" disabled={starting} onClick={() => void start()}>{t("docs.retry")}</Button>
          </div>
        )}

        {docs === undefined && loaded.error == null && !running && <p role="status" className="text-ink-soft">{t("model.loading")}</p>}

        {docs !== undefined && !written && !running && !broke && (
          <div className="rounded-lg border border-dashed border-line-strong px-4 py-6 text-center">
            <p className="text-ink-soft">{t("docs.none")}</p>
            <p className="mx-auto mt-1 max-w-[56ch] text-small text-ink-soft">{t("docs.noneHint")}</p>
            <Button variant="primary" className="mt-3" disabled={starting} onClick={() => void start()}>{t("docs.start")}</Button>
          </div>
        )}

        {written && (
          <div>
            {(running || broke) && <p className="mb-2 text-small text-ink-soft">{t("docs.older")}</p>}
            <Reader key={docs.version} docs={docs} />
          </div>
        )}
      </div>
    </div>
  );
}
