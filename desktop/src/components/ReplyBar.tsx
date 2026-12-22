import { CornerDownLeft } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, errorMessage } from "./ui";

/** Docked under the conversation while an agent is waiting for an answer. */
export function ReplyBar({
  asker,
  onReply,
}: {
  /** Display name of the agent that asked, when known. */
  asker?: string;
  onReply: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = t("question.replyTo", { agent: asker || t("question.someone") });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onReply(text.trim());
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <div className="flex items-center gap-2 rounded-xl border border-wait-line bg-surface py-1.5 pl-3.5 pr-1.5 shadow-pop focus-within:border-wait">
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={label}
          placeholder={label}
          className="h-7 min-w-0 flex-1 bg-transparent text-read placeholder:text-ink-faint focus-visible:outline-none"
        />
        <Button type="submit" variant="primary" disabled={busy || !text.trim()} className="shrink-0">
          {busy ? t("question.sending") : t("question.send")}
          <CornerDownLeft size={13} aria-hidden />
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1.5 text-small text-fail">
          {error}
        </p>
      )}
    </form>
  );
}
