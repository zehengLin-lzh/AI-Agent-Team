import { ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import { Fragment, useId, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { RulePatch } from "../api/client";
import { useStore } from "../state/store";
import type { Project, Rule, RuleOrigin } from "../types";
import { COLUMN, FilterChip, PageHead, Problem, useLoaded } from "./pageParts";
import { Button, IconButton, chipClass, fieldClass } from "./ui";

/** Rule text with its `code` spans set as code: a rule is one line, so not a whole markdown block. */
export function RuleText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) =>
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

/** A rule in force (or switched off): its text, where it applies, where it came from, how often it was used. */
function ActiveRule({ rule, onPatch, onDelete }: { rule: Rule; onPatch: (patch: RulePatch) => void; onDelete?: () => void }) {
  const { t } = useTranslation();
  const off = rule.status === "off";
  return (
    <li data-rule={rule.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2 first:border-t-0">
      <span className={`min-w-0 flex-1 basis-64 ${off ? "text-ink-faint line-through" : ""}`}>
        <RuleText text={rule.text} />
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
      {onDelete && (
        <IconButton label={t("rules.delete")} onClick={onDelete} className="size-6">
          <Trash2 size={13} aria-hidden />
        </IconButton>
      )}
    </li>
  );
}

/** A suggestion: not given to agents until it is accepted; unfolds to show what it rests on. */
export function ProposedRule({
  rule,
  onPatch,
  compact = false,
}: {
  rule: Rule;
  onPatch: (patch: RulePatch) => Promise<void>;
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
          <span className="min-w-0 flex-1 basis-64"><RuleText text={rule.text} /></span>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? body : undefined}
            onClick={() => setOpen(!open)}
            className="flex min-w-0 flex-1 basis-64 cursor-pointer items-start gap-1 rounded text-left hover:text-accent"
          >
            <Chevron size={13} aria-hidden className="mt-1 shrink-0 text-ink-faint" />
            <span className="min-w-0"><RuleText text={rule.text} /></span>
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
          {rule.detail && <p className="col-span-2 max-w-[70ch] text-ink-soft"><RuleText text={rule.detail} /></p>}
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
              <dd>{rule.check}</dd>
            </>
          )}
        </dl>
      )}
      {editing && (
        <div className="mt-2">
          <RuleForm
            initial={{ text: rule.text, paths: rule.paths }}
            submitLabel={t("rules.accept")}
            onSubmit={(changed) => onPatch({ ...changed, status: "active" })}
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
  action,
  children,
}: {
  origin: RuleOrigin;
  count: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section data-origin={origin} className="mt-4">
      <header className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="font-semibold">{t(`rules.origin.${origin}`)}</h2>
        <span className="text-small text-ink-soft">{t(`rules.originHint.${origin}`)} · {count}</span>
        {action && <span className="ml-auto">{action}</span>}
      </header>
      {children}
    </section>
  );
}

const ORIGINS: readonly RuleOrigin[] = ["repo", "extracted", "carma", "discussion", "user"];
type Filter = "all" | "active" | "proposed";

/** The rules a project's agents follow: where each came from, which are in force, which wait for a yes. */
export function RulesPage({ project }: { project: Project }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const refreshProject = useStore((s) => s.refreshProject);
  // Read again when the analysis ends: that is when its suggestions arrive.
  const loaded = useLoaded(`${project.id}:${project.analysis.status}`, () => api!.rules(project.id));
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [exported, setExported] = useState<{ path: string; rules: number } | null>(null);

  const all = (loaded.value ?? []).filter((rule) => rule.status !== "ignored");
  const count = (status: Rule["status"]) => all.filter((rule) => rule.status === status).length;
  const shown = all.filter((rule) => filter === "all" || rule.status === filter);

  /** Do something to the rules, then show the result: the list here, the counts in the sidebar. */
  const change = async (act: () => Promise<Rule[]>) => {
    setError(null);
    setExported(null);
    try {
      loaded.set(await act());
      void refreshProject(project.id);
    } catch (failure) {
      setError(failure);
      throw failure;
    }
  };
  const rules = () => loaded.value ?? [];
  const patch = (rule: Rule, body: RulePatch) =>
    change(async () => {
      const fresh = await api!.patchRule(project.id, rule.id, body);
      return rules().map((r) => (r.id === fresh.id ? fresh : r));
    });
  const quietly = (work: Promise<void>) => void work.catch(() => {});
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

      <div role="group" aria-label={t("rules.filter")} className="flex flex-wrap gap-1.5">
        <FilterChip pressed={filter === "all"} onClick={() => setFilter("all")}>{t("rules.filterAll")} {all.length}</FilterChip>
        <FilterChip pressed={filter === "active"} onClick={() => setFilter("active")}>{t("rules.filterActive")} {count("active")}</FilterChip>
        <FilterChip pressed={filter === "proposed"} onClick={() => setFilter("proposed")}>{t("rules.filterProposed")} {count("proposed")}</FilterChip>
      </div>

      <div className="mt-3 flex flex-col gap-2 empty:hidden">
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
              count={mine.length}
              action={
                proposed.length > 1 && (
                  <Button
                    className="h-6"
                    onClick={() => quietly(acceptGroup(origin, proposed))}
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
                    rule.status === "proposed" ? (
                      <ProposedRule key={rule.id} rule={rule} onPatch={(body) => patch(rule, body)} />
                    ) : (
                      <ActiveRule
                        key={rule.id}
                        rule={rule}
                        onPatch={(body) => quietly(patch(rule, body))}
                        onDelete={
                          rule.origin === "user"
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
