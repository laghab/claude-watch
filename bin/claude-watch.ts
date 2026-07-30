#!/usr/bin/env node
import fs from "node:fs";
import { exec } from "node:child_process";
import { DB_PATH } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { ingestAll } from "../src/ingest.ts";
import { createServer, getConfiguredPort } from "../src/server.ts";

function openBrowser(url: string) {
  const platform = process.platform;
  const cmd = platform === "darwin" ? `open "${url}"` : platform === "win32" ? `start "" "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {
    // Best-effort — if this fails, the URL is still printed to the console.
  });
}

function main() {
  const isFirstRun = !fs.existsSync(DB_PATH);
  if (isFirstRun) {
    console.log("claude-watch: first run detected — scanning Claude Code history...");
  }

  const db = openDb();
  const { filesScanned, newRecords } = ingestAll(db);
  console.log(`claude-watch: ingested ${newRecords} usage record(s) from ${filesScanned} log file(s).`);

  const port = getConfiguredPort();
  const server = createServer(db);

  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}`;
    console.log(`claude-watch: dashboard running at ${url}`);
    console.log("claude-watch: local machine only — no VPS, no background service. Press Ctrl+C to stop.");
    openBrowser(url);
  });

  function shutdown() {
    console.log("\nclaude-watch: shutting down...");
    server.close(() => {
      db.close();
      process.exit(0);
    });
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main();
