import type {
  Backend, KeyStatus, Meta, ModelInfo, ProviderInfo, Task, TaskEvent,
} from "../types";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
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

export class ApiClient {
  constructor(private backend: Backend) {}

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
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
      throw new ApiError(res.status, typeof detail === "string" ? detail : res.statusText);
    }
    // Some older endpoints answer 200 with {"error": "..."}.
    if (parsed && typeof parsed.error === "string" && Object.keys(parsed).length <= 2) {
      throw new ApiError(400, parsed.error);
    }
    return parsed as T;
  }

  meta = () => this.request<Meta>("GET", "/meta");

  listTasks = async () => (await this.request<{ tasks: Task[] }>("GET", "/tasks")).tasks;
  getTask = (id: string) => this.request<Task>("GET", `/tasks/${id}`);
  createTask = (task: NewTask) => this.request<Task>("POST", "/tasks", task);
  reply = (id: string, content: string) =>
    this.request<Task>("POST", `/tasks/${id}/reply`, { content });
  cancel = (id: string) => this.request<Task>("POST", `/tasks/${id}/cancel`);
  events = async (id: string, after = 0) =>
    (await this.request<{ events: TaskEvent[] }>("GET", `/tasks/${id}/events?after=${after}`))
      .events;

  models = () => this.request<ModelInfo>("GET", "/models");
  switchModel = (model: string) => this.request<unknown>("POST", "/models/switch", { model });
  providers = async () =>
    (await this.request<{ providers: ProviderInfo[] }>("GET", "/providers")).providers;
  switchProvider = (provider: string) =>
    this.request<unknown>("POST", "/providers/switch", { provider });

  keys = async () => (await this.request<{ keys: KeyStatus[] }>("GET", "/keys")).keys;
  setKey = async (provider: string, key: string) =>
    (await this.request<{ keys: KeyStatus[] }>("PUT", `/keys/${provider}`, { key })).keys;
  deleteKey = async (provider: string) =>
    (await this.request<{ keys: KeyStatus[] }>("DELETE", `/keys/${provider}`)).keys;
}
