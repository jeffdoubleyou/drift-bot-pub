import Database from 'better-sqlite3';
import { DB_PATH } from '../config/index.js';
import { DBCandle, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    initializeSchema();
  }
  return db;
}

export function initializeSchema(): void {
  const database = getDb();
  
  database.exec(`
    CREATE TABLE IF NOT EXISTS candles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      UNIQUE(symbol, timestamp)
    );
    
    CREATE INDEX IF NOT EXISTS idx_candles_symbol_timestamp 
    ON candles(symbol, timestamp DESC);
    
    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL,
      size REAL NOT NULL,
      leverage INTEGER NOT NULL,
      pnl REAL,
      strategy TEXT NOT NULL,
      opened_at INTEGER NOT NULL,
      closed_at INTEGER,
      status TEXT DEFAULT 'open'
    );
    
    CREATE INDEX IF NOT EXISTS idx_trades_symbol_status 
    ON trades(symbol, status);
  `);
  
  logger.info('Database schema initialized');
}

export function insertCandles(candles: DBCandle[]): number {
  const database = getDb();
  const insert = database.prepare(`
    INSERT OR REPLACE INTO candles (symbol, timestamp, open, high, low, close, volume)
    VALUES (@symbol, @timestamp, @open, @high, @low, @close, @volume)
  `);
  
  const insertMany = database.transaction((candleList: DBCandle[]) => {
    let count = 0;
    for (const candle of candleList) {
      insert.run(candle);
      count++;
    }
    return count;
  });
  
  return insertMany(candles);
}

export function getLatestCandle(symbol: string): DBCandle | null {
  const database = getDb();
  const stmt = database.prepare(`
    SELECT * FROM candles 
    WHERE symbol = ? 
    ORDER BY timestamp DESC 
    LIMIT 1
  `);
  
  return stmt.get(symbol) as DBCandle | null;
}

export function getCandles(symbol: string, limit: number = 100, beforeTimestamp?: number): OHLCCandle[] {
  const database = getDb();
  
  let query = `
    SELECT timestamp, open, high, low, close, volume 
    FROM candles 
    WHERE symbol = ?
  `;
  const params: (string | number)[] = [symbol];
  
  if (beforeTimestamp) {
    query += ` AND timestamp <= ?`;
    params.push(beforeTimestamp);
  }
  
  query += ` ORDER BY timestamp DESC LIMIT ?`;
  params.push(limit);
  
  const stmt = database.prepare(query);
  const rows = stmt.all(...params) as OHLCCandle[];
  
  // Return in chronological order (oldest first)
  return rows.reverse();
}

export function getCandleRange(symbol: string, startTime: number, endTime: number): OHLCCandle[] {
  const database = getDb();
  const stmt = database.prepare(`
    SELECT timestamp, open, high, low, close, volume 
    FROM candles 
    WHERE symbol = ? AND timestamp >= ? AND timestamp <= ?
    ORDER BY timestamp ASC
  `);
  
  return stmt.all(symbol, startTime, endTime) as OHLCCandle[];
}

export function getCandleCount(symbol: string): number {
  const database = getDb();
  const stmt = database.prepare(`SELECT COUNT(*) as count FROM candles WHERE symbol = ?`);
  const result = stmt.get(symbol) as { count: number };
  return result.count;
}

export function recordTrade(trade: {
  symbol: string;
  direction: string;
  entryPrice: number;
  size: number;
  leverage: number;
  strategy: string;
}): number {
  const database = getDb();
  const stmt = database.prepare(`
    INSERT INTO trades (symbol, direction, entry_price, size, leverage, strategy, opened_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
  `);
  
  const result = stmt.run(
    trade.symbol,
    trade.direction,
    trade.entryPrice,
    trade.size,
    trade.leverage,
    trade.strategy,
    Date.now()
  );
  
  return result.lastInsertRowid as number;
}

export function closeTrade(tradeId: number, exitPrice: number, pnl: number): void {
  const database = getDb();
  const stmt = database.prepare(`
    UPDATE trades 
    SET exit_price = ?, pnl = ?, closed_at = ?, status = 'closed'
    WHERE id = ?
  `);
  
  stmt.run(exitPrice, pnl, Date.now(), tradeId);
}

export function getOpenTrades(symbol: string): Array<{
  id: number;
  symbol: string;
  direction: string;
  entry_price: number;
  size: number;
  leverage: number;
  strategy: string;
  opened_at: number;
}> {
  const database = getDb();
  const stmt = database.prepare(`
    SELECT * FROM trades 
    WHERE symbol = ? AND status = 'open'
    ORDER BY opened_at DESC
  `);
  
  return stmt.all(symbol) as Array<{
    id: number;
    symbol: string;
    direction: string;
    entry_price: number;
    size: number;
    leverage: number;
    strategy: string;
    opened_at: number;
  }>;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

/**
 * Aggregate candles from a lower timeframe to a higher timeframe
 * For example, aggregate 1-minute candles into 60-minute (hourly) candles
 * 
 * @param symbol - The trading pair symbol
 * @param targetTimeframe - Target timeframe in minutes (e.g., 60 for hourly)
 * @param limit - Number of aggregated candles to return
 * @returns Aggregated OHLCV candles at the higher timeframe
 */
export function getAggregatedCandles(
  symbol: string,
  targetTimeframe: number,
  limit: number = 100
): OHLCCandle[] {
  const timeframeMs = targetTimeframe * 60 * 1000;
  
  // Get enough raw candles to aggregate into the target limit
  // Add buffer for partial candles
  const rawCandleLimit = (limit + 1) * targetTimeframe;
  
  const rawCandles = getCandles(symbol, rawCandleLimit);
  
  if (rawCandles.length === 0) {
    return [];
  }
  
  // Group candles by their aggregated period
  const aggregated: Map<number, OHLCCandle[]> = new Map();
  
  for (const candle of rawCandles) {
    // Round down to the start of the period
    const periodStart = Math.floor(candle.timestamp / timeframeMs) * timeframeMs;
    
    if (!aggregated.has(periodStart)) {
      aggregated.set(periodStart, []);
    }
    aggregated.get(periodStart)!.push(candle);
  }
  
  // Convert grouped candles to OHLCV format
  const result: OHLCCandle[] = [];
  
  // Sort by timestamp
  const sortedPeriods = Array.from(aggregated.keys()).sort((a, b) => a - b);
  
  for (const periodStart of sortedPeriods) {
    const candles = aggregated.get(periodStart)!;
    
    // Sort candles within period by timestamp
    candles.sort((a, b) => a.timestamp - b.timestamp);
    
    result.push({
      timestamp: periodStart,
      open: candles[0].open,
      high: Math.max(...candles.map(c => c.high)),
      low: Math.min(...candles.map(c => c.low)),
      close: candles[candles.length - 1].close,
      volume: candles.reduce((sum, c) => sum + c.volume, 0),
    });
  }
  
  // Return the last 'limit' candles
  return result.slice(-limit);
}

