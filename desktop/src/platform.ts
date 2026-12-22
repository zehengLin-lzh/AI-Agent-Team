import type { Backend } from "./types";

const URL_KEY = "matAgent.backendUrl";
const TOKEN_KEY = "matAgent.backendToken";

/**
 * Where the backend is. In a browser this is, in order: what the user saved
 * in Settings, VITE_BACKEND_URL, the page's own origin when the backend is
 * serving this UI at /app, or the default local port.
 */
export async function resolveBackend(): Promise<Backend> {
  const saved = localStorage.getItem(URL_KEY);
  const fromEnv = import.meta.env.VITE_BACKEND_URL as string | undefined;
  const sameOrigin = location.pathname.startsWith("/app") ? location.origin : undefined;
  const url = (saved || fromEnv || sameOrigin || "http://localhost:8000").replace(/\/+$/, "");
  return { url, token: localStorage.getItem(TOKEN_KEY) ?? "" };
}

export function saveBackend(backend: Backend): void {
  localStorage.setItem(URL_KEY, backend.url.replace(/\/+$/, ""));
  localStorage.setItem(TOKEN_KEY, backend.token);
}

/** Whether the connection is chosen by the user (browser) rather than given by a shell. */
export const backendIsEditable = true;

/** A browser cannot reveal a folder's real path, so there the path is typed. */
export const canPickDirectory = false;

export async function pickDirectory(): Promise<string | null> {
  return null;
}
