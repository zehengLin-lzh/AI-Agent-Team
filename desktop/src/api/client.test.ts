// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { ApiClient } from "./client";

describe("what every request carries", () => {
  const fetched = vi.fn();
  const language = () => new Headers(fetched.mock.calls.at(-1)![1].headers).get("Accept-Language");

  beforeEach(() => {
    fetched.mockReset();
    fetched.mockImplementation(async () => new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetched);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("says which language the interface is in, as it is when the request is made", async () => {
    const api = new ApiClient({ url: "http://127.0.0.1:1", token: "" });
    await i18n.changeLanguage("zh");
    await api.rules("p1");
    expect(language()).toBe("zh");

    // Changed in Settings: the very next request says so, with no new client.
    await i18n.changeLanguage("en");
    await api.rules("p1");
    expect(language()).toBe("en");
  });
});
