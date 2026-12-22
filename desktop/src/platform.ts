import type { Backend } from "./types";

const URL_KEY = "matAgent.backendUrl";
const TOKEN_KEY = "matAgent.backendToken";

/** True inside the desktop shell, which starts the backend itself. */
export const isDesktopApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Whether the connection is chosen by the user (browser) rather than given by the shell. */
export const backendIsEditable = !isDesktopApp;

/** A browser cannot reveal a folder's real path, so there the path is typed. */
export const canPickDirectory = isDesktopApp;

async function invoke<T>(command: string): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(command);
  } catch (error) {
    // The shell reports failures as plain strings.
    throw error instanceof Error ? error : new Error(String(error));
  }
}

/**
 * Where the backend is. In the desktop app the shell answers, once the
 * backend it started is ready (this rejects with the reason if it could not
 * start). In a browser this is, in order: what the user saved in Settings,
 * VITE_BACKEND_URL, the page's own origin when the backend is serving this
 * UI at /app, or the default local port.
 */
export async function resolveBackend(): Promise<Backend> {
  if (isDesktopApp) return invoke<Backend>("backend_info");
  const saved = localStorage.getItem(URL_KEY);
  const fromEnv = import.meta.env.VITE_BACKEND_URL as string | undefined;
  const sameOrigin = location.pathname.startsWith("/app") ? location.origin : undefined;
  const url = (saved || fromEnv || sameOrigin || "http://localhost:8000").replace(/\/+$/, "");
  return { url, token: localStorage.getItem(TOKEN_KEY) ?? "" };
}

/** Desktop app only: start the backend again after it failed to start. */
export async function restartBackend(): Promise<Backend> {
  return invoke<Backend>("restart_backend");
}

export function saveBackend(backend: Backend): void {
  localStorage.setItem(URL_KEY, backend.url.replace(/\/+$/, ""));
  localStorage.setItem(TOKEN_KEY, backend.token);
}

/** Native folder chooser; null when cancelled or unavailable. */
export async function pickDirectory(startAt?: string): Promise<string | null> {
  if (!isDesktopApp) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, defaultPath: startAt || undefined });
  return typeof picked === "string" ? picked : null;
}

/**
 * In the desktop app a link must be handed to the system browser; the app
 * window itself never navigates away.
 */
export function installExternalLinks(): void {
  if (!isDesktopApp) return;
  document.addEventListener("click", (event) => {
    const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!link) return;
    event.preventDefault();
    if (!/^https:\/\//i.test(link.href)) return;
    void import("@tauri-apps/plugin-opener").then(({ openUrl }) => openUrl(link.href));
  });
}

/** Desktop app only: show a folder in the system file manager. */
export async function revealPath(path: string): Promise<void> {
  if (!isDesktopApp) return;
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}
