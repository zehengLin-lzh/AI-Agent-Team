import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { shortCount, usedTokens } from "../state/timeline";
import { ModelPicker } from "./ModelPicker";

const DOT = {
  ok: "text-done",
  connecting: "text-run",
  offline: "text-fail",
  unauthorized: "text-fail",
  failed: "text-fail",
} as const;

/** The strip along the bottom: is the backend there, which model, how much is going on. */
export function StatusBar() {
  const { t } = useTranslation();
  const connection = useStore((s) => s.connection);
  // Tasks that wait for an answer are counted in the window title, not here.
  const running = useStore((s) => s.tasks.filter((task) => task.status === "running").length);
  const queued = useStore((s) => s.tasks.filter((task) => task.status === "queued").length);
  const tokens = useStore((s) => (s.selected ? usedTokens(s.timelines[s.selected]) : null));

  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 overflow-hidden border-t border-line bg-surface px-3 text-small text-ink-soft">
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <span
          aria-hidden
          className={`inline-block size-[0.4375rem] rounded-full bg-current ${DOT[connection]} ${
            connection === "connecting" ? "breathe" : ""
          }`}
        />
        {/* A narrow window keeps the dot and gives the words' room to the rest. */}
        <span className="max-[32rem]:sr-only">{t(`bar.${connection}`)}</span>
      </span>
      <ModelPicker />
      {running + queued > 0 && (
        <span className="min-w-0 truncate">
          {[running > 0 && t("bar.running", { count: running }), queued > 0 && t("bar.queued", { count: queued })]
            .filter(Boolean)
            .join(t("bar.and"))}
        </span>
      )}
      {tokens != null && (
        <span className="ml-auto shrink-0 font-mono" title={t("bar.tokens", { count: tokens, formatParams: { count: {} } })}>
          {/* The sentence on a window with room for it, the bare figure on a narrow one. */}
          <span className="max-[32rem]:hidden">{t("bar.tokens", { count: tokens, formatParams: { count: {} } })}</span>
          <span className="hidden max-[32rem]:inline">{shortCount(tokens)}</span>
        </span>
      )}
    </footer>
  );
}
