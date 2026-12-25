import { describe, expect, it } from "vitest";
import { parseHash, parseTab, tabKey, viewHash, viewOf, type View } from "./views";

const views: View[] = [
  { kind: "task", id: "t-1" },
  { kind: "project", id: "p_1", page: "rules" },
  { kind: "project", id: "p_1", page: "docs" },
  { kind: "project", id: "p_1", page: "artifacts" },
  { kind: "discussion", id: "d1" },
];

describe("views", () => {
  it("gives every view that can be returned to an address, and reads it back", () => {
    expect(views.map(viewHash)).toEqual([
      "#/task/t-1", "#/project/p_1/rules", "#/project/p_1/docs", "#/project/p_1/artifacts", "#/discussion/d1",
    ]);
    for (const view of views) expect(parseHash(viewHash(view))).toEqual(view);
  });

  it("opens a project at its rules when the address names no page", () => {
    expect(parseHash("#/project/p1")).toEqual({ kind: "project", id: "p1", page: "rules" });
  });

  it("reads nothing from an address it does not know", () => {
    for (const hash of ["", "#/", "#/project/p1/settings", "#/discussion/", "#/task/a/b", "#/elsewhere/x"]) {
      expect(parseHash(hash)).toBeNull();
    }
  });

  it("keeps a task's tab under its bare id, so tabs saved before projects still open", () => {
    expect(tabKey({ kind: "task", id: "t1" })).toBe("t1");
    expect(parseTab("t1")).toEqual({ kind: "task", id: "t1" });
    for (const view of views) expect(parseTab(tabKey(view)!)).toEqual(view);
  });

  it("does not keep the forms that start something as tabs", () => {
    expect(tabKey({ kind: "compose" })).toBeNull();
    expect(tabKey({ kind: "newDiscussion", project: "p1" })).toBeNull();
    expect(viewHash({ kind: "compose" })).toBe("#/");
  });

  it("gives the form that starts a discussion an address to come back to, with its project when it has one", () => {
    const inProject: View = { kind: "newDiscussion", project: "p_1" };
    const anywhere: View = { kind: "newDiscussion", project: null };
    expect(viewHash(inProject)).toBe("#/project/p_1/discussion/new");
    expect(viewHash(anywhere)).toBe("#/discussion/new");
    expect(parseHash(viewHash(inProject))).toEqual(inProject);
    // "new" is the form, never a discussion whose id happens to be "new".
    expect(parseHash(viewHash(anywhere))).toEqual(anywhere);
    for (const hash of ["#/project/p1/discussion", "#/project/p1/discussion/new/x"]) expect(parseHash(hash)).toBeNull();
  });

  it("gives the form that starts a chat an address to come back to, but no tab", () => {
    expect(viewHash({ kind: "newChat" })).toBe("#/chat/new");
    expect(parseHash("#/chat/new")).toEqual({ kind: "newChat" });
    expect(tabKey({ kind: "newChat" })).toBeNull();
    for (const hash of ["#/chat", "#/chat/", "#/chat/new/x", "#/chat/c1"]) expect(parseHash(hash)).toBeNull();
    expect(viewOf({ selected: null, page: { kind: "newChat" } })).toEqual({ kind: "newChat" });
  });

  it("shows the page when there is one, else the selected task, else the new-task form", () => {
    expect(viewOf({ selected: null, page: null })).toEqual({ kind: "compose" });
    expect(viewOf({ selected: "t1", page: null })).toEqual({ kind: "task", id: "t1" });
    expect(viewOf({ selected: null, page: { kind: "discussion", id: "d1" } })).toEqual({ kind: "discussion", id: "d1" });
  });
});
