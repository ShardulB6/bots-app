import { resolve } from "node:path";
import { getRequestListener } from "@hono/node-server";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";
import { openLocalApp } from "./server/local.ts";

export default defineConfig({
  // Managed projects may contain their own tests.
  test: { exclude: [...configDefaults.exclude, "data/**"] },
  server: {
    host: "127.0.0.1",
    port: 4321,
    strictPort: true,
    cors: false,
    fs: { allow: ["web", "shared", "node_modules"].map((dir) => resolve(dir)) },
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "bots-api",
      apply: (_, env) => env.command === "serve" && env.mode !== "test",
      configureServer(server) {
        const { app, close } = openLocalApp(server.config.server.port);
        const handle = getRequestListener(app.fetch);
        server.middlewares.use((req, res, next) =>
          req.url?.startsWith("/api/") ? handle(req, res) : next(),
        );
        server.httpServer?.once("close", close);
      },
    },
  ],
});
