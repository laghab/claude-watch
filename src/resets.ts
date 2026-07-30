import type { DatabaseSync } from "node:sqlite";
import type { WatchConfig } from "./config.ts";

export interface ResetWindow {
  label: "session" | "weekly";
  durationHours: number;
  started: boolean;
  windowStart: string | null;
  estimatedResetAt: string | null;
  estimated: true;
}

/**
 * Find the start of the rate-limit window that is currently open.
 *
 * A window is anchored to the first request of a burst and lasts exactly
 * `durationHours` from that anchor, regardless of activity after it. Once it
 * expires, the next request starts a fresh window. So we walk activity forward
 * and re-anchor whenever a request lands outside the window opened by the
 * previous anchor; the last anchor is the live one (or null if it has expired).
 *
 * Note we must NOT anchor to `MIN(timestamp) >= now - duration`: that is a
 * sliding lookback, so as the true anchor ages past the floor it is dropped and
 * the "window start" creeps forward with the clock. That produced a countdown
 * pinned near zero during heavy use, and a bogus near-full countdown off a
 * mid-burst event after an idle gap.
 */
function currentWindowStart(db: DatabaseSync, nowMs: number, durationMs: number): string | null {
  // Only rows since the last possible anchor matter: an earlier row could only
  // anchor a window that has already expired.
  const rows = db
    .prepare("SELECT timestamp FROM raw_usage WHERE timestamp >= ? ORDER BY timestamp")
    .all(new Date(nowMs - durationMs).toISOString()) as Array<{ timestamp: string }>;

  let anchorMs: number | null = null;
  let anchor: string | null = null;
  for (const { timestamp } of rows) {
    const t = new Date(timestamp).getTime();
    if (Number.isNaN(t)) continue;
    if (anchorMs === null || t - anchorMs >= durationMs) {
      anchorMs = t;
      anchor = timestamp;
    }
  }

  // The window opened by the final anchor may itself have already elapsed.
  if (anchorMs === null || nowMs - anchorMs >= durationMs) return null;
  return anchor;
}

function computeWindow(db: DatabaseSync, label: "session" | "weekly", durationHours: number): ResetWindow {
  const now = new Date();
  const durationMs = durationHours * 60 * 60 * 1000;
  const earliest = currentWindowStart(db, now.getTime(), durationMs);

  if (!earliest) {
    return {
      label,
      durationHours,
      started: false,
      windowStart: null,
      estimatedResetAt: null,
      estimated: true,
    };
  }

  const resetAt = new Date(new Date(earliest).getTime() + durationMs);
  return {
    label,
    durationHours,
    started: true,
    windowStart: earliest,
    estimatedResetAt: resetAt.toISOString(),
    estimated: true,
  };
}

export function computeResetWindows(db: DatabaseSync, config: WatchConfig): { session: ResetWindow; weekly: ResetWindow } {
  return {
    session: computeWindow(db, "session", config.sessionWindowHours),
    weekly: computeWindow(db, "weekly", config.weeklyWindowDays * 24),
  };
}
