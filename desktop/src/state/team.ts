// The agents of each step, and what the user has changed about them. The
// backend keeps the changes (agents/roster.py) and holds the same rules.

export interface Agent {
  id: string;
  /** What its texts are filed under, in `team.does` and `team.persona`. */
  key: string;
  name: string;
}

const agent = (id: string, name: string): Agent => ({ id, name, key: name.toLowerCase() });

/** The first agent of a step does it alone on most tasks; the others join it on large ones. */
export const TEAM: { step: string; role: string; agents: Agent[] }[] = [
  { step: "understand", role: "ORCHESTRATOR", agents: [agent("ORCH_LUMUSI", "Lumusi"), agent("ORCH_IVOR", "Ivor")] },
  { step: "think", role: "THINKER", agents: [agent("THINK_SOREN", "Soren"), agent("THINK_MIKA", "Mika"), agent("THINK_VERA", "Vera")] },
  { step: "plan", role: "PLANNER", agents: [agent("PLAN_ATLAS", "Atlas"), agent("PLAN_NORA", "Nora")] },
  { step: "build", role: "EXECUTOR", agents: [agent("EXEC_KAI", "Kai"), agent("EXEC_DEV", "Dev"), agent("EXEC_SAGE", "Sage")] },
  { step: "check", role: "REVIEWER", agents: [agent("REV_QUINN", "Quinn")] },
];

/** How one agent differs from its defaults; what is missing is the default. */
export interface AgentChange {
  name?: string;
  persona?: string;
  off?: boolean;
}
/** By agent id. */
export type TeamChanges = Record<string, AgentChange>;

/** Whether this agent is the last one working in its step, and so has to stay on. */
export function isLastOn(changes: TeamChanges, agents: Agent[], id: string): boolean {
  return !changes[id]?.off && agents.every((a) => a.id === id || changes[a.id]?.off);
}

/** Who does a step alone: the first of its agents that is on. */
export function leadOf(changes: TeamChanges, agents: Agent[]): Agent {
  return agents.find((a) => !changes[a.id]?.off) ?? agents[0];
}

/**
 * Whether an agent only joins a step on large tasks: an agent before it is on
 * and does the ordinary ones. One that is off is told what it would be if on.
 */
export function onlyHelps(changes: TeamChanges, agents: Agent[], id: string): boolean {
  return agents.slice(0, agents.findIndex((a) => a.id === id)).some((a) => !changes[a.id]?.off);
}

/** The names agents go by now, for each id and for each role of the short route. */
export function namesOf(changes: TeamChanges): Record<string, string> {
  const names: Record<string, string> = {};
  for (const { role, agents } of TEAM) {
    for (const { id, name } of agents) names[id] = changes[id]?.name ?? name;
    names[role] = names[leadOf(changes, agents).id];
  }
  return names;
}

let mentioned = namesOf({});

/** Sets the names used where an agent's own text mentions a colleague by id. */
export function setMentionedNames(changes: TeamChanges): void {
  mentioned = namesOf(changes);
}

/** The name an agent id goes by in a text, or undefined for one that is not on the team. */
export const mentionedName = (id: string): string | undefined => mentioned[id];
