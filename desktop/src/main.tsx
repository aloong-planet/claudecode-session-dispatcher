import { ThemeProvider } from "@aloong-planet/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("the page has no #root element");

createRoot(root).render(
  <StrictMode>
    <ThemeProvider theme="purple" mode="light">
      <App />
    </ThemeProvider>
  </StrictMode>,
);
