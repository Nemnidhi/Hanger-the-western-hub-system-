import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyTheme, savedTheme } from "./Shell";
import { registerServiceWorker, watchInstall } from "./notify";
import "./styles.css";
import "./commerce.css";
import "./shell.css";
import "./polish.css";

applyTheme(savedTheme());
watchInstall();
registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
