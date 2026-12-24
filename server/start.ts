import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { openLocalApp } from "./local.ts";

const server = createServer();
const port = 4321;
server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") throw error;
  console.error(`Port ${port} is busy. Stop the other server before starting Bots.`);
  process.exitCode = 1;
});

// Opening SQLite marks interrupted turns as stopped. Claim the port first so a
// second launch cannot mark a running server's turns as interrupted.
server.listen(port, "127.0.0.1", () => {
  const { app, close } = openLocalApp(port);
  app.use("*", serveStatic({ root: "./dist" }));
  server.on("request", getRequestListener(app.fetch));
  console.log(`Open http://127.0.0.1:${port} in your browser. Press Ctrl+C to stop Bots.`);

  function stop() {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    server.close();
    server.closeAllConnections();
    close();
  }
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
});
