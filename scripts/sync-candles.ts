#!/usr/bin/env node
/**
 * Sync historical candle data from Drift API to the database.
 * Use this to backfill data for backtesting before running the bot.
 *
 * Usage:
 *   npx tsx scripts/sync-candles.ts
 *   npx tsx scripts/sync-candles.ts --symbol BTC-PERP --days 90
 *   npx tsx scripts/sync-candles.ts --symbol ETH-PERP --timeframe 5 --days 30
 *   npx tsx scripts/sync-candles.ts --symbol BTC-PERP --days 365 --max-iterations 400
 *
 * Options:
 *   --symbol          Trading pair (default: from .env or BTC-PERP)
 *   --timeframe       Candle resolution in minutes: 1, 5, 15, 60, 240 (default: from .env or 1)
 *   --days            Number of days of history to fetch (default: 30)
 *   --max-iterations  Max API pagination iterations (default: 500, ~500k candles at 1m)
 */

import { config as dotenvConfig } from 'dotenv';
dotenvConfig();

import { fetchHistoricalCandles } from '../src/api/driftData.js';
import { insertCandles, getCandleCount, getLatestCandle } from '../src/database/index.js';

function parseArgs(): Record<string, string> {
  const args: Record<string, string> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--') && argv[i + 1]) {
      args[argv[i].slice(2)] = argv[++i];
    }
  }
  return args;
}

async function main() {
  const args = parseArgs();
  const symbol = args.symbol || process.env.SYMBOL || 'BTC-PERP';
  const timeframe = parseInt(args.timeframe || process.env.TIMEFRAME || '1', 10);
  const days = parseInt(args.days || '30', 10);
  const maxIterations = args['max-iterations'] ? parseInt(args['max-iterations'], 10) : 500;

  const lookbackMinutes = days * 24 * 60;
  const candlesNeeded = Math.ceil(lookbackMinutes / timeframe);

  console.log('\n📥 Syncing historical candle data...');
  console.log(`   Symbol: ${symbol}`);
  console.log(`   Timeframe: ${timeframe} minute(s)`);
  console.log(`   Days: ${days} (~${candlesNeeded} candles)`);
  console.log(`   Max iterations: ${maxIterations}\n`);

  const existing = getCandleCount(symbol);
  if (existing > 0) {
    const latest = getLatestCandle(symbol);
    const latestDate = latest ? new Date(latest.timestamp).toISOString() : 'unknown';
    console.log(`   Existing: ${existing} candles (newest: ${latestDate})\n`);
  }

  const candles = await fetchHistoricalCandles(symbol, timeframe, lookbackMinutes, {
    maxIterations,
    batchSize: 1000,
  });

  if (candles.length === 0) {
    console.error('❌ No candles fetched. Check symbol and API availability.');
    process.exit(1);
  }

  const inserted = insertCandles(candles);

  const oldest = candles[0];
  const newest = candles[candles.length - 1];
  console.log(`\n✅ Inserted ${inserted} candles`);
  console.log(`   Range: ${new Date(oldest.timestamp).toISOString()} → ${new Date(newest.timestamp).toISOString()}`);
  console.log(`   Total in DB: ${getCandleCount(symbol)} candles for ${symbol}\n`);
}

main().catch((err) => {
  console.error('Sync failed:', err);
  process.exit(1);
});
