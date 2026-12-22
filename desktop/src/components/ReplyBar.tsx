import { Send } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, errorMessage, fieldClass } from "./ui";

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
    <form onSubmit={submit} className="shrink-0 border-t border-wait bg-wait-wash px-5 py-3 sm:px-8">
      <div className="flex max-w-[76ch] gap-2">
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={label}
          placeholder={label}
          className={`${fieldClass} text-base`}
        />
        <Button type="submit" variant="primary" disabled={busy || !text.trim()} className="shrink-0">
          <Send size={15} aria-hidden />
          {busy ? t("question.sending") : t("question.send")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-fail">
          {error}
        </p>
      )}
    </form>
  );
}
