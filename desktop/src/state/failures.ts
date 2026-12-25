import type { TFunction } from "i18next";
import { localRefusal } from "./labels";

/**
 * What went wrong with a model, in words the reader can act on. The backend
 * passes on what the provider answered, which is an English message with a
 * status code or a piece of JSON; each kind it can mean is recognised here.
 */
const PROVIDERS: Record<string, string> = {
  openai: "OpenAI", anthropic: "Anthropic", google: "Google", mistral: "Mistral", groq: "Groq",
  deepseek: "DeepSeek", cohere: "Cohere", together: "Together AI", huggingface: "Hugging Face",
  openrouter: "OpenRouter", ollama: "Ollama",
};

// First match wins, so what is more exact comes first.
const KINDS: [string, RegExp][] = [
  ["noKey", /\bNo API key for\b/],
  ["noSource", /No model source is available/i],
  ["ollamaEmpty", /Ollama has no model yet/],
  ["ollamaDown", /Ollama is not running/],
  ["declined", /declined this request/],
  ["empty", /returned an empty answer/],
  ["noCredit", /insufficient[_ ](?:quota|balance)|credit balance|\(402\)|exceeded your current quota/i],
  ["badKey", /\((?:401|403)\)|\b401 Unauthorized|(?:invalid|incorrect)[ _]api[ _]key|API key not valid/i],
  ["tooLong", /\(413\)|context[_ ]length|maximum context|prompt is too long|too many tokens/i],
  ["busy", /\((?:429|503|529)\)|rate.?limit|overloaded/i],
  ["model", /API error \(404\)|model[^.]{0,80}(?:not found|not exist|decommission|no longer)/i],
  ["offline", /nodename nor servname|Name or service not known|getaddrinfo|ConnectError|connection (?:refused|reset|attempts failed)|timed? ?out/i],
];

const NO_RESULT = /^The run has no result: the (\w+) stage produced nothing\.\s*/;
const STAGES: Record<string, string> = {
  orchestrator: "understand", thinker: "analyze", planner: "plan", executor: "build", reviewer: "review",
};

/** Which provider the message is about, as a name to show. */
function providerIn(text: string): string {
  const found = /\bNo API key for (\w+)/.exec(text) ?? /\b(\w+) (?:API )?error\b/i.exec(text) ?? /\b(\w+) returned an empty/.exec(text);
  return found ? PROVIDERS[found[1].toLowerCase()] ?? "" : "";
}

export interface Failure {
  /** What to tell the reader. */
  text: string;
  /** What was really said, when `text` is not that. */
  detail: string;
}

export function explainFailure(raw: string, t: TFunction, language: string | undefined): Failure {
  const stage = NO_RESULT.exec(raw);
  const reason = stage ? raw.slice(stage[0].length).trim() : raw.trim();
  const kind = KINDS.find(([, pattern]) => pattern.test(reason))?.[0];
  if (kind) {
    return { text: t(`failure.${kind}`, { provider: providerIn(reason) || t("failure.someProvider") }), detail: reason };
  }
  if (!stage) return { text: localRefusal(raw, language), detail: "" };
  const nothing = t("failure.noResult", { stage: t(`stage.${STAGES[stage[1]] ?? "other"}`) });
  return { text: reason ? `${nothing} ${reason}` : nothing, detail: "" };
}
