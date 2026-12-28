import type { AgentChange, TeamChanges } from "../state/team";
import type {
  Artifact,
  ArtifactSummary,
  Backend,
  ChangeStats,
  ChangedFile,
  Discussion,
  DiscussionSummary,
  KeyStatus,
  Meeting,
  MeetingItem,
  MeetingSummary,
  KeyVerdict,
  Meta,
  ModelInfo,
  Project,
  ProjectDocs,
  ProviderInfo,
  ReplyAnswer,
  RepoStatus,
  Rule,
  RuleStatus,
  SetupStatus,
  Task,
  TaskEvent,
} from "../types";
import i18n from "../i18n";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Stable reason for a refusal, e.g. "conflict" when a merge was refused. */
    public code?: string,
    /** Files the refusal is about. */
    public files: string[] = [],
  ) {
    super(message);
  }
}

/** The backend could not be reached at all (not running, wrong address). */
export class OfflineError extends Error {}

export interface NewTask {
  prompt: string;
  mode: string;
  execution_path: string | null;
  plan_only: boolean;
}

/** A project to add: a folder already on this machine, a repository to clone, or a new empty folder. */
export type NewProject =
  | { source: "local"; path: string; analyze: boolean }
  | { source: "git"; url: string; dest: string; analyze: boolean }
  | { source: "new"; path: string };

export interface RulePatch {
  status?: RuleStatus;
  text?: string;
  paths?: string[];
  detail?: string;
}

/** The user's answer to something found in a meeting's notes, or other words for it. */
export type MeetingItemPatch = Partial<Pick<MeetingItem, "status" | "standing" | "text" | "who" | "due">>;

export class ApiClient {
  constructor(private backend: Backend) {}

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    // The backend words its refusals, and writes a project's docs, in the interface's language.
    const headers: Record<string, string> = { "Accept-Language": i18n.language?.startsWith("zh") ? "zh" : "en" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.backend.token) headers["Authorization"] = `Bearer ${this.backend.token}`;

    let res: Response;
    try {
      res = await fetch(this.backend.url + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new OfflineError(`Cannot reach ${this.backend.url}`);
    }

    const text = await res.text();
    let parsed: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON body: handled below */
    }
    if (!res.ok) {
      const detail = parsed?.detail;
      if (detail && typeof detail === "object" && typeof detail.message === "string") {
        throw new ApiError(
          res.status, detail.message, detail.code,
          Array.isArray(detail.files) ? detail.files : [],
        );
      }
      throw new ApiError(res.status, typeof detail === "string" ? detail : res.statusText);
    }
    // Some older endpoints answer 200 with {"error": "..."}.
    if (parsed && typeof parsed.error === "string" && Object.keys(parsed).length <= 2) {
      throw new ApiError(400, parsed.error);
    }
    return parsed as T;
  }

  meta = () => this.request<Meta>("GET", "/meta");
  setupStatus = () => this.request<SetupStatus>("GET", "/setup-status");

  listTasks = async () => (await this.request<{ tasks: Task[] }>("GET", "/tasks")).tasks;
  getTask = (id: string) => this.request<Task>("GET", `/tasks/${id}`);
  createTask = (task: NewTask) => this.request<Task>("POST", "/tasks", task);
  reply = (id: string, content: string, answers?: ReplyAnswer[]) =>
    this.request<Task>("POST", `/tasks/${id}/reply`, answers?.length ? { content, answers } : { content });
  cancel = (id: string) => this.request<Task>("POST", `/tasks/${id}/cancel`);
  events = async (id: string, after = 0) =>
    (await this.request<{ events: TaskEvent[] }>("GET", `/tasks/${id}/events?after=${after}`))
      .events;

  changes = async (id: string) =>
    (await this.request<{ files: ChangedFile[] }>("GET", `/tasks/${id}/changes`)).files;
  changeStats = (id: string) => this.request<ChangeStats>("GET", `/tasks/${id}/change-stats`);
  accept = (id: string, mode: "merge" | "keep") =>
    this.request<Task>("POST", `/tasks/${id}/accept`, { mode });
  discard = (id: string) => this.request<Task>("POST", `/tasks/${id}/discard`);
  repoStatus = (path: string) =>
    this.request<RepoStatus>("GET", `/repo-status?path=${encodeURIComponent(path)}`);

  models = () => this.request<ModelInfo>("GET", "/models");
  switchModel = (model: string) => this.request<unknown>("POST", "/models/switch", { model });
  /** Back to each agent using the model that suits its work. */
  unpickModel = () => this.request<unknown>("POST", "/models/switch", { default: true });
  providers = async () =>
    (await this.request<{ providers: ProviderInfo[] }>("GET", "/providers")).providers;
  switchProvider = (provider: string) =>
    this.request<unknown>("POST", "/providers/switch", { provider });

  // Projects
  listProjects = async () => (await this.request<{ projects: Project[] }>("GET", "/projects")).projects;
  getProject = (id: string) => this.request<Project>("GET", `/projects/${id}`);
  createProject = (project: NewProject) => this.request<Project>("POST", "/projects", project);
  /** Forget a project; its folder is untouched. `discard` lets changes go that could not be saved in it. */
  deleteProject = (id: string, discard = false) =>
    this.request<null>("DELETE", `/projects/${id}${discard ? "?discard=true" : ""}`);
  setRunTests = (id: string, allowed: boolean) => this.request<Project>("PATCH", `/projects/${id}`, { run_tests: allowed });
  analyzeProject = (id: string) => this.request<Project>("POST", `/projects/${id}/analysis`);
  projectDocs = (id: string) => this.request<ProjectDocs>("GET", `/projects/${id}/docs`);

  rules = async (project: string) =>
    (await this.request<{ rules: Rule[] }>("GET", `/projects/${project}/rules`)).rules;
  addRule = (project: string, rule: { text: string; paths?: string[]; detail?: string }) =>
    this.request<Rule>("POST", `/projects/${project}/rules`, rule);
  patchRule = (project: string, rule: string, patch: RulePatch) =>
    this.request<Rule>("PATCH", `/projects/${project}/rules/${encodeURIComponent(rule)}`, patch);
  deleteRule = (project: string, rule: string) =>
    this.request<null>("DELETE", `/projects/${project}/rules/${encodeURIComponent(rule)}`);
  acceptAllRules = async (project: string, discussion?: string) =>
    (await this.request<{ rules: Rule[] }>(
      "POST", `/projects/${project}/rules/accept-all`, discussion ? { discussion_id: discussion } : {},
    )).rules;
  exportRules = (project: string) =>
    this.request<{ path: string; rules: number }>("POST", `/projects/${project}/rules/export`);

  artifacts = async (project: string) =>
    (await this.request<{ artifacts: ArtifactSummary[] }>("GET", `/projects/${project}/artifacts`)).artifacts;
  artifact = (project: string, id: string) =>
    this.request<Artifact>("GET", `/projects/${project}/artifacts/${id}`);
  /** Build a plan that a task stopped at, in a new task. */
  buildPlan = (project: string, id: string) =>
    this.request<Task>("POST", `/projects/${project}/artifacts/${id}/build`);

  // Meetings
  meetings = async (project: string) =>
    (await this.request<{ meetings: MeetingSummary[] }>("GET", `/projects/${project}/meetings`)).meetings;
  meeting = (project: string, id: string) => this.request<Meeting>("GET", `/projects/${project}/meetings/${id}`);
  /** Keep a meeting's notes; they are read in the background. */
  addMeeting = (project: string, notes: string, title = "") =>
    this.request<Meeting>("POST", `/projects/${project}/meetings`, { notes, title });
  patchMeetingItem = (project: string, id: string, item: string, patch: MeetingItemPatch) =>
    this.request<Meeting>("PATCH", `/projects/${project}/meetings/${id}/items/${item}`, patch);
  retryMeeting = (project: string, id: string) =>
    this.request<Meeting>("POST", `/projects/${project}/meetings/${id}/retry`);
  approveMeeting = (project: string, id: string) =>
    this.request<Meeting>("POST", `/projects/${project}/meetings/${id}/approve`);
  deleteMeeting = (project: string, id: string) =>
    this.request<null>("DELETE", `/projects/${project}/meetings/${id}`);

  // Discussions
  listDiscussions = async () =>
    (await this.request<{ discussions: DiscussionSummary[] }>("GET", "/discussions")).discussions;
  createDiscussion = (project: string, content: string) =>
    this.request<Discussion>("POST", `/projects/${project}/discussions`, { content });
  /** Start a chat that belongs to no project. */
  createChat = (content: string) => this.request<Discussion>("POST", "/discussions", { content });
  getDiscussion = (id: string) => this.request<Discussion>("GET", `/discussions/${id}`);
  postMessage = (id: string, content: string, team = false) =>
    this.request<Discussion>("POST", `/discussions/${id}/messages`, team ? { content, team } : { content });
  /** `project` says where a chat that belongs to no project is carried out; a project's discussion needs none. */
  implementDiscussion = (id: string, project?: string) =>
    this.request<{ task: Task; discussion: Discussion }>(
      "POST", `/discussions/${id}/implement`, project ? { project_id: project } : undefined,
    );
  savePlan = (id: string) => this.request<Artifact>("POST", `/discussions/${id}/save-plan`);
  deleteDiscussion = (id: string) => this.request<null>("DELETE", `/discussions/${id}`);

  keys = async () => (await this.request<{ keys: KeyStatus[] }>("GET", "/keys")).keys;
  setKey = async (provider: string, key: string) =>
    (await this.request<{ keys: KeyStatus[] }>("PUT", `/keys/${provider}`, { key })).keys;
  /** Ask the provider whether it takes this key; nothing is stored. */
  checkKey = (provider: string, key: string) =>
    this.request<KeyVerdict>("POST", `/keys/${provider}/check`, { key });
  deleteKey = async (provider: string) =>
    (await this.request<{ keys: KeyStatus[] }>("DELETE", `/keys/${provider}`)).keys;

  /** What the user changed about the agents; an agent at its defaults is not in it. */
  team = async () => (await this.request<{ changes: TeamChanges }>("GET", "/team")).changes;
  changeAgent = async (id: string, change: AgentChange) =>
    (await this.request<{ changes: TeamChanges }>("PUT", `/team/${id}`, change)).changes;
  resetTeam = async () => (await this.request<{ changes: TeamChanges }>("DELETE", "/team")).changes;
}
