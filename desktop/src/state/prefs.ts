/** How large the interface is drawn. Small is the default, dense like an editor. */
export type TextSize = "small" | "medium" | "large";
export const TEXT_SIZES: readonly TextSize[] = ["small", "medium", "large"];

const KEY = "matAgent.textSize";

export function loadTextSize(): TextSize {
  const saved = localStorage.getItem(KEY);
  return saved === "medium" || saved === "large" ? saved : "small";
}

/** Every size in the stylesheet is in rem, so the root size moves them all. */
export function applyTextSize(size: TextSize): void {
  if (size === "small") delete document.documentElement.dataset.text;
  else document.documentElement.dataset.text = size;
}

export function saveTextSize(size: TextSize): void {
  if (size === "small") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, size);
  applyTextSize(size);
}
