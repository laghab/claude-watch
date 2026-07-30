import type { DatabaseSync } from "node:sqlite";
import { computeCost, getPricingTable, PRICING_LAST_UPDATED } from "./pricing.ts";

interface RawRow {
  model: string;
  project: string | null;
  session_id: string | null;
  timestamp: string;
  input_tokens: number;
  output_tokens: number;
  cache_creation_5m: number;
  cache_creation_1h: number;
  cache_read: number;
}

export interface TotalUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreation5m: number;
  cacheCreation1h: number;
  cacheRead: number;
  totalTokens: number;
  costUsd: number;
  unpricedTokens: number;
}

function emptyTotal(): TotalUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreation5m: 0,
    cacheCreation1h: 0,
    cacheRead: 0,
    totalTokens: 0,
    costUsd: 0,
    unpricedTokens: 0,
  };
}

function accumulate(total: TotalUsage, row: RawRow, table = getPricingTable()) {
  total.inputTokens += row.input_tokens;
  total.outputTokens += row.output_tokens;
  total.cacheCreation5m += row.cache_creation_5m;
  total.cacheCreation1h += row.cache_creation_1h;
  total.cacheRead += row.cache_read;
  const rowTotalTokens =
    row.input_tokens + row.output_tokens + row.cache_creation_5m + row.cache_creation_1h + row.cache_read;
  total.totalTokens += rowTotalTokens;

  const { costUsd } = computeCost(
    row.model,
    {
      input: row.input_tokens,
      output: row.output_tokens,
      cacheCreation5m: row.cache_creation_5m,
      cacheCreation1h: row.cache_creation_1h,
      cacheRead: row.cache_read,
    },
    table
  );
  if (costUsd === null) {
    total.unpricedTokens += rowTotalTokens;
  } else {
    total.costUsd += costUsd;
  }
}

/**
 * "Day" grouping must use the machine's LOCAL calendar day, not the UTC date
 * embedded in the stored ISO timestamp — slicing the ISO string directly
 * silently shifts day boundaries by the local UTC offset (e.g. a UTC+5:30
 * timezone would misfile the last ~5.5 hours of "today" into the wrong day).
 */
function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function queryRowsSince(db: DatabaseSync, sinceIso: string | null): RawRow[] {
  const sql = sinceIso
    ? "SELECT model, project, session_id, timestamp, input_tokens, output_tokens, cache_creation_5m, cache_creation_1h, cache_read FROM raw_usage WHERE timestamp >= ?"
    : "SELECT model, project, session_id, timestamp, input_tokens, output_tokens, cache_creation_5m, cache_creation_1h, cache_read FROM raw_usage";
  const stmt = db.prepare(sql);
  return (sinceIso ? stmt.all(sinceIso) : stmt.all()) as unknown as RawRow[];
}

export interface OverviewTotals {
  today: TotalUsage;
  allTime: TotalUsage;
  pricingLastUpdated: string;
}

export function computeOverview(db: DatabaseSync): OverviewTotals {
  const table = getPricingTable();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const todayTotal = emptyTotal();
  for (const row of queryRowsSince(db, startOfToday.toISOString())) accumulate(todayTotal, row, table);

  const allTimeTotal = emptyTotal();
  for (const row of queryRowsSince(db, null)) accumulate(allTimeTotal, row, table);

  return { today: todayTotal, allTime: allTimeTotal, pricingLastUpdated: PRICING_LAST_UPDATED };
}

export function computeWindowTotal(db: DatabaseSync, sinceIso: string): TotalUsage {
  const table = getPricingTable();
  const total = emptyTotal();
  for (const row of queryRowsSince(db, sinceIso)) accumulate(total, row, table);
  return total;
}

export interface DailyBudgetStatus {
  dailyBudget: number;
  todayUsage: number;
  todayPercent: number;
  projectedDaily: number | null;
  projectedPercent: number | null;
  ratePerHour: number | null;
}

export function computeDailyBudgetStatus(db: DatabaseSync, weeklyBudget: number): DailyBudgetStatus {
  const dailyBudget = weeklyBudget / 7;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayTotal = computeWindowTotal(db, startOfToday.toISOString());
  const todayUsage = todayTotal.totalTokens;
  const todayPercent = (todayUsage / dailyBudget) * 100;

  const now = new Date();
  const hoursElapsed = (now.getTime() - startOfToday.getTime()) / (1000 * 60 * 60);

  let projectedDaily: number | null = null;
  let projectedPercent: number | null = null;
  let ratePerHour: number | null = null;

  if (hoursElapsed > 0.5 && todayUsage > 0) {
    ratePerHour = Math.round(todayUsage / hoursElapsed);
    projectedDaily = Math.round(ratePerHour * 24);
    projectedPercent = (projectedDaily / dailyBudget) * 100;
  }

  return { dailyBudget, todayUsage, todayPercent, projectedDaily, projectedPercent, ratePerHour };
}

export interface BreakdownEntry {
  key: string;
  usage: TotalUsage;
}

export function computeBreakdown(db: DatabaseSync, by: "model" | "project"): BreakdownEntry[] {
  const table = getPricingTable();
  const groups = new Map<string, TotalUsage>();
  for (const row of queryRowsSince(db, null)) {
    const key = (by === "model" ? row.model : row.project) || "unknown";
    if (!groups.has(key)) groups.set(key, emptyTotal());
    accumulate(groups.get(key)!, row, table);
  }
  return [...groups.entries()]
    .map(([key, usage]) => ({ key, usage }))
    .sort((a, b) => b.usage.totalTokens - a.usage.totalTokens);
}

export interface HistoryEntry {
  day: string;
  usage: TotalUsage;
}

export function computeHistory(db: DatabaseSync): HistoryEntry[] {
  const table = getPricingTable();
  const groups = new Map<string, TotalUsage>();
  for (const row of queryRowsSince(db, null)) {
    const day = localDayKey(new Date(row.timestamp));
    if (!groups.has(day)) groups.set(day, emptyTotal());
    accumulate(groups.get(day)!, row, table);
  }
  return [...groups.entries()].map(([day, usage]) => ({ day, usage })).sort((a, b) => (a.day < b.day ? 1 : -1));
}

/** Cache efficiency: share of cacheable traffic actually served from cache (vs paying the write premium). Null if there's no cache activity yet to measure. */
export function cacheEfficiencyPercent(usage: TotalUsage): number | null {
  const cacheable = usage.cacheRead + usage.cacheCreation5m + usage.cacheCreation1h;
  if (cacheable === 0) return null;
  return (usage.cacheRead / cacheable) * 100;
}

const MAX_CHART_SERIES = 3;
const OTHER_KEY = "other";

export interface DailySeries {
  days: string[];
  /** Ordered model keys used as chart series; capped at MAX_CHART_SERIES, with the rest folded into "other". */
  models: string[];
  /** entries[day][model] -> usage for that day/model (only present combinations are populated). */
  entries: Record<string, Record<string, TotalUsage>>;
}

export function computeDailySeriesByModel(db: DatabaseSync, days: number): DailySeries {
  const table = getPricingTable();
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (days - 1));

  const modelTotals = new Map<string, number>(); // for picking the top models overall in this window
  const perDayModel = new Map<string, Map<string, TotalUsage>>();

  for (const row of queryRowsSince(db, since.toISOString())) {
    const day = localDayKey(new Date(row.timestamp));
    const model = row.model || "unknown";
    if (!perDayModel.has(day)) perDayModel.set(day, new Map());
    const dayMap = perDayModel.get(day)!;
    if (!dayMap.has(model)) dayMap.set(model, emptyTotal());
    accumulate(dayMap.get(model)!, row, table);
    modelTotals.set(model, (modelTotals.get(model) ?? 0) + 1);
  }

  const topModels = [...modelTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_CHART_SERIES)
    .map(([model]) => model);
  const hasOverflow = modelTotals.size > MAX_CHART_SERIES;

  const daysList: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(since);
    d.setDate(d.getDate() + i);
    daysList.push(localDayKey(d));
  }

  const entries: Record<string, Record<string, TotalUsage>> = {};
  for (const day of daysList) {
    const dayMap = perDayModel.get(day);
    if (!dayMap) continue;
    const bucket: Record<string, TotalUsage> = {};
    for (const [model, usage] of dayMap.entries()) {
      const key = topModels.includes(model) ? model : OTHER_KEY;
      if (!bucket[key]) bucket[key] = emptyTotal();
      bucket[key].inputTokens += usage.inputTokens;
      bucket[key].outputTokens += usage.outputTokens;
      bucket[key].cacheCreation5m += usage.cacheCreation5m;
      bucket[key].cacheCreation1h += usage.cacheCreation1h;
      bucket[key].cacheRead += usage.cacheRead;
      bucket[key].totalTokens += usage.totalTokens;
      bucket[key].costUsd += usage.costUsd;
      bucket[key].unpricedTokens += usage.unpricedTokens;
    }
    entries[day] = bucket;
  }

  return {
    days: daysList,
    models: hasOverflow ? [...topModels, OTHER_KEY] : topModels,
    entries,
  };
}

export interface SessionSummary {
  sessionId: string;
  project: string;
  models: string[];
  firstTimestamp: string;
  lastTimestamp: string;
  usage: TotalUsage;
}

export function computeSessions(db: DatabaseSync): SessionSummary[] {
  const table = getPricingTable();
  const groups = new Map<
    string,
    { project: string; models: Set<string>; first: string; last: string; usage: TotalUsage }
  >();

  for (const row of queryRowsSince(db, null)) {
    const key = row.session_id || "(no session id)";
    if (!groups.has(key)) {
      groups.set(key, {
        project: row.project || "unknown",
        models: new Set(),
        first: row.timestamp,
        last: row.timestamp,
        usage: emptyTotal(),
      });
    }
    const g = groups.get(key)!;
    g.models.add(row.model || "unknown");
    if (row.timestamp < g.first) g.first = row.timestamp;
    if (row.timestamp > g.last) g.last = row.timestamp;
    accumulate(g.usage, row, table);
  }

  return [...groups.entries()]
    .map(([sessionId, g]) => ({
      sessionId,
      project: g.project,
      models: [...g.models],
      firstTimestamp: g.first,
      lastTimestamp: g.last,
      usage: g.usage,
    }))
    .sort((a, b) => (a.lastTimestamp < b.lastTimestamp ? 1 : -1));
}

export interface SessionDetailRow {
  timestamp: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreation5m: number;
  cacheCreation1h: number;
  cacheRead: number;
  costUsd: number | null;
}

export function computeSessionDetail(db: DatabaseSync, sessionId: string): SessionDetailRow[] {
  const table = getPricingTable();
  const rows = db
    .prepare(
      `SELECT model, timestamp, input_tokens, output_tokens, cache_creation_5m, cache_creation_1h, cache_read
       FROM raw_usage WHERE session_id = ? ORDER BY timestamp ASC`
    )
    .all(sessionId) as unknown as RawRow[];

  return rows.map((row) => {
    const { costUsd } = computeCost(
      row.model,
      {
        input: row.input_tokens,
        output: row.output_tokens,
        cacheCreation5m: row.cache_creation_5m,
        cacheCreation1h: row.cache_creation_1h,
        cacheRead: row.cache_read,
      },
      table
    );
    return {
      timestamp: row.timestamp,
      model: row.model,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheCreation5m: row.cache_creation_5m,
      cacheCreation1h: row.cache_creation_1h,
      cacheRead: row.cache_read,
      costUsd,
    };
  });
}
