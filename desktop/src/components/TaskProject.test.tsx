// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import type { ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { click, makeDiscussion, makeRule, makeTask, mount, withText } from "../testing";
import type { ProjectContext, Rule } from "../types";
import { TaskProject } from "./TaskProject";

const context: ProjectContext = {
  rules: [
    { id: "r1", text: "Run the tests with `npm test`", origin: "extracted", stages: ["executor", "reviewer"] },
    { id: "r2", text: "Never edit lock files", origin: "extracted", stages: ["executor"] },
    { id: "r3", text: "Commit messages in English", origin: "user", stages: [] },
  ],
  available: 8,
  brief: true,
};

describe("a task's ties to its project", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  let stored: Rule[];
  const openProject = vi.fn();
  const openDiscussion = vi.fn();
  const refreshProject = vi.fn();
  const api = {
    rules: vi.fn(async () => stored),
    patchRule: vi.fn(async (_project: string, id: string, patch: Partial<Rule>) => {
      stored = stored.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule));
      return stored.find((rule) => rule.id === id)!;
    }),
    acceptAllRules: vi.fn(async (_project: string, discussion?: string) => {
      stored = stored.map((rule) => (rule.discussion_id === discussion ? { ...rule, status: "active" as const } : rule));
      return stored;
    }),
  };
  const agreed = (id: string, text: string, patch: Partial<Rule> = {}) =>
    makeRule({ id, text, origin: "discussion", status: "proposed", discussion_id: "d1", evidence: [], ...patch });

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    for (const mock of [openProject, openDiscussion, refreshProject, ...Object.values(api)]) mock.mockClear();
    stored = [];
    useStore.setState({
      api: api as unknown as ApiClient, openProject, openDiscussion, refreshProject,
      discussions: [makeDiscussion({ id: "d1", title: "How to find tasks" })],
    });
  });
  afterEach(() => page.unmount());

  it("says nothing for a task that carried no rules and came from no discussion", async () => {
    page = await mount(<TaskProject task={makeTask({ project_id: "p1" })} context={null} />);
    expect(page.host.textContent).toBe("");
    expect(api.rules).not.toHaveBeenCalled();
  });

  it("says how many project rules the task used, and lists them with who got each", async () => {
    page = await mount(<TaskProject task={makeTask({ project_id: "p1" })} context={context} />);
    const chip = withText(page.host, "button[aria-expanded]", "Used 3 project rules")!;
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    expect(page.host.textContent).toContain("Read the project brief");
    expect(page.host.querySelector("ul")).toBeNull();

    await click(chip);
    const rows = [...page.host.querySelectorAll("ul li")];
    expect(rows.map((li) => li.textContent)).toEqual([
      "Run the tests with npm testbuild · review",
      "Never edit lock filesbuild",
      "Commit messages in Englishplan, build, review",
    ]);
    // Eight were in force; five had nothing to do with this task.
    expect(page.host.textContent).toContain("5 not used");

    await click(withText(page.host, "button", "See all 8 in Rules"));
    expect(openProject).toHaveBeenCalledWith("p1", "rules");
  });

  it("links back to the discussion the task came from", async () => {
    page = await mount(<TaskProject task={makeTask({ project_id: "p1", discussion_id: "d1" })} context={null} />);
    const link = withText(page.host, "button", "From the discussion: How to find tasks")!;
    await click(link);
    expect(openDiscussion).toHaveBeenCalledWith("d1");
  });

  it("says the discussion was deleted instead of linking to nothing", async () => {
    page = await mount(<TaskProject task={makeTask({ project_id: "p1", discussion_id: "gone" })} context={null} />);
    expect(page.host.querySelector("[data-from-deleted]")?.textContent).toBe("From a discussion that has since been deleted");
    expect(page.host.querySelector("button")).toBeNull();
  });

  it("says a task came from a chat when it did", async () => {
    useStore.setState({ discussions: [makeDiscussion({ id: "c1", project_id: null, title: "Tabs or spaces" })] });
    page = await mount(<TaskProject task={makeTask({ project_id: "p1", discussion_id: "c1" })} context={null} />);
    await click(withText(page.host, "button", "From the chat: Tabs or spaces"));
    expect(openDiscussion).toHaveBeenCalledWith("c1");
    expect(page.host.textContent).not.toContain("From the discussion");
  });

  it("offers what the discussion agreed on as project rules, one at a time", async () => {
    stored = [
      makeRule({ id: "x1" }),
      agreed("a1", "Search Chinese text by pinyin initials"),
      agreed("a2", "Ask before adding a frontend dependency"),
      // Another discussion's, and one already dealt with: neither is asked about here.
      agreed("b1", "Unrelated", { discussion_id: "other" }),
      agreed("a3", "Answered before", { status: "active" }),
    ];
    page = await mount(<TaskProject task={makeTask({ project_id: "p1", discussion_id: "d1" })} context={null} />);
    expect(api.rules).toHaveBeenCalledWith("p1");
    const box = () => page.host.querySelector("section")!;
    const ids = () => [...box().querySelectorAll("[data-rule]")].map((el) => el.getAttribute("data-rule"));
    expect(ids()).toEqual(["a1", "a2"]);

    await click(withText(box().querySelector("[data-rule=a1]")!, "button", "Accept"));
    expect(api.patchRule).toHaveBeenCalledWith("p1", "a1", { status: "active" });
    expect(ids()).toEqual(["a2"]);
    expect(refreshProject).toHaveBeenCalledWith("p1");

    await click(withText(box().querySelector("[data-rule=a2]")!, "button", "Ignore"));
    expect(api.patchRule).toHaveBeenLastCalledWith("p1", "a2", { status: "ignored" });
    // All answered: the box gives way to a line on where the accepted ones went.
    expect(page.host.querySelector("section")).toBeNull();
    expect(page.host.querySelector("[role=status]")?.textContent).toContain("accepted ones are in Rules");
  });

  it("accepts everything the discussion agreed on at once, and nothing else", async () => {
    stored = [agreed("a1", "One"), agreed("a2", "Two"), agreed("b1", "Unrelated", { discussion_id: "other" })];
    page = await mount(<TaskProject task={makeTask({ project_id: "p1", discussion_id: "d1" })} context={null} />);
    await click(withText(page.host, "section button", "Accept all"));
    expect(api.acceptAllRules).toHaveBeenCalledWith("p1", "d1");
    expect(page.host.querySelector("section")).toBeNull();
    expect(stored.find((rule) => rule.id === "b1")!.status).toBe("proposed");
  });
});
