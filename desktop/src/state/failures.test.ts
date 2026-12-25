import i18n from "i18next";
import { describe, expect, it } from "vitest";
import "../i18n";
import { explainFailure } from "./failures";

const zh = i18n.getFixedT("zh");
const en = i18n.getFixedT("en");

describe("what a provider's error means", () => {
  const said: [string, string][] = [
    ['openai API error (401): {"error": {"message": "Incorrect API key provided"}}', "OpenAI 不接受这个 API key"],
    ['anthropic API error (401): {"type":"error","error":{"type":"authentication_error"}}', "Anthropic 不接受这个 API key"],
    ['google API error (400): {"error": {"message": "API key not valid. Please pass a valid API key."}}', "Google 不接受这个 API key"],
    ['openai API error (429): {"error": {"code": "insufficient_quota"}}', "OpenAI 账户的额度用完了"],
    ['anthropic API error (400): {"error": {"message": "Your credit balance is too low"}}', "Anthropic 账户的额度用完了"],
    ["deepseek API error (402): Insufficient Balance", "DeepSeek 账户的额度用完了"],
    ["groq API error (429): slow down", "Groq 现在太忙"],
    ["anthropic API error: Overloaded", "Anthropic 现在太忙"],
    ["together API error (404): no such model", "Together AI 没有这个模型"],
    ["Ollama is not running at http://127.0.0.1:11434. Start it and try again.", "Ollama 没有在运行"],
    ["Ollama has no model yet. Run: ollama pull qwen2.5-coder:7b", "Ollama 里还没有模型"],
  ];
  it.each(said)("%s", (raw, start) => {
    const failure = explainFailure(raw, zh, "zh");
    expect(failure.text.startsWith(start)).toBe(true);
    expect(failure.detail).toBe(raw);
  });

  it("names the step that had nothing, and gives the reason behind it", () => {
    const none = "The run has no result: the planner stage produced nothing.";
    expect(explainFailure(none, zh, "zh")).toEqual({ text: "「计划」这一步没有得到任何内容，所以没有结果。", detail: "" });
    const because = explainFailure(`${none} openai API error (401): bad`, zh, "zh");
    expect(because.text).toContain("OpenAI 不接受");
    expect(because.detail).toBe("openai API error (401): bad");
  });

  it("leaves what it does not know as it is", () => {
    expect(explainFailure("Team error: boom", zh, "zh")).toEqual({ text: "Team error: boom", detail: "" });
    expect(explainFailure("Folder not found: /x", zh, "zh").text).toBe("找不到文件夹：/x");
    expect(explainFailure("", en, "en")).toEqual({ text: "", detail: "" });
  });
});
