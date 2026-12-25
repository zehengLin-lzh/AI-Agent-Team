import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { NewProject } from "../api/client";
import { canPickDirectory, pickDirectory } from "../platform";
import { useStore } from "../state/store";
import { Problem } from "./pageParts";
import { Button, fieldClass } from "./ui";

type Source = "local" | "git";

/** "shop-api" from "https://github.com/acme/shop-api.git", for the folder a clone is put in. */
export function repoNameOf(url: string): string {
  return url.trim().replace(/[\\/]+$/, "").replace(/\.git$/i, "").split(/[\\/:]/).pop() ?? "";
}

/** One of two choices, with a line on what it means. */
function Choice({
  name,
  checked,
  onPick,
  title,
  hint,
}: {
  name: string;
  checked: boolean;
  onPick: () => void;
  title: string;
  hint: string;
}) {
  return (
    <label
      className={`flex cursor-pointer gap-2.5 rounded-lg border px-3 py-2 ${
        checked ? "border-accent bg-accent-wash" : "border-line-strong bg-raised hover:bg-hover"
      }`}
    >
      <input type="radio" name={name} checked={checked} onChange={onPick} className="mt-0.5 shrink-0 accent-[var(--accent-solid)]" />
      <span className="min-w-0">
        <span className="block font-medium">{title}</span>
        <span className="block text-small text-ink-soft">{hint}</span>
      </span>
    </label>
  );
}

/**
 * Bring a project in: a folder already on this machine, or a repository to
 * clone. It also asks, once, whether Carma Doc should read the project now;
 * the basic rules are read either way, since that takes no model.
 */
export function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const importProject = useStore((s) => s.importProject);
  const openProject = useStore((s) => s.openProject);
  const [source, setSource] = useState<Source>("local");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [dest, setDest] = useState("");
  const [analyze, setAnalyze] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    // Each opening starts clean; the choice of source is kept, the rest is not.
    setPath("");
    setUrl("");
    setDest("");
    setAnalyze(true);
    setError(null);
    setBusy(false);
  }, [open]);
  useEffect(() => {
    if (open) first.current?.focus();
  }, [open, source]);
  useEffect(() => {
    if (!open || busy) return;
    // Heard on the document: after a failed import the focus may be on nothing in the dialog.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const project: NewProject | null =
    source === "local"
      ? path.trim() ? { source, path: path.trim(), analyze } : null
      : url.trim() && dest.trim() ? { source, url: url.trim(), dest: dest.trim(), analyze } : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await importProject(project);
      onClose();
      openProject(created.id, "rules");
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  const pick = async (startAt: string, then: (picked: string) => void) => {
    const picked = await pickDirectory(startAt.trim() || undefined);
    if (picked) then(picked);
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/45 px-4 py-[8vh]"
      onMouseDown={(e) => {
        // A clone under way is not abandoned by a stray click.
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-busy={busy}
        onSubmit={submit}
        className="w-full max-w-[34rem] rounded-xl border border-line-strong bg-surface text-ink shadow-pop"
      >
        <header className="flex h-11 items-center border-b border-line px-4">
          <h2 id={`${id}-title`} className="text-title font-semibold">{t("import.title")}</h2>
        </header>

        <div className="flex flex-col gap-4 px-4 py-4">
          <div role="radiogroup" aria-label={t("import.source")} className="flex h-8 items-stretch self-start rounded-md border border-line-strong bg-raised p-0.5">
            {(["local", "git"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={source === kind}
                disabled={busy}
                onClick={() => {
                  setSource(kind);
                  setError(null);
                }}
                className="cursor-pointer rounded px-3 text-small text-ink-soft aria-checked:bg-accent-wash aria-checked:font-medium aria-checked:text-ink"
              >
                {t(`import.${kind}`)}
              </button>
            ))}
          </div>

          {source === "local" ? (
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t("import.folder")}</span>
              <span className="flex gap-2">
                <input
                  ref={first}
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  disabled={busy}
                  spellCheck={false}
                  placeholder={t("import.folderPlaceholder")}
                  className={`${fieldClass} font-mono text-small`}
                />
                {canPickDirectory && (
                  <Button className="shrink-0" disabled={busy} onClick={() => void pick(path, setPath)}>
                    {t("import.choose")}
                  </Button>
                )}
              </span>
              <span className="text-small text-ink-soft">{t("import.folderHint")}</span>
            </label>
          ) : (
            <>
              <label className="flex flex-col gap-1">
                <span className="font-medium">{t("import.url")}</span>
                <input
                  ref={first}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  disabled={busy}
                  spellCheck={false}
                  placeholder="https://github.com/acme/shop-api.git"
                  className={`${fieldClass} font-mono text-small`}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium">{t("import.dest")}</span>
                <span className="flex gap-2">
                  <input
                    value={dest}
                    onChange={(e) => setDest(e.target.value)}
                    disabled={busy}
                    spellCheck={false}
                    placeholder={t("import.destPlaceholder")}
                    className={`${fieldClass} font-mono text-small`}
                  />
                  {canPickDirectory && (
                    <Button
                      className="shrink-0"
                      disabled={busy}
                      // The picker gives the folder to clone under; the clone gets a folder of its own inside it.
                      onClick={() => void pick("", (picked) => setDest([picked.replace(/[\\/]+$/, ""), repoNameOf(url)].filter(Boolean).join("/")))}
                    >
                      {t("import.choose")}
                    </Button>
                  )}
                </span>
                <span className="text-small text-ink-soft">{t("import.gitHint")}</span>
              </label>
            </>
          )}

          <fieldset disabled={busy} className="flex flex-col gap-2">
            <legend className="mb-2 font-medium">{t("import.ask")}</legend>
            <Choice name={`${id}-analyze`} checked={analyze} onPick={() => setAnalyze(true)} title={t("import.now")} hint={t("import.nowHint")} />
            <Choice name={`${id}-analyze`} checked={!analyze} onPick={() => setAnalyze(false)} title={t("import.later")} hint={t("import.laterHint")} />
            <p className="text-small text-ink-soft">{t("import.either")}</p>
          </fieldset>

          {error != null && <Problem error={error} />}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
          {busy && (
            <span role="status" className="mr-auto text-small text-ink-soft">
              {t(source === "git" ? "import.cloning" : "import.importing")}
            </span>
          )}
          <Button disabled={busy} onClick={onClose}>{t("import.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!project || busy}>
            {t("import.submit")}
          </Button>
        </footer>
      </form>
    </div>
  );
}
