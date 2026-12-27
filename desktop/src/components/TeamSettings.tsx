import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { isLastOn, onlyHelps, TEAM, type Agent, type AgentChange, type TeamChanges } from "../state/team";
import { Button, errorMessage, fieldClass } from "./ui";

function Switch({ on, locked, label, describedBy, onChange }: { on: boolean; locked: boolean; label: string; describedBy?: string; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-disabled={locked}
      aria-describedby={describedBy}
      onClick={() => !locked && onChange(!on)}
      className={`relative h-[1.125rem] w-8 shrink-0 rounded-full transition-colors ${on ? "bg-accent-solid" : "bg-line-strong"} ${
        locked ? "cursor-not-allowed opacity-45" : "cursor-pointer"
      }`}
    >
      <span className={`absolute left-0.5 top-0.5 size-3.5 rounded-full bg-white transition-transform ${on ? "translate-x-3.5" : ""}`} />
    </button>
  );
}

function AgentRow({
  agent,
  change,
  helps,
  locked,
  busy,
  problem,
  open,
  onOpen,
  onChange,
}: {
  agent: Agent;
  change: AgentChange;
  /** Only joins the step's first agent, on large tasks. */
  helps: boolean;
  locked: boolean;
  busy: boolean;
  problem: string;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: (change: AgentChange) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const original = t(`team.persona.${agent.key}`);
  const name = change.name ?? agent.name;
  const [draftName, setDraftName] = useState(name);
  const [draft, setDraft] = useState(change.persona ?? original);
  const form = useRef<HTMLFormElement>(null);
  // The whole form, its Save button included, is brought into sight.
  useEffect(() => {
    if (open) form.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [open]);
  const edited = Boolean(change.name || change.persona);
  const dirty = draftName.trim() !== name || draft.trim() !== (change.persona ?? original);

  const toggle = () => {
    setDraftName(name);
    setDraft(change.persona ?? original);
    onOpen(!open);
  };

  return (
    <li className="border-t border-line first:border-t-0" data-agent={agent.id}>
      <div className="flex items-center gap-3 py-2 pl-3 pr-3">
        <button type="button" aria-expanded={open} aria-controls={`${id}-edit`} onClick={toggle} className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left">
          <ChevronDown aria-hidden className={`size-4 shrink-0 text-ink-faint transition-transform group-hover:text-ink ${open ? "" : "-rotate-90"}`} />
          <span className={`min-w-0 ${change.off ? "opacity-55" : ""}`}>
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{name}</span>
              {edited && <span className="text-small text-accent">{t("team.edited")}</span>}
              {helps && <span className="text-small text-ink-soft">{t(agent.id === "ORCH_IVOR" ? "team.largeOrIdeas" : "team.largeOnly")}</span>}
            </span>
            <span className="block text-small text-ink-soft">{t(`team.does.${agent.key}`)}</span>
          </span>
        </button>
        {locked && (
          <span id={`${id}-why`} className="shrink-0 text-small text-ink-soft">
            {t("team.needed")}
          </span>
        )}
        <Switch
          on={!change.off}
          locked={locked}
          label={t("team.use", { name })}
          describedBy={locked ? `${id}-why` : undefined}
          onChange={(on) => !busy && void onChange({ ...change, off: !on })}
        />
      </div>
      {problem && (
        <p role="alert" className="px-3 pb-2 pl-[2.375rem] text-small text-fail">
          {problem}
        </p>
      )}
      {open && (
        <form
          ref={form}
          id={`${id}-edit`}
          className="flex flex-col gap-3 pb-4 pl-[2.375rem] pr-3 pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            const newName = draftName.trim();
            const persona = draft.trim();
            void onChange({
              ...change,
              name: newName && newName !== agent.name ? newName : undefined,
              persona: persona && persona !== original ? persona : undefined,
            }).then((kept) => kept && onOpen(false));
          }}
        >
          <label className="flex flex-col gap-1">
            <span>{t("team.name")}</span>
            <input value={draftName} maxLength={24} onChange={(e) => setDraftName(e.target.value)} placeholder={agent.name} className={`${fieldClass} max-w-60`} />
          </label>
          <label className="flex flex-col gap-1">
            <span>{t("team.personaLabel")}</span>
            <textarea value={draft} rows={4} maxLength={1200} onChange={(e) => setDraft(e.target.value)} className={`${fieldClass} resize-y leading-relaxed`} />
            <span className="text-small text-ink-soft">{t("team.personaHint")}</span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" disabled={busy || !dirty}>
              {t("team.save")}
            </Button>
            <Button
              disabled={busy || (!edited && draft === original && draftName === agent.name)}
              onClick={() => {
                setDraftName(agent.name);
                setDraft(original);
                if (edited) void onChange({ off: change.off });
              }}
            >
              {t("team.reset")}
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

/** The team page of the settings: who works in each step, their names, and what they look after. */
export function TeamSettings() {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const changes = useStore((s) => s.team);
  const setTeam = useStore((s) => s.setTeam);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ agent: string | null; text: string } | null>(null);

  if (!api || !changes) return <p className="px-4 py-4 text-ink-soft">{t("team.unavailable")}</p>;

  /** Resolves to whether it was kept. */
  const keep = async (agent: string | null, ask: () => Promise<TeamChanges>) => {
    setBusy(true);
    setProblem(null);
    try {
      setTeam(await ask());
      return true;
    } catch (e) {
      setProblem({ agent, text: errorMessage(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5 px-4 py-4">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 basis-64 text-ink-soft">{t("team.lead")}</p>
        <Button
          disabled={busy || !Object.keys(changes).length}
          onClick={() => void keep(null, api.resetTeam).then((kept) => kept && setOpen(null))}
        >
          {t("team.resetAll")}
        </Button>
        {problem && !problem.agent && (
          <p role="alert" className="basis-full text-small text-fail">
            {problem.text}
          </p>
        )}
      </div>
      <ol className="flex flex-col gap-4">
        {TEAM.map(({ step, agents }, i) => (
          <li key={step}>
            <h3 className="mb-1.5 flex flex-wrap items-baseline gap-x-2">
              <span className="font-semibold">
                {i + 1}. {t(`team.step.${step}`)}
              </span>
              <span className="text-small text-ink-soft">{t(`team.stepHint.${step}`)}</span>
            </h3>
            <ul className="rounded-lg border border-line-strong bg-raised">
              {agents.map((agent) => (
                <AgentRow
                  key={agent.id}
                  agent={agent}
                  change={changes[agent.id] ?? {}}
                  helps={onlyHelps(changes, agents, agent.id)}
                  locked={isLastOn(changes, agents, agent.id)}
                  busy={busy}
                  problem={problem?.agent === agent.id ? problem.text : ""}
                  open={open === agent.id}
                  onOpen={(on) => {
                    setProblem(null);
                    setOpen(on ? agent.id : null);
                  }}
                  onChange={(change) => keep(agent.id, () => api.changeAgent(agent.id, change))}
                />
              ))}
            </ul>
          </li>
        ))}
      </ol>
      <p className="text-small text-ink-soft">{t("team.fromNext")}</p>
    </div>
  );
}
