import { defineConfig } from "@rsbuild/core";
import { pluginReact } from "@rsbuild/plugin-react";

export default defineConfig({
  plugins: [
    pluginReact(),
  ],
  source: {
    entry: {
      index: "./src/main.tsx",
    },
  },
  html: {
    template: "./src/index.html",
  },
  output: {
    distPath: {
      root: "dist/public",
    },
  },
  server: {
    proxy: {
      "/api": process.env.WORKSPACES_API ?? "http://127.0.0.1:8080",
    },
  },
});
