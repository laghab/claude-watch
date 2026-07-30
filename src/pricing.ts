import fs from "node:fs";
import { PRICING_OVERRIDE_PATH } from "./config.ts";

/**
 * Prices are $ per million tokens. cacheWrite5m/cacheWrite1h/cacheRead are
 * derived from Anthropic's standard multipliers on the input rate
 * (1.25x / 2x / 0.1x) unless a model publishes its own — see
 * https://platform.claude.com/docs/en/pricing (verify before trusting totals).
 */
export interface ModelPricing {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

export const PRICING_LAST_UPDATED = "2026-07-26";

function derived(input: number, output: number): ModelPricing {
  return {
    input,
    output,
    cacheWrite5m: input * 1.25,
    cacheWrite1h: input * 2,
    cacheRead: input * 0.1,
  };
}

const BASE_PRICING_TABLE: Record<string, ModelPricing> = {
  "claude-fable-5": derived(10, 50),
  "claude-mythos-5": derived(10, 50),
  "claude-opus-5": derived(5, 25),
  "claude-opus-4-8": derived(5, 25),
  "claude-opus-4-7": derived(5, 25),
  "claude-opus-4-6": derived(5, 25),
  "claude-opus-4-5": derived(5, 25),
  "claude-opus-4-1": derived(15, 75),
  "claude-opus-4-0": derived(15, 75),
  "claude-sonnet-5": derived(3, 15),
  "claude-sonnet-4-6": derived(3, 15),
  "claude-sonnet-4-5": derived(3, 15),
  "claude-sonnet-4-0": derived(3, 15),
  "claude-haiku-4-5": derived(1, 5),
  "claude-haiku-4-5-20251001": derived(1, 5),
  // Retired/legacy models — kept for historical logs, not actively priced by Anthropic.
  "claude-3-opus-20240229": derived(15, 75),
  "claude-3-5-sonnet-20241022": derived(3, 15),
  "claude-3-5-sonnet-20240620": derived(3, 15),
  "claude-3-5-haiku-20241022": derived(0.8, 4),
  "claude-3-haiku-20240307": derived(0.25, 1.25),
};

function loadOverrides(): Record<string, ModelPricing> {
  if (!fs.existsSync(PRICING_OVERRIDE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(PRICING_OVERRIDE_PATH, "utf8"));
  } catch {
    return {};
  }
}

export function getPricingTable(): Record<string, ModelPricing> {
  return { ...BASE_PRICING_TABLE, ...loadOverrides() };
}

export interface CostBreakdown {
  costUsd: number | null; // null means "unpriced"
}

export function computeCost(
  model: string,
  tokens: { input: number; output: number; cacheCreation5m: number; cacheCreation1h: number; cacheRead: number },
  table: Record<string, ModelPricing> = getPricingTable()
): CostBreakdown {
  const price = table[model];
  if (!price) return { costUsd: null };

  const millionthsInput = tokens.input / 1_000_000;
  const millionthsOutput = tokens.output / 1_000_000;
  const millionths5m = tokens.cacheCreation5m / 1_000_000;
  const millionths1h = tokens.cacheCreation1h / 1_000_000;
  const millionthsRead = tokens.cacheRead / 1_000_000;

  const costUsd =
    millionthsInput * price.input +
    millionthsOutput * price.output +
    millionths5m * price.cacheWrite5m +
    millionths1h * price.cacheWrite1h +
    millionthsRead * price.cacheRead;

  return { costUsd };
}
