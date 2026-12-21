import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// One page per server route, each a static index.html. Absolute asset paths load the same with or without a trailing slash.
const pages = ["index.html", "activate/index.html", "oauth/authorize/index.html"];

export default defineConfig({
  plugins: [react()],
  base: "/",
  build: {
    rollupOptions: { input: pages },
  },
  test: { environment: "jsdom" },
});
