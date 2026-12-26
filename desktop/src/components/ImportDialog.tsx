import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { NewProject } from "../api/client";
import { canPickDirectory, pickDirectory } from "../platform";
import { useStore } from "../state/store";
import { Problem } from "./pageParts";
import { Button, fieldClass } from "./ui";

type Source = "local" | "git" | "new";

/** "shop-api" from "https://github.com/acme/shop-api.git", for the folder a clone is put in. */
export function repoNameOf(url: string): string {
  return url.trim().replace(/[\\/]+$/, "").replace(/\.git$/i, "").split(/[\\/:]/).pop() ?? "";
}

/** What Tab stops at inside the dialog, in order. A group of radio buttons is one stop: the one that is checked. */
function focusable(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  const all = [...root.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]")].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && !el.closest("fieldset[disabled]"),
  );
  return all.filter((el) => {
    if (!(el instanceof HTMLInputElement) || el.type !== "radio") return true;
    const group = all.filter((other) => other instanceof HTMLInputElement && other.type === "radio" && other.name === el.name);
    return el.checked || (!group.some((other) => (other as HTMLInputElement).checked) && group[0] === el);
  });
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
 * Bring a project in: a folder already on this machine, a repository to
 * clone, or a new empty folder. Opened from a chat's plan, it goes back there
 * with the project picked. For what has files in it it also asks, once, whether Carma Doc should read the project now;
 * the basic rules are read either way, since that takes no model.
 */
export function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const importProject = useStore((s) => s.importProject);
  const openProject = useStore((s) => s.openProject);
  const importFor = useStore((s) => s.importFor);
  const setPlanProject = useStore((s) => s.setPlanProject);
  const [source, setSource] = useState<Source>("local");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [dest, setDest] = useState("");
  const [analyze, setAnalyze] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const first = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLFormElement>(null);

  // What had the keyboard when the dialog opened gets it back when the dialog closes.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    // Each opening starts clean; the choice of source is kept, the rest is not.
    // A plan from a chat is most often for something that does not exist yet.
    if (importFor) setSource("new");
    setPath("");
    setUrl("");
    setDest("");
    setAnalyze(true);
    setError(null);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  useEffect(() => {
    if (!open) return;
    // Tab goes round inside the dialog: the page behind it is not to be reached while it is open.
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const stops = focusable(dialog.current);
      if (stops.length === 0) return;
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const last = stops.length - 1;
      // Left alone while it moves between two stops of the dialog; taken over at the ends, and when focus is outside.
      if (e.shiftKey ? at > 0 : at >= 0 && at < last) return;
      e.preventDefault();
      stops[e.shiftKey ? last : 0].focus();
    };
    document.addEventListener("keydown", onTab);
    return () => document.removeEventListener("keydown", onTab);
  }, [open]);

  if (!open) return null;

  /** Change a field; what the backend said about the old value no longer applies. */
  const edit = (set: (value: string) => void, value: string) => {
    set(value);
    setError(null);
  };

  const project: NewProject | null =
    source === "new" ? (path.trim() ? { source, path: path.trim() } : null)
    : source === "local"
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
      if (importFor) setPlanProject(importFor, created.id);
      else openProject(created.id, "rules");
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
        ref={dialog}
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
            {(["local", "new", "git"] as const).map((kind) => (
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

          {source !== "git" ? (
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t(source === "new" ? "import.newFolder" : "import.folder")}</span>
              <span className="flex gap-2">
                <input
                  ref={first}
                  value={path}
                  onChange={(e) => edit(setPath, e.target.value)}
                  disabled={busy}
                  spellCheck={false}
                  placeholder={t(source === "new" ? "import.newPlaceholder" : "import.folderPlaceholder")}
                  className={`${fieldClass} font-mono text-small`}
                />
                {canPickDirectory && (
                  <Button
                    className="shrink-0"
                    disabled={busy}
                    // For a new project the picker gives the folder it goes in; its own name is typed after that.
                    onClick={() => void pick(source === "new" ? "" : path, (picked) => {
                      edit(setPath, source === "new" ? `${picked.replace(/[\\/]+$/, "")}/` : picked);
                      if (source === "new") first.current?.focus();
                    })}
                  >
                    {t("import.choose")}
                  </Button>
                )}
              </span>
              <span className="text-small text-ink-soft">{t(source === "new" ? "import.newHint" : "import.folderHint")}</span>
            </label>
          ) : (
            <>
              <label className="flex flex-col gap-1">
                <span className="font-medium">{t("import.url")}</span>
                <input
                  ref={first}
                  value={url}
                  onChange={(e) => edit(setUrl, e.target.value)}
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
                    onChange={(e) => edit(setDest, e.target.value)}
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

          {/* An empty folder has nothing to read. */}
          {source !== "new" && <fieldset disabled={busy} className="flex flex-col gap-2">
            <legend className="mb-2 font-medium">{t("import.ask")}</legend>
            <Choice name={`${id}-analyze`} checked={analyze} onPick={() => setAnalyze(true)} title={t("import.now")} hint={t("import.nowHint")} />
            <Choice name={`${id}-analyze`} checked={!analyze} onPick={() => setAnalyze(false)} title={t("import.later")} hint={t("import.laterHint")} />
            <p className="text-small text-ink-soft">{t("import.either")}</p>
          </fieldset>}

          {error != null && <Problem error={error} />}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
          {busy && (
            <span role="status" className="mr-auto text-small text-ink-soft">
              {t(source === "git" ? "import.cloning" : source === "new" ? "import.creating" : "import.importing")}
            </span>
          )}
          <Button disabled={busy} onClick={onClose}>{t("import.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!project || busy}>
            {t(source === "new" ? "import.create" : "import.submit")}
          </Button>
        </footer>
      </form>
    </div>
  );
}
