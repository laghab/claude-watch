import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { loadConfig } from "./config.ts";
import { ingestAll } from "./ingest.ts";
import {
  computeOverview,
  computeBreakdown,
  computeHistory,
  computeWindowTotal,
  computeDailySeriesByModel,
  computeSessions,
  computeSessionDetail,
  computeDailyBudgetStatus,
  cacheEfficiencyPercent,
} from "./rollups.ts";
import { computeResetWindows } from "./resets.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(payload);
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const url = req.url === "/" ? "/index.html" : req.url ?? "/index.html";
  const safePath = path.normalize(url).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) return false;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return false;

  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

export function createServer(db: DatabaseSync) {
  const config = loadConfig();

  return http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname.startsWith("/api/")) {
      // Keep data fresh on every poll — incremental, so this is cheap.
      ingestAll(db);

      if (url.pathname === "/api/overview") {
        const overview = computeOverview(db);
        const resets = computeResetWindows(db, config);
        const session = resets.session.started
          ? computeWindowTotal(db, resets.session.windowStart!)
          : null;
        const weekly = resets.weekly.started ? computeWindowTotal(db, resets.weekly.windowStart!) : null;
        const dailyBudget = config.weeklyTokenBudget
          ? computeDailyBudgetStatus(db, config.weeklyTokenBudget)
          : null;
        sendJson(res, 200, {
          today: overview.today,
          allTime: overview.allTime,
          session,
          weekly,
          dailyBudget,
          cacheEfficiencyPercent: cacheEfficiencyPercent(overview.allTime),
          budgets: {
            sessionTokenBudget: config.sessionTokenBudget,
            weeklyTokenBudget: config.weeklyTokenBudget,
            sessionPercent:
              config.sessionTokenBudget && session ? (session.totalTokens / config.sessionTokenBudget) * 100 : null,
            weeklyPercent:
              config.weeklyTokenBudget && weekly ? (weekly.totalTokens / config.weeklyTokenBudget) * 100 : null,
          },
          pricingLastUpdated: overview.pricingLastUpdated,
          machineScopeNote: "Totals reflect usage recorded on this machine only.",
        });
        return;
      }

      if (url.pathname === "/api/breakdown") {
        const by = url.searchParams.get("by") === "project" ? "project" : "model";
        sendJson(res, 200, { by, entries: computeBreakdown(db, by) });
        return;
      }

      if (url.pathname === "/api/history") {
        sendJson(res, 200, { entries: computeHistory(db) });
        return;
      }

      if (url.pathname === "/api/timeseries") {
        const days = Math.max(1, Math.min(90, Number(url.searchParams.get("days")) || 30));
        sendJson(res, 200, computeDailySeriesByModel(db, days));
        return;
      }

      if (url.pathname === "/api/sessions") {
        sendJson(res, 200, { entries: computeSessions(db) });
        return;
      }

      if (url.pathname === "/api/session-detail") {
        const sessionId = url.searchParams.get("id");
        if (!sessionId) {
          sendJson(res, 400, { error: "missing id" });
          return;
        }
        sendJson(res, 200, { entries: computeSessionDetail(db, sessionId) });
        return;
      }

      if (url.pathname === "/api/resets") {
        sendJson(res, 200, computeResetWindows(db, config));
        return;
      }

      sendJson(res, 404, { error: "not found" });
      return;
    }

    if (!serveStatic(req, res)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
    }
  });
}

export function getConfiguredPort(): number {
  return loadConfig().port;
}
