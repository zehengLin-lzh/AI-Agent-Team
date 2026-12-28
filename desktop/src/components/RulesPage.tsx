import { ChevronDown, ChevronRight, Pencil, Trash2 } from "lucide-react";
import { Fragment, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { RulePatch } from "../api/client";
import { localRule } from "../state/labels";
import { useStore } from "../state/store";
import type { Project, Rule, RuleOrigin } from "../types";
import { analysisRunning } from "../types";
import { COLUMN, FilterChip, PageHead, Problem, useLoaded } from "./pageParts";
import { Button, IconButton, chipClass, fieldClass } from "./ui";

/**
 * Rule text with its `code` spans set as code: a rule is one line, so not a whole markdown block.
 * A rule the app read from configuration files is worded by the app, so it is said in the reader's language.
 */
export function RuleText({ text, origin }: { text: string; origin?: string }) {
  const { i18n } = useTranslation();
  const said = origin === "extracted" ? localRule(text, i18n.language) : text;
  return (
    <>
      {said.split(/(`[^`]+`)/).map((part, i) =>
        part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
          <code key={i} className="rounded bg-code px-1 py-px font-mono text-[0.88em]">{part.slice(1, -1)}</code>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

/** "plan · build", or "everyone" when a rule is not kept to some stages. */
export function useStageNames() {
  const { t } = useTranslation();
  return (stages: string[]) =>
    stages.length ? stages.map((stage) => t(`rules.stage.${stage}`, stage)).join(t("rules.stageJoin")) : t("rules.stage.all");
}

const splitPaths = (text: string) => text.split(/[,\n]/).map((p) => p.trim()).filter(Boolean);

/** The text and the paths of a rule, to write a new one or to change a suggestion before taking it. */
function RuleForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: { text: string; paths: string[] };
  submitLabel: string;
  onSubmit: (rule: { text: string; paths: string[] }) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(initial?.text ?? "");
  const [paths, setPaths] = useState(initial?.paths.join(", ") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ text: text.trim(), paths: splitPaths(paths) });
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-lg border border-line-strong bg-surface p-3">
      <label className="flex flex-col gap-1">
        <span className="text-small font-medium">{t("rules.form.text")}</span>
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("rules.form.textPlaceholder")}
          className={fieldClass}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-small font-medium">{t("rules.form.paths")}</span>
        <input
          value={paths}
          onChange={(e) => setPaths(e.target.value)}
          spellCheck={false}
          placeholder="desktop/**, src/**/*.py"
          className={`${fieldClass} font-mono text-small`}
        />
        <span className="text-small text-ink-soft">{t("rules.form.pathsHint")}</span>
      </label>
      {error != null && <Problem error={error} />}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!text.trim() || busy}>{submitLabel}</Button>
        <Button onClick={onCancel} disabled={busy}>{t("rules.form.cancel")}</Button>
      </div>
    </form>
  );
}

/** Whether a rule is given to agents: a switch, since off is not the same as gone. */
function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      onClick={() => onChange(!on)}
      className={`relative h-4 w-7 shrink-0 cursor-pointer rounded-full transition-colors ${on ? "bg-accent-solid" : "bg-line-strong"}`}
    >
      <span className={`absolute top-0.5 size-3 rounded-full bg-accent-ink transition-[left] ${on ? "left-3.5" : "left-0.5"}`} />
    </button>
  );
}

function Scope({ paths }: { paths: string[] }) {
  const { t } = useTranslation();
  return (
    <span className={`${chipClass} max-w-[14rem] font-mono`} title={paths.join("\n") || undefined}>
      <span className="truncate">{paths.length === 0 ? t("rules.always") : paths.length === 1 ? paths[0] : t("rules.paths", { count: paths.length })}</span>
    </span>
  );
}

/**
 * A rule in force (or switched off): its text, where it applies, where it came from, how often it was used.
 * One the user wrote can be changed, and deleted; deleting is asked about once, in the row's place.
 */
function ActiveRule({
  rule,
  onPatch,
  onEdit,
  onDelete,
}: {
  rule: Rule;
  onPatch: (patch: RulePatch) => void;
  onEdit?: (changed: { text: string; paths: string[] }) => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const off = rule.status === "off";

  if (asking && onDelete) {
    return (
      <li
        data-rule={rule.id}
        data-confirm
        className="border-t border-line bg-hover px-3 py-2 first:border-t-0"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) setAsking(false);
        }}
      >
        <p className="[overflow-wrap:anywhere]">{t("rules.deleteAsk", { text: rule.text })}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              // On failure the page says why; the question goes away either way.
              void onDelete().finally(() => {
                setBusy(false);
                setAsking(false);
              });
            }}
          >
            {t("discussion.delete")}
          </Button>
          {/* Focus lands on the way out, so a second Enter does not delete. */}
          <Button autoFocus disabled={busy} onClick={() => setAsking(false)}>{t("discussion.keep")}</Button>
        </div>
      </li>
    );
  }
  if (editing && onEdit) {
    return (
      <li data-rule={rule.id} className="border-t border-line px-3 py-2 first:border-t-0">
        <RuleForm
          initial={{ text: rule.text, paths: rule.paths }}
          submitLabel={t("rules.save")}
          onSubmit={async (changed) => {
            await onEdit(changed);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      </li>
    );
  }
  return (
    <li data-rule={rule.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2 first:border-t-0">
      <span className={`min-w-0 flex-1 basis-64 [overflow-wrap:anywhere] ${off ? "text-ink-faint line-through" : ""}`}>
        <RuleText text={rule.text} origin={rule.origin} />
      </span>
      <Scope paths={rule.paths} />
      {rule.evidence.length > 0 && (
        <span className="max-w-[12rem] truncate font-mono text-small text-ink-faint" title={rule.evidence.join("\n")}>
          {rule.evidence.length === 1 ? rule.evidence[0] : t("rules.files", { count: rule.evidence.length })}
        </span>
      )}
      {rule.used_by > 0 && <span className="shrink-0 text-small text-ink-faint">{t("rules.usedBy", { count: rule.used_by })}</span>}
      {rule.origin !== "repo" && (
        <Switch on={!off} label={t(off ? "rules.switchOn" : "rules.switchOff")} onChange={(on) => onPatch({ status: on ? "active" : "off" })} />
      )}
      {onEdit && (
        <IconButton label={t("rules.edit")} onClick={() => setEditing(true)} className="size-6">
          <Pencil size={13} aria-hidden />
        </IconButton>
      )}
      {onDelete && (
        <IconButton label={t("rules.delete")} onClick={() => setAsking(true)} className="size-6">
          <Trash2 size={13} aria-hidden />
        </IconButton>
      )}
    </li>
  );
}

/** A suggestion that was dismissed: it is not offered again by itself, but it can be brought back. */
function IgnoredRule({ rule, onRestore }: { rule: Rule; onRestore: () => void }) {
  const { t } = useTranslation();
  return (
    <li data-rule={rule.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2 first:border-t-0">
      <span className="min-w-0 flex-1 basis-64 text-ink-soft [overflow-wrap:anywhere]"><RuleText text={rule.text} origin={rule.origin} /></span>
      <Scope paths={rule.paths} />
      <Button className="h-6" onClick={onRestore}>{t("rules.restore")}</Button>
    </li>
  );
}

/** A suggestion: not given to agents until it is accepted; unfolds to show what it rests on. */
export function ProposedRule({
  rule,
  onPatch,
  onEdit,
  compact = false,
}: {
  rule: Rule;
  onPatch: (patch: RulePatch) => Promise<void>;
  /** As `onPatch`, but a refusal is thrown: the edit form shows it itself. */
  onEdit?: (patch: RulePatch) => Promise<void>;
  /** On a task's page: no evidence to unfold, no editing. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const body = useId();
  const stageNames = useStageNames();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  const hasMore = Boolean(rule.detail || rule.evidence.length || rule.check);

  return (
    <li data-rule={rule.id} className="border-t border-line px-3 py-2 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="shrink-0 rounded-full border border-wait-line bg-wait-wash px-1.5 text-mini font-medium text-wait">{t("rules.suggestion")}</span>
        {compact || !hasMore ? (
          <span className="min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]"><RuleText text={rule.text} origin={rule.origin} /></span>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? body : undefined}
            onClick={() => setOpen(!open)}
            className="flex min-w-0 flex-1 basis-64 cursor-pointer items-start gap-1 rounded text-left hover:text-accent"
          >
            <Chevron size={13} aria-hidden className="mt-1 shrink-0 text-ink-faint" />
            <span className="min-w-0 [overflow-wrap:anywhere]"><RuleText text={rule.text} origin={rule.origin} /></span>
          </button>
        )}
        {!compact && <Scope paths={rule.paths} />}
        <span className="flex shrink-0 gap-1.5">
          <Button variant="primary" className="h-6" onClick={() => void onPatch({ status: "active" })}>{t("rules.accept")}</Button>
          {!compact && rule.editable && <Button className="h-6" onClick={() => setEditing(true)}>{t("rules.editAccept")}</Button>}
          <Button className="h-6" onClick={() => void onPatch({ status: "ignored" })}>{t("rules.ignore")}</Button>
        </span>
      </div>
      {open && !compact && (
        <dl id={body} className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 pl-4 text-small">
          {rule.detail && <p className="col-span-2 max-w-[70ch] text-ink-soft [overflow-wrap:anywhere]"><RuleText text={rule.detail} /></p>}
          <dt className="text-ink-faint">{t("rules.for")}</dt>
          <dd>{stageNames(rule.stages)}</dd>
          {rule.evidence.length > 0 && (
            <>
              <dt className="text-ink-faint">{t("rules.evidence")}</dt>
              <dd className="break-words font-mono">{rule.evidence.join(" · ")}</dd>
            </>
          )}
          {rule.check && (
            <>
              <dt className="text-ink-faint">{t("rules.check")}</dt>
              <dd className="[overflow-wrap:anywhere]">{rule.check}</dd>
            </>
          )}
        </dl>
      )}
      {editing && (
        <div className="mt-2">
          <RuleForm
            initial={{ text: rule.text, paths: rule.paths }}
            submitLabel={t("rules.accept")}
            onSubmit={(changed) => (onEdit ?? onPatch)({ ...changed, status: "active" })}
            onCancel={() => setEditing(false)}
          />
        </div>
      )}
    </li>
  );
}

function Group({
  origin,
  count,
  state,
  action,
  children,
}: {
  origin: RuleOrigin;
  count: number;
  /** For suggestions: some still wait for an answer, all were accepted, or these are the dismissed ones. */
  state: "waiting" | "settled" | "ignored";
  action?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // "Given to agents once accepted" is said of suggestions only while some still wait for that.
  const hint =
    state === "ignored"
      ? "rules.ignoredHint"
      : state === "waiting" || !SUGGESTED.includes(origin)
        ? `rules.originHint.${origin}`
        : `rules.originAccepted.${origin}`;
  return (
    <section data-origin={origin} className="mt-4">
      <header className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="font-semibold">{t(`rules.origin.${origin}`)}</h2>
        <span className="text-small text-ink-soft">{t(hint)} · {count}</span>
        {action && <span className="ml-auto">{action}</span>}
      </header>
      {children}
    </section>
  );
}

const ORIGINS: readonly RuleOrigin[] = ["repo", "extracted", "carma", "discussion", "meeting", "user"];
/** The origins whose rules start as suggestions. */
const SUGGESTED: readonly RuleOrigin[] = ["carma", "discussion"];
/** The origins whose rules are the user's own: written or approved by them, so theirs to reword and delete. */
const YOURS: readonly RuleOrigin[] = ["meeting", "user"];
type Filter = "all" | "active" | "proposed" | "ignored";

/** Said on the Rules page while Carma Doc reads the project: its suggestions are on their way. */
function AnalysisNote({ project }: { project: Project }) {
  const { t } = useTranslation();
  const openProject = useStore((s) => s.openProject);
  const { analysis } = project;
  const writing = analysis.status === "running";
  return (
    <p role="status" data-analysis className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line bg-surface px-3 py-2">
      <span className="flex min-w-0 flex-1 basis-56 items-center gap-2">
        <span aria-hidden className="breathe inline-block size-2 shrink-0 rounded-full bg-run" />
        <span className="min-w-0">
          {writing && analysis.total > 0
            ? t("rules.analysis.writingAt", { step: analysis.step, total: analysis.total })
            : t(writing ? "rules.analysis.writing" : "rules.analysis.queued")}
          <span className="block text-small text-ink-soft">{analysis.message || t("rules.analysis.hint")}</span>
        </span>
      </span>
      <button type="button" onClick={() => openProject(project.id, "docs")} className="shrink-0 cursor-pointer font-medium text-accent hover:underline">
        {t("rules.analysis.seeDocs")}
      </button>
    </p>
  );
}

/** The rules a project's agents follow: where each came from, which are in force, which wait for a yes. */
export function RulesPage({ project }: { project: Project }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const refreshProject = useStore((s) => s.refreshProject);
  // Read again when the analysis ends: that is when its suggestions arrive.
  const loaded = useLoaded(project.id, () => api!.rules(project.id));
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [exported, setExported] = useState<{ path: string; rules: number } | null>(null);

  // The rules can change behind the page (a config file edited, a rule file added): read them again when the window comes back.
  const reload = loaded.reload;
  // When Carma Doc finishes, its suggestions are read in beside the rules already shown, without the list going blank.
  const status = project.analysis.status;
  const before = useRef(status);
  useEffect(() => {
    if (before.current !== status) reload();
    before.current = status;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
    // `reload` only bumps a counter; a fresh closure each render does the same thing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const every = loaded.value ?? [];
  const all = every.filter((rule) => rule.status !== "ignored");
  const ignored = every.filter((rule) => rule.status === "ignored");
  // The file the app exported holds rules already listed here: it is shown, but not counted twice.
  const counted = all.filter((rule) => !rule.exported);
  const count = (status: Rule["status"]) => counted.filter((rule) => rule.status === status).length;
  const shown = filter === "ignored" ? ignored : all.filter((rule) => filter === "all" || rule.status === filter);

  /**
   * Do something to the rules, then show the result: the list here, the
   * counts in the sidebar. A refusal goes to whoever asked: a form shows it
   * by its fields, `quietly` shows it on top of the page. Never both.
   */
  const change = async (act: () => Promise<Rule[]>) => {
    setError(null);
    setExported(null);
    loaded.set(await act());
    void refreshProject(project.id);
  };
  const rules = () => loaded.value ?? [];
  const patch = (rule: Rule, body: RulePatch) =>
    change(async () => {
      const fresh = await api!.patchRule(project.id, rule.id, body);
      return rules().map((r) => (r.id === fresh.id ? fresh : r));
    });
  const allowTests = async (allowed: boolean) => {
    setError(null);
    await api!.setRunTests(project.id, allowed);
    await refreshProject(project.id);
  };
  const quietly = (work: Promise<void>) => work.catch(setError);
  /**
   * Accept every suggestion of one group. The backend accepts all of a
   * project's, or all of one discussion's, in one call; when this group is
   * neither of those, its rules are accepted one by one, so that "all" never
   * reaches into another group.
   */
  const acceptGroup = (origin: RuleOrigin, proposed: Rule[]) =>
    change(async () => {
      const elsewhere = rules().some((rule) => rule.status === "proposed" && rule.origin !== origin);
      const talks = [...new Set(proposed.map((rule) => rule.discussion_id))];
      if (!elsewhere) await api!.acceptAllRules(project.id);
      else if (origin === "discussion" && talks.every((id): id is string => id !== null)) {
        for (const id of talks) await api!.acceptAllRules(project.id, id as string);
      } else {
        for (const rule of proposed) await api!.patchRule(project.id, rule.id, { status: "active" });
      }
      return api!.rules(project.id);
    });

  const onExport = async () => {
    setError(null);
    try {
      setExported(await api!.exportRules(project.id));
      // The exported file is now a rule file of the repository.
      loaded.reload();
      void refreshProject(project.id);
    } catch (failure) {
      setError(failure);
    }
  };

  return (
    <div className={`${COLUMN} pb-8`}>
      <PageHead title={t("rules.title", { project: project.name })} hint={t("rules.hint")}>
        <Button onClick={() => setAdding(true)}>{t("rules.add")}</Button>
        <Button onClick={() => void onExport()}>{t("rules.export")}</Button>
      </PageHead>

      {project.run_tests !== undefined && (
        <section className="mb-3 flex items-start gap-2.5 rounded-lg border border-line px-3 py-2.5">
          <span className="mt-0.5"><Switch on={project.run_tests === "yes"} label={t("tests.setting")} onChange={(on) => void quietly(allowTests(on))} /></span>
          <div className="min-w-0">
            <p className="font-medium">{t("tests.setting")}</p>
            <p className="mt-0.5 max-w-[78ch] text-small text-ink-soft">{t(project.run_tests ? "tests.settingHint" : "tests.settingUnasked")}</p>
          </div>
        </section>
      )}

      <div role="group" aria-label={t("rules.filter")} className="flex flex-wrap gap-1.5">
        <FilterChip pressed={filter === "all"} onClick={() => setFilter("all")}>{t("rules.filterAll")} {counted.length}</FilterChip>
        <FilterChip pressed={filter === "active"} onClick={() => setFilter("active")}>{t("rules.filterActive")} {count("active")}</FilterChip>
        <FilterChip pressed={filter === "proposed"} onClick={() => setFilter("proposed")}>{t("rules.filterProposed")} {count("proposed")}</FilterChip>
        {/* Offered only when something was dismissed: it is where a dismissed suggestion is brought back from. */}
        {(ignored.length > 0 || filter === "ignored") && (
          <FilterChip pressed={filter === "ignored"} onClick={() => setFilter("ignored")}>{t("rules.filterIgnored")} {ignored.length}</FilterChip>
        )}
      </div>

      <div className="mt-3 flex flex-col gap-2 empty:hidden">
        {analysisRunning(project.analysis) && <AnalysisNote project={project} />}
        {error != null && <Problem error={error} />}
        {loaded.error != null && <Problem error={loaded.error} onRetry={loaded.reload} />}
        {exported && (
          <p role="status" className="rounded-md border border-line bg-surface px-3 py-2 text-ink-soft">
            {t("rules.exported", { count: exported.rules })} <code className="break-all font-mono text-small text-ink">{exported.path}</code>
            <span className="block text-small">{t("rules.exportedHint")}</span>
          </p>
        )}
        {adding && (
          <RuleForm
            submitLabel={t("rules.add")}
            onSubmit={async (rule) => {
              await change(async () => [...rules(), await api!.addRule(project.id, rule)]);
              setAdding(false);
            }}
            onCancel={() => setAdding(false)}
          />
        )}
      </div>

      {loaded.value === undefined && loaded.error == null && <p role="status" className="mt-4 text-ink-soft">{t("model.loading")}</p>}

      {loaded.value !== undefined && shown.length === 0 && filter !== "all" && (
        <p data-empty className="mt-4 text-ink-soft">{t(`rules.none.${filter}`)}</p>
      )}

      {loaded.value !== undefined &&
        ORIGINS.map((origin) => {
          const mine = shown.filter((rule) => rule.origin === origin);
          const proposed = mine.filter((rule) => rule.status === "proposed");
          // The repository's own files are always named, so that an empty project says how to fill them.
          if (mine.length === 0 && !(origin === "repo" && filter === "all")) return null;
          return (
            <Group
              key={origin}
              origin={origin}
              // The rows under the heading, the exported copy included: it is listed here,
              // though the filters above do not count it as a rule.
              count={mine.length}
              state={filter === "ignored" ? "ignored" : proposed.length > 0 ? "waiting" : "settled"}
              action={
                proposed.length > 1 && (
                  <Button
                    className="h-6"
                    onClick={() => void quietly(acceptGroup(origin, proposed))}
                  >
                    {t("rules.acceptAll")}
                  </Button>
                )
              }
            >
              {mine.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line-strong px-3 py-2.5 text-ink-soft">{t("rules.repoEmpty")}</p>
              ) : (
                <ul className="rounded-lg border border-line">
                  {mine.map((rule) =>
                    rule.status === "ignored" ? (
                      <IgnoredRule key={rule.id} rule={rule} onRestore={() => void quietly(patch(rule, { status: "proposed" }))} />
                    ) : rule.status === "proposed" ? (
                      <ProposedRule key={rule.id} rule={rule} onPatch={(body) => quietly(patch(rule, body))} onEdit={(changed) => patch(rule, changed)} />
                    ) : (
                      <ActiveRule
                        key={rule.id}
                        rule={rule}
                        onPatch={(body) => void quietly(patch(rule, body))}
                        onEdit={YOURS.includes(rule.origin) && rule.editable ? (changed) => patch(rule, changed) : undefined}
                        onDelete={
                          YOURS.includes(rule.origin)
                            ? () =>
                                quietly(change(async () => {
                                  await api!.deleteRule(project.id, rule.id);
                                  return rules().filter((r) => r.id !== rule.id);
                                }))
                            : undefined
                        }
                      />
                    ),
                  )}
                </ul>
              )}
            </Group>
          );
        })}
    </div>
  );
}
