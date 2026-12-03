import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// The frontend runs in a real browser, so that the styles, including the narrow-window rules, are those the app shows.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: { include: ["react", "react/jsx-dev-runtime", "react-dom/client", "vitest-browser-react"] },
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
