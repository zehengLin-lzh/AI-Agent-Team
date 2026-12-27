import { CheckCircle2, ExternalLink } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api/client";
import { useStore } from "../state/store";
import type { KeyVerdict } from "../types";
import { Choice } from "./pageParts";
import { Button, errorMessage, fieldClass } from "./ui";

/** The services offered here, the one that can be tried for nothing first. The rest are in Settings. */
const SERVICES = [
  { id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/settings/keys" },
  { id: "anthropic", name: "Anthropic", url: "https://console.anthropic.com/settings/keys" },
  { id: "openai", name: "OpenAI", url: "https://platform.openai.com/api-keys" },
  { id: "google", name: "Google", url: "https://aistudio.google.com/apikey" },
  { id: "deepseek", name: "DeepSeek", url: "https://platform.deepseek.com/api_keys" },
] as const;
const PULL = "ollama pull qwen2.5-coder:7b";

type Trouble = Exclude<KeyVerdict["status"], "ok"> | "shape";

function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
      {children}
      <ExternalLink size={12} aria-hidden />
    </a>
  );
}

const STEPS = "list-decimal space-y-3 pl-5 text-read marker:font-semibold marker:text-ink-soft";

/** A key for an online service: where to get one, and a check that it works before it is kept. */
function OnlineService({ onConnected }: { onConnected: () => void }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api)!;
  const refreshModel = useStore((s) => s.refreshModel);
  const refreshSetup = useStore((s) => s.refreshSetup);
  const [service, setService] = useState<(typeof SERVICES)[number]>(SERVICES[0]);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<{ kind: Trouble; detail: string } | null>(null);
  const [error, setError] = useState("");
  const { name } = service;

  const connect = async (check: boolean) => {
    setBusy(true);
    setTrouble(null);
    setError("");
    try {
      if (check) {
        const verdict = await api.checkKey(service.id, key.trim());
        if (verdict.status !== "ok") {
          setTrouble({ kind: verdict.status, detail: verdict.detail });
          return;
        }
      }
      await api.setKey(service.id, key.trim());
      // It was picked here, so it is used even where something else could answer.
      await api.switchProvider(service.id);
      await Promise.all([refreshModel(), refreshSetup()]);
      setKey("");
      onConnected();
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) setTrouble({ kind: "shape", detail: "" });
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p id="welcome-service" className="mb-1.5 font-semibold">{t("welcome.model.service")}</p>
        <div role="radiogroup" aria-labelledby="welcome-service" className="flex flex-wrap gap-1.5">
          {SERVICES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={entry.id === service.id}
              disabled={busy}
              onClick={() => {
                setService(entry);
                setKey("");
                setTrouble(null);
                setError("");
              }}
              className="h-8 cursor-pointer rounded-md border border-line-strong bg-raised px-3 hover:bg-hover aria-checked:border-accent aria-checked:bg-accent-wash aria-checked:font-semibold"
            >
              {entry.name}
            </button>
          ))}
        </div>
        <p className="mt-2 text-ink-soft">{t(`welcome.model.about.${service.id}`)}</p>
      </div>

      <ol className={STEPS}>
        <li>
          {t("welcome.model.step1", { name })}
          <br />
          <OutLink href={service.url}>{t("welcome.model.openPage", { name })}</OutLink>
        </li>
        <li>{t("welcome.model.step2")}</li>
        <li>
          {t("welcome.model.step3")}
          <form
            className="mt-1.5 flex flex-wrap gap-2"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void connect(true);
            }}
          >
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setTrouble(null);
                setError("");
              }}
              aria-label={t("welcome.model.keyLabel", { name })}
              placeholder={t("welcome.model.paste")}
              className={`${fieldClass} h-8 min-w-48 flex-1 py-0 font-mono`}
            />
            <Button type="submit" variant="primary" className="h-8" disabled={busy || !key.trim()}>
              {t(busy ? "welcome.model.checking" : "welcome.model.check")}
            </Button>
          </form>
        </li>
      </ol>

      {trouble && (
        <div role="alert" className="rounded-lg bg-fail-wash px-3 py-2 text-fail">
          <p>{t(`welcome.model.result.${trouble.kind}`, { name })}</p>
          {trouble.detail && (
            <details className="mt-1 text-small text-ink-soft">
              <summary className="w-fit cursor-pointer">{t("failure.detail")}</summary>
              <p className="selectable mt-1 font-mono [overflow-wrap:anywhere]">{trouble.detail}</p>
            </details>
          )}
          {trouble.kind !== "rejected" && trouble.kind !== "shape" && (
            <Button className="mt-2" disabled={busy} onClick={() => void connect(false)}>{t("welcome.model.saveAnyway")}</Button>
          )}
        </div>
      )}
      {error && <p role="alert" className="rounded-lg bg-fail-wash px-3 py-2 text-fail">{error}</p>}

      <details className="rounded-lg border border-line px-3 py-2">
        <summary className="cursor-pointer font-medium">{t("welcome.model.whatKey")}</summary>
        <div className="mt-2 space-y-2 text-ink-soft">
          <p>{t("welcome.model.keyIs")}</p>
          <p>{t("welcome.model.keyCost")}</p>
          <p>{t("welcome.model.keySent")}</p>
        </div>
      </details>
      <p className="text-small text-ink-soft">{t("welcome.model.more")}</p>
    </div>
  );
}

/** A model on this computer, through Ollama. */
function LocalModel({ onConnected }: { onConnected: () => void }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api)!;
  const refreshModel = useStore((s) => s.refreshModel);
  const refreshSetup = useStore((s) => s.refreshSetup);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [said, setSaid] = useState("");

  const check = async () => {
    setBusy(true);
    setSaid("");
    try {
      const found = await api.setupStatus();
      if (!found.ollama_running) setSaid(t("welcome.model.ollamaDown"));
      else if (found.ollama_empty) setSaid(t("welcome.model.ollamaEmpty"));
      else {
        await api.switchProvider("ollama");
        await Promise.all([refreshModel(), refreshSetup()]);
        onConnected();
      }
    } catch (e) {
      setSaid(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <ol className={STEPS}>
        <li>
          {t("welcome.model.ollama1")}
          <br />
          <OutLink href="https://ollama.com/download">{t("welcome.model.ollamaPage")}</OutLink>
        </li>
        <li>
          {t("welcome.model.ollama2")}
          <span className="mt-1.5 flex flex-wrap items-center gap-2">
            <code className="selectable rounded-md bg-code px-2.5 py-1 font-mono text-small">{PULL}</code>
            <Button
              onClick={() =>
                void navigator.clipboard?.writeText(PULL).then(
                  () => setCopied(true),
                  () => { /* no clipboard here: the line can still be selected */ },
                )
              }
            >
              {t(copied ? "welcome.model.copied" : "welcome.model.copy")}
            </Button>
          </span>
        </li>
        <li>
          {t("welcome.model.ollama3")}
          <br />
          <Button variant="primary" className="mt-1.5 h-8" disabled={busy} onClick={() => void check()}>
            {t(busy ? "welcome.model.checking" : "welcome.model.ollamaCheck")}
          </Button>
        </li>
      </ol>
      {said && <p role="alert" className="rounded-lg bg-wait-wash px-3 py-2 text-wait">{said}</p>}
    </div>
  );
}

/** Give the team a model to think with; says so when there already is one. */
export function ConnectModel() {
  const { t } = useTranslation();
  const setup = useStore((s) => s.setup);
  const model = useStore((s) => s.model);
  const refreshSetup = useStore((s) => s.refreshSetup);
  const [how, setHow] = useState<"online" | "local">("online");
  const [another, setAnother] = useState(false);

  // Something may have changed outside the app, such as Ollama being started.
  useEffect(() => {
    void refreshSetup();
    const again = () => void refreshSetup();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [refreshSetup]);

  if (!setup) return <p role="status" className="text-ink-soft">{t("model.loading")}</p>;
  if (setup.ready && !another) {
    const id = model?.provider ?? setup.active_provider;
    const name = id === "ollama" ? "Ollama" : id === "auto" ? t("model.auto")
      : SERVICES.find((entry) => entry.id === id)?.name ?? model?.provider_label ?? id;
    return (
      <div role="status" className="rounded-lg border border-line-strong bg-surface px-4 py-3">
        <p className="flex items-center gap-2 text-read font-semibold text-done">
          <CheckCircle2 size={17} aria-hidden className="shrink-0" />
          {t("welcome.model.ready", { name })}
        </p>
        <p className="mt-1 text-ink-soft">{t("welcome.model.readyHint")}</p>
        <Button className="mt-3" onClick={() => setAnother(true)}>{t("welcome.model.another")}</Button>
      </div>
    );
  }
  const connected = () => setAnother(false);
  return (
    <div className="flex flex-col gap-5">
      <div role="radiogroup" aria-label={t("welcome.model.how")} className="grid gap-2 sm:grid-cols-2">
        <Choice name="welcome-how" checked={how === "online"} onPick={() => setHow("online")} title={t("welcome.model.online")} hint={t("welcome.model.onlineHint")} />
        <Choice name="welcome-how" checked={how === "local"} onPick={() => setHow("local")} title={t("welcome.model.local")} hint={t("welcome.model.localHint")} />
      </div>
      {how === "online" ? <OnlineService onConnected={connected} /> : <LocalModel onConnected={connected} />}
    </div>
  );
}
