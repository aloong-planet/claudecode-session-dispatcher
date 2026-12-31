// What the end-to-end cases of more than one feature read from the app's window and ask of it.

import type { Run } from "./run.ts";

/** The labels of the sidebar's rows, top to bottom. */
export const ROW_LABELS = "return [...document.querySelectorAll('button.swdesk-row')].map((row) => row.getAttribute('aria-label'))";

/** Starts a dispatcher through the app's own command, as its creation card does. */
export async function startDispatcher(run: Run, folder: string, name: string): Promise<void> {
  await run.driver.execute(
    "return window.__TAURI_INTERNALS__.invoke('start_dispatcher', { path: arguments[0], name: arguments[1], cols: 100, rows: 30 })",
    folder,
    name,
  );
}

/** Types `text` into the terminal the window shows. */
export async function typeInTerminal(run: Run, text: string): Promise<void> {
  await run.driver.execute(
    "document.querySelector('.xterm-helper-textarea').dispatchEvent(new InputEvent('input', { data: arguments[0], inputType: 'insertText', bubbles: true, composed: true }))",
    text,
  );
}

/** Clicks the element of `role` in the window whose text is `text`, as a pointer would. */
export async function clickText(run: Run, role: string, text: string): Promise<void> {
  await run.driver.execute(
    "document.querySelector('[data-e2e-target]')?.removeAttribute('data-e2e-target'); [...document.querySelectorAll(`[role=\"${arguments[0]}\"], ${arguments[0]}`)].find((element) => element.textContent === arguments[1]).setAttribute('data-e2e-target', '')",
    role,
    text,
  );
  await run.driver.click("[data-e2e-target]");
}

/** Clicks the drop-down named `label` in the settings card. */
export async function clickDropDown(run: Run, label: string): Promise<void> {
  await run.driver.execute(
    "document.querySelector('[data-e2e-target]')?.removeAttribute('data-e2e-target'); [...document.querySelectorAll('[role=combobox]')].find((box) => document.getElementById(box.getAttribute('aria-labelledby'))?.textContent === arguments[0]).setAttribute('data-e2e-target', '')",
    label,
  );
  await run.driver.click("[data-e2e-target]");
}

/** A script returning what the drop-down named `label` in the settings card shows. */
export function dropDownShown(label: string): string {
  return `return [...document.querySelectorAll('[role=combobox]')].find((box) => document.getElementById(box.getAttribute('aria-labelledby'))?.textContent === ${JSON.stringify(label)})?.textContent ?? null`;
}

/** The options of the newest list: in the hidden window a closed one's leaving animation never ends, so it stays in the page. */
export const NEWEST_OPTIONS =
  "return [...([...document.querySelectorAll('[role=listbox]')].at(-1)?.querySelectorAll('[role=option]') ?? [])].map((option) => option.textContent)";
