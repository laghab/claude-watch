import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { CLAUDE_PROJECTS_DIR } from "./config.ts";

interface UsageRecord {
  sessionId: string | null;
  project: string;
  model: string;
  timestamp: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreation5m: number;
  cacheCreation1h: number;
  cacheRead: number;
}

function discoverLogFiles(): { filePath: string; project: string }[] {
  if (!fs.existsSync(CLAUDE_PROJECTS_DIR)) return [];
  const results: { filePath: string; project: string }[] = [];

  function walk(dir: string, project: string) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, project);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        results.push({ filePath: full, project });
      }
    }
  }

  let topLevel: fs.Dirent[];
  try {
    topLevel = fs.readdirSync(CLAUDE_PROJECTS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of topLevel) {
    if (entry.isDirectory()) {
      walk(path.join(CLAUDE_PROJECTS_DIR, entry.name), entry.name);
    }
  }
  return results;
}

function parseLine(line: string, project: string): UsageRecord | null {
  let entry: any;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (entry?.type !== "assistant") return null;
  const usage = entry.message?.usage;
  if (!usage) return null;

  return {
    sessionId: entry.sessionId ?? entry.session_id ?? null,
    project,
    model: entry.message?.model ?? "unknown",
    timestamp: entry.timestamp ?? new Date().toISOString(),
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheCreation5m: usage.cache_creation?.ephemeral_5m_input_tokens ?? 0,
    cacheCreation1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
  };
}

function getStoredOffset(db: DatabaseSync, filePath: string): number {
  const row = db.prepare("SELECT byte_offset FROM file_offsets WHERE file_path = ?").get(filePath) as
    | { byte_offset: number }
    | undefined;
  return row?.byte_offset ?? 0;
}

function setStoredOffset(db: DatabaseSync, filePath: string, offset: number, size: number) {
  db.prepare(
    `INSERT INTO file_offsets (file_path, byte_offset, size, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(file_path) DO UPDATE SET byte_offset = excluded.byte_offset, size = excluded.size, updated_at = excluded.updated_at`
  ).run(filePath, offset, size, new Date().toISOString());
}

const insertUsageStmt = (db: DatabaseSync) =>
  db.prepare(
    `INSERT INTO raw_usage
     (session_id, project, model, timestamp, input_tokens, output_tokens, cache_creation_5m, cache_creation_1h, cache_read, source_file)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

export interface IngestResult {
  filesScanned: number;
  newRecords: number;
}

export function ingestAll(db: DatabaseSync): IngestResult {
  const files = discoverLogFiles();
  const insert = insertUsageStmt(db);
  let newRecords = 0;

  for (const { filePath, project } of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }

    const storedOffset = getStoredOffset(db, filePath);
    if (stat.size <= storedOffset) continue;

    const fd = fs.openSync(filePath, "r");
    const length = stat.size - storedOffset;
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, storedOffset);
    fs.closeSync(fd);

    const chunk = buffer.toString("utf8");
    const endsWithNewline = chunk.endsWith("\n");
    const lines = chunk.split("\n");
    // split() always yields one more segment than there are newlines; the
    // last segment is either "" (chunk ended cleanly) or a partial trailing
    // line (chunk cut off mid-write) — either way it's not a complete line yet.
    const completeLines = lines.slice(0, -1);
    const trailingPartial = endsWithNewline ? "" : lines[lines.length - 1];

    let consumedBytes = 0;
    for (const line of completeLines) {
      consumedBytes += Buffer.byteLength(line, "utf8") + 1; // +1 for the newline
      if (!line.trim()) continue;
      const record = parseLine(line, project);
      if (!record) continue;
      insert.run(
        record.sessionId,
        record.project,
        record.model,
        record.timestamp,
        record.inputTokens,
        record.outputTokens,
        record.cacheCreation5m,
        record.cacheCreation1h,
        record.cacheRead,
        filePath
      );
      newRecords++;
    }

    void trailingPartial; // intentionally not parsed until it's complete on a later pass
    setStoredOffset(db, filePath, storedOffset + consumedBytes, stat.size);
  }

  return { filesScanned: files.length, newRecords };
}
