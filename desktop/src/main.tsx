import { ThemeProvider } from "@aloong-planet/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { logUncaughtErrors, Part } from "./fault.tsx";
import { installThrowSwitch } from "./throwSwitch.ts";
import "./styles.css";

// Before the first draw, so that an error it throws is logged (session-workspace-part-failures::REQ-005/AC-04).
logUncaughtErrors();
if (import.meta.env.MODE === "e2e") installThrowSwitch();

const root = document.getElementById("root");
if (!root) throw new Error("the page has no #root element");

createRoot(root).render(
  <StrictMode>
    <ThemeProvider theme="purple" mode="light">
      {/* What the window draws outside its parts is contained by the window's own box (session-workspace-part-failures::REQ-005/AC-06). */}
      <Part name="window">{() => <App />}</Part>
    </ThemeProvider>
  </StrictMode>,
);
