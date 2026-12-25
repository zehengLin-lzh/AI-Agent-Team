import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Relative asset paths: the same build is served by the backend at /app
  // and loaded from disk by the desktop shell.
  base: "./",
  plugins: [react(), tailwindcss()],
  server: { port: 5173, strictPort: true },
  // styles.css is read as text by its own test; other CSS stays out of the tests.
  test: { environment: "jsdom", globals: false, css: { include: [/styles\.css/] } },
});
