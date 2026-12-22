import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import type { ProviderInfo } from "../types";
import { errorMessage } from "./ui";

// Sits in the status bar: quiet until pointed at.
const selectClass =
  "max-w-[13rem] truncate rounded border border-transparent bg-transparent px-1 py-0.5 text-[13px] text-ink-soft hover:border-line hover:text-ink cursor-pointer";

export function ModelPicker() {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const model = useStore((s) => s.model);
  const refreshModel = useStore((s) => s.refreshModel);
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!api || !model) return null;

  // Listing providers health-checks each one, so it waits until asked for.
  const loadProviders = () => {
    if (providers) return;
    api.providers().then(setProviders, () => setProviders([]));
  };

  const change = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      await refreshModel();
    } catch (e) {
      setError(t("model.switchFailed", { reason: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  const providerNames = providers?.length ? providers.map((p) => p.name) : [model.provider];
  const modelNames = model.models.map((m) => m.name);
  if (!modelNames.includes(model.active_model)) modelNames.unshift(model.active_model);

  return (
    <div className="flex min-w-0 items-center gap-1">
      <select
        aria-label={t("model.provider")}
        className={selectClass}
        value={model.provider}
        disabled={busy}
        onFocus={loadProviders}
        onMouseDown={loadProviders}
        onChange={(e) => void change(() => api.switchProvider(e.target.value))}
      >
        {providerNames.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <select
        aria-label={t("model.model")}
        className={selectClass}
        value={model.active_model}
        disabled={busy}
        onChange={(e) => void change(() => api.switchModel(e.target.value))}
      >
        {modelNames.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {error && (
        <span role="alert" className="truncate text-[13px] text-fail" title={error}>
          {error}
        </span>
      )}
    </div>
  );
}
