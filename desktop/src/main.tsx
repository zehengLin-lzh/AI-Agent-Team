import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./i18n";
import "./styles.css";
import { App } from "./components/App";
import { installExternalLinks } from "./platform";
import { applyTextSize, loadTextSize } from "./state/prefs";

installExternalLinks();
applyTextSize(loadTextSize());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
