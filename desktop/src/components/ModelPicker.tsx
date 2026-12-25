import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import type { ProviderInfo } from "../types";
import { errorMessage } from "./ui";

// Sits in the status bar: quiet until pointed at.
const selectClass =
  "h-5 min-w-0 max-w-[13rem] cursor-pointer truncate rounded bg-transparent bg-[image:var(--chevron)] bg-[length:0.8rem] bg-[right_0.15rem_center] bg-no-repeat pl-1.5 pr-5 text-small text-ink-soft hover:bg-hover hover:text-ink";

export function ModelPicker() {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const model = useStore((s) => s.model);
  const refreshModel = useStore((s) => s.refreshModel);
  const refreshSetup = useStore((s) => s.refreshSetup);
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Read again whenever the setup was checked (at the start, after a key was
  // added or removed, after a switch) and each time the list is opened. An
  // open list cannot change, so what it shows has to be there beforehand.
  const setup = useStore((s) => s.setup);
  const asking = useRef(false);
  const loadProviders = useCallback(() => {
    if (!api || asking.current) return;
    asking.current = true;
    api.providers()
      .then(setProviders, () => undefined)
      .finally(() => { asking.current = false; });
  }, [api]);
  useEffect(loadProviders, [loadProviders, setup]);

  if (!api || !model) return null;

  const change = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      await refreshModel();
      // The new source may not be able to answer: the notice above the page says so.
      void refreshSetup();
    } catch (e) {
      setError(t("model.switchFailed", { reason: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  // "auto" is the app's own word, so it is translated; every other source
  // goes by the label the backend gives it, or its name.
  const labelOf = (name: string, label?: string) => (name === "auto" ? t("model.auto") : label || name);
  const options: { name: string; label: string; note?: string }[] = providers?.length
    ? providers.map((p) => ({
        name: p.name,
        // A source with no key, or one that is not running, says so before it is picked.
        label: p.status === "ok" ? labelOf(p.name, p.label) : t("model.notReady", { name: labelOf(p.name, p.label) }),
        note: p.note,
      }))
    : [{ name: model.provider, label: labelOf(model.provider, model.provider_label) }];
  const active = options.find((o) => o.name === model.provider);
  // With "auto" the model is whichever the answering source uses.
  const automatic = model.provider === "auto";
  const modelNames = model.models.map((m) => m.name);
  if (!modelNames.includes(model.active_model)) modelNames.unshift(model.active_model);
  const short = (name: string) => name.split("/").pop() ?? name;
  const { tiers } = model;
  const byAgent = tiers && !model.picked;
  const mix = tiers ? [...new Set([tiers.fast, tiers.reasoning].map(short))].join(" / ") : "";

  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <select
        aria-label={t("model.provider")}
        className={selectClass}
        value={model.provider}
        disabled={busy}
        title={automatic ? [t("model.autoHint"), active?.note].filter(Boolean).join(" ") : active?.note}
        onFocus={loadProviders}
        onMouseDown={loadProviders}
        onChange={(e) => void change(() => api.switchProvider(e.target.value))}
      >
        {options.map((o) => (
          <option key={o.name} value={o.name}>
            {o.label}
          </option>
        ))}
      </select>
      {!automatic && (
        <select
          aria-label={t("model.model")}
          className={selectClass}
          value={byAgent ? "" : model.active_model}
          disabled={busy}
          title={byAgent ? t("model.byAgentHint", tiers) : t("model.pickedHint", { model: model.active_model })}
          onChange={(e) => void change(() => (e.target.value ? api.switchModel(e.target.value) : api.unpickModel()))}
        >
          {tiers && <option value="">{t("model.byAgent", { mix })}</option>}
          {modelNames.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      )}
      {error && (
        <span role="alert" className="min-w-0 shrink-[100] truncate text-fail" title={error}>
          {error}
        </span>
      )}
    </div>
  );
}
