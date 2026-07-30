import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { DATA_DIR, DB_PATH } from "./config.ts";

export function openDb(): DatabaseSync {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS raw_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      project TEXT,
      model TEXT,
      timestamp TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_5m INTEGER NOT NULL DEFAULT 0,
      cache_creation_1h INTEGER NOT NULL DEFAULT 0,
      cache_read INTEGER NOT NULL DEFAULT 0,
      source_file TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_raw_usage_timestamp ON raw_usage(timestamp);
    CREATE INDEX IF NOT EXISTS idx_raw_usage_model ON raw_usage(model);
    CREATE INDEX IF NOT EXISTS idx_raw_usage_project ON raw_usage(project);

    CREATE TABLE IF NOT EXISTS file_offsets (
      file_path TEXT PRIMARY KEY,
      byte_offset INTEGER NOT NULL DEFAULT 0,
      size INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
  `);
  return db;
}
