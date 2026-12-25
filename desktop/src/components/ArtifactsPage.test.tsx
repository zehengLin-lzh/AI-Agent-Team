// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import type { ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { click, makeProject, makeTask, mount, withText } from "../testing";
import type { Artifact, ArtifactSummary } from "../types";
import { ArtifactsPage } from "./ArtifactsPage";

const summary = (patch: Partial<ArtifactSummary>): ArtifactSummary => ({
  id: "a1", project_id: "p1", task_id: null, discussion_id: null, kind: "plan", title: "Add search",
  agent: "Atlas", created_at: "2026-01-01T00:00:00", ...patch,
});

describe("a project's artifacts", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const list = [
    summary({ id: "a1", title: "Add search", task_id: "t1" }),
    summary({ id: "a2", kind: "query", title: "Failed tasks last week", agent: "Kai" }),
    summary({ id: "a3", kind: "answer", title: "How retries work", task_id: "gone" }),
  ];
  const content: Record<string, string> = { a1: "## Plan\n\n1. Add a search box", a2: "SELECT * FROM tasks", a3: "It retries twice." };
  const artifacts = vi.fn(async () => list);
  const artifact = vi.fn(async (_project: string, id: string): Promise<Artifact> => ({ ...list.find((a) => a.id === id)!, content: content[id] }));
  const select = vi.fn();
  const rows = () => [...page.host.querySelectorAll<HTMLButtonElement>("ul li button")];
  const chip = (text: string) => withText(page.host, "button[aria-pressed]", text);

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    for (const mock of [artifacts, artifact, select]) mock.mockClear();
    useStore.setState({ api: { artifacts, artifact } as unknown as ApiClient, select, tasks: [makeTask({ id: "t1" })] });
    page = await mount(<ArtifactsPage project={makeProject({ id: "p1" })} />);
  });
  afterEach(() => page.unmount());

  it("lists them and opens the newest for reading", async () => {
    expect(artifacts).toHaveBeenCalledWith("p1");
    expect(rows().map((row) => row.querySelector("span")?.textContent)).toEqual(["Add search", "Failed tasks last week", "How retries work"]);
    expect(artifact).toHaveBeenCalledWith("p1", "a1");
    expect(page.host.querySelector("article h2")?.textContent).toBe("Add search");
    expect(page.host.querySelector("article .prose-agent h2")?.textContent).toBe("Plan");
    expect(page.host.querySelector("article")!.textContent).toContain("Plan · by Atlas");
  });

  it("counts each kind and filters by it, offering only the kinds there are", async () => {
    expect(chip("All")!.textContent).toBe("All 3");
    expect(chip("Plan")!.textContent).toBe("Plan 1");
    expect(chip("SQL")!.textContent).toBe("SQL 1");
    expect(chip("Document")).toBeUndefined();

    await click(chip("SQL"));
    expect(rows().map((row) => row.querySelector("span")?.textContent)).toEqual(["Failed tasks last week"]);
    // A query is shown as code, not as prose.
    expect(page.host.querySelector("article pre")?.textContent).toBe("SELECT * FROM tasks");
    expect(page.host.querySelector("article .prose-agent")).toBeNull();
  });

  it("reads another one when it is picked", async () => {
    await click(rows()[2]);
    expect(artifact).toHaveBeenLastCalledWith("p1", "a3");
    expect(rows()[2].getAttribute("aria-current")).toBe("true");
    expect(page.host.querySelector("article")!.textContent).toContain("It retries twice.");
  });

  it("goes to the task that wrote it, when that task is still there", async () => {
    await click(withText(page.host, "article button", "Open the task"));
    expect(select).toHaveBeenCalledWith("t1");

    await click(rows()[2]);
    expect(withText(page.host, "article button", "Open the task")).toBeUndefined();
  });

  it("copies the text", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await click(withText(page.host, "article button", "Copy"));
    expect(writeText).toHaveBeenCalledWith("## Plan\n\n1. Add a search box");
    expect(withText(page.host, "article button", "Copied")).toBeDefined();
  });

  it("says so when there are none", async () => {
    page.unmount();
    artifacts.mockResolvedValueOnce([]);
    page = await mount(<ArtifactsPage project={makeProject({ id: "p2" })} />);
    expect(page.host.textContent).toContain("Nothing yet");
    expect(page.host.querySelector("article")).toBeNull();
  });
});
