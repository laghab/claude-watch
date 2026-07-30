import os from "node:os";
import path from "node:path";
import fs from "node:fs";

export interface WatchConfig {
  sessionWindowHours: number;
  weeklyWindowDays: number;
  port: number;
  /**
   * Optional self-configured token budgets for the session/weekly windows.
   * Anthropic does not expose the actual plan-limit percentage via any API
   * for personal accounts, so this is YOUR estimate (e.g. "roughly how many
   * tokens I've historically burned before hitting a rate limit"), not an
   * official number. Leave null to hide the percentage meters entirely.
   */
  sessionTokenBudget: number | null;
  weeklyTokenBudget: number | null;
}

const DEFAULT_CONFIG: WatchConfig = {
  sessionWindowHours: 5,
  weeklyWindowDays: 7,
  port: 4317,
  sessionTokenBudget: null,
  weeklyTokenBudget: null,
};

export const DATA_DIR = path.join(os.homedir(), ".claude-watch");
export const DB_PATH = path.join(DATA_DIR, "cache.sqlite");
export const CONFIG_PATH = path.join(DATA_DIR, "config.json");
export const PRICING_OVERRIDE_PATH = path.join(DATA_DIR, "pricing.json");
export const CLAUDE_PROJECTS_DIR = path.join(os.homedir(), ".claude", "projects");

export function loadConfig(): WatchConfig {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n");
    return { ...DEFAULT_CONFIG };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return {
      sessionWindowHours: Number(parsed.sessionWindowHours) || DEFAULT_CONFIG.sessionWindowHours,
      weeklyWindowDays: Number(parsed.weeklyWindowDays) || DEFAULT_CONFIG.weeklyWindowDays,
      port: Number(parsed.port) || DEFAULT_CONFIG.port,
      sessionTokenBudget: parsed.sessionTokenBudget != null ? Number(parsed.sessionTokenBudget) : null,
      weeklyTokenBudget: parsed.weeklyTokenBudget != null ? Number(parsed.weeklyTokenBudget) : null,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}
