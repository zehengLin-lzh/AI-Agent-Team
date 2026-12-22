import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { getLanguageChoice, setLanguageChoice, type LanguageChoice } from "../i18n";
import { backendIsEditable } from "../platform";
import { useStore } from "../state/store";
import type { KeyStatus } from "../types";
import { Button, errorMessage, fieldClass } from "./ui";

function KeyRow({ entry, onChange }: { entry: KeyStatus; onChange: (keys: KeyStatus[]) => void }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api)!;
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (action: () => Promise<KeyStatus[]>) => {
    setBusy(true);
    setError("");
    try {
      onChange(await action());
      setValue("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="border-t border-line py-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-bold">{entry.provider}</span>
        <span className={`font-mono text-sm ${entry.set ? "text-done" : "text-ink-soft"}`}>
          {entry.set ? entry.masked : t("settings.notSet")}
        </span>
        {entry.url && (
          <a href={entry.url} target="_blank" rel="noreferrer noopener" className="ml-auto text-sm text-accent underline">
            {t("settings.getKey")}
          </a>
        )}
      </div>
      <form
        className="mt-2 flex flex-wrap gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void run(() => api.setKey(entry.provider, value));
        }}
      >
        <input
          type="password"
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label={`${entry.provider} — ${t("settings.keyPlaceholder")}`}
          placeholder={t("settings.keyPlaceholder")}
          className={`${fieldClass} min-w-0 flex-1 font-mono text-sm`}
        />
        <Button type="submit" disabled={busy || !value.trim()}>
          {t("settings.saveKey")}
        </Button>
        {entry.set && (
          <Button variant="danger" disabled={busy} onClick={() => void run(() => api.deleteKey(entry.provider))}>
            {t("settings.remove")}
          </Button>
        )}
      </form>
      {error && (
        <p role="alert" className="mt-1 text-sm text-fail">
          {error}
        </p>
      )}
    </li>
  );
}

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const backend = useStore((s) => s.backend);
  const api = useStore((s) => s.api);
  const connected = useStore((s) => s.connection === "ok");
  const setBackend = useStore((s) => s.setBackend);

  const [language, setLanguage] = useState<LanguageChoice>(getLanguageChoice());
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [keys, setKeys] = useState<KeyStatus[] | null>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setUrl(backend?.url ?? "");
    setToken(backend?.token ?? "");
    setKeys(null);
    if (api && connected) api.keys().then(setKeys, () => setKeys(null));
  }, [open, backend, api, connected]);

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="settings-title"
      className="m-auto max-h-[90vh] w-[min(40rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/40"
    >
      <header className="sticky top-0 flex items-center justify-between border-b border-line bg-surface px-5 py-3">
        <h2 id="settings-title" className="text-xl font-bold">
          {t("settings.title")}
        </h2>
        <Button onClick={onClose}>{t("settings.close")}</Button>
      </header>

      <div className="flex flex-col gap-7 px-5 py-5">
        <section>
          <label className="flex flex-col gap-1">
            <span className="font-bold">{t("settings.language")}</span>
            <select
              value={language}
              onChange={(e) => {
                const choice = e.target.value as LanguageChoice;
                setLanguage(choice);
                setLanguageChoice(choice);
              }}
              className={`${fieldClass} max-w-xs`}
            >
              <option value="system">{t("settings.system")}</option>
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </label>
        </section>

        {backendIsEditable && (
          <section>
            <h3 className="mb-2 font-bold">{t("settings.connection")}</h3>
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void setBackend({ url: url.trim(), token: token.trim() });
              }}
            >
              <label className="flex flex-col gap-1">
                <span>{t("settings.url")}</span>
                <input
                  required
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  spellCheck={false}
                  className={`${fieldClass} font-mono text-sm`}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span>{t("settings.token")}</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className={`${fieldClass} font-mono text-sm`}
                />
                <span className="text-sm text-ink-soft">{t("settings.tokenHint")}</span>
              </label>
              <div>
                <Button type="submit" variant="primary">
                  {t("settings.save")}
                </Button>
              </div>
            </form>
          </section>
        )}

        <section>
          <h3 className="font-bold">{t("settings.keys")}</h3>
          <p className="mb-2 text-sm text-ink-soft">{t("settings.keysHint")}</p>
          {keys ? (
            <ul>
              {keys.map((entry) => (
                <KeyRow key={entry.provider} entry={entry} onChange={setKeys} />
              ))}
            </ul>
          ) : (
            <p className="text-ink-soft">{connected ? t("model.loading") : t("settings.keysUnavailable")}</p>
          )}
        </section>
      </div>
    </dialog>
  );
}
