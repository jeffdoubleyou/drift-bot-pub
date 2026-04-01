import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { DBCandle, OHLCCandle } from '../src/types/index.js';

// Use a test database
const TEST_DB_PATH = path.join(process.cwd(), 'data', 'test_candles.db');

// Simple database functions for testing (isolated from main db)
function getTestDb() {
  const db = new Database(TEST_DB_PATH);
  db.pragma('journal_mode = WAL');
  
  db.exec(`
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
  `);
  
  return db;
}

describe('Database', () => {
  let db: Database.Database;

  beforeAll(() => {
    // Ensure data directory exists
    const dataDir = path.dirname(TEST_DB_PATH);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    db = getTestDb();
  });

  afterAll(() => {
    db.close();
    // Clean up test database
    if (fs.existsSync(TEST_DB_PATH)) {
      fs.unlinkSync(TEST_DB_PATH);
      // Also remove WAL files if they exist
      const walPath = TEST_DB_PATH + '-wal';
      const shmPath = TEST_DB_PATH + '-shm';
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
    }
  });

  it('should insert candles', () => {
    const candles: DBCandle[] = [
      { symbol: 'TEST-PERP', timestamp: 1000000, open: 100, high: 105, low: 95, close: 102, volume: 1000 },
      { symbol: 'TEST-PERP', timestamp: 1060000, open: 102, high: 108, low: 100, close: 106, volume: 1200 },
    ];

    const insert = db.prepare(`
      INSERT OR REPLACE INTO candles (symbol, timestamp, open, high, low, close, volume)
      VALUES (@symbol, @timestamp, @open, @high, @low, @close, @volume)
    `);

    for (const candle of candles) {
      insert.run(candle);
    }

    const count = db.prepare('SELECT COUNT(*) as count FROM candles WHERE symbol = ?').get('TEST-PERP') as { count: number };
    expect(count.count).toBe(2);
  });

  it('should query candles by symbol', () => {
    const stmt = db.prepare(`
      SELECT * FROM candles WHERE symbol = ? ORDER BY timestamp ASC
    `);
    
    const candles = stmt.all('TEST-PERP') as DBCandle[];
    
    expect(candles.length).toBe(2);
    expect(candles[0].close).toBe(102);
    expect(candles[1].close).toBe(106);
  });

  it('should handle upsert (replace on duplicate)', () => {
    // Insert with same timestamp but different values
    const candle: DBCandle = { 
      symbol: 'TEST-PERP', 
      timestamp: 1000000, 
      open: 100, 
      high: 110, // Changed
      low: 95, 
      close: 105, // Changed
      volume: 1500 
    };

    const insert = db.prepare(`
      INSERT OR REPLACE INTO candles (symbol, timestamp, open, high, low, close, volume)
      VALUES (@symbol, @timestamp, @open, @high, @low, @close, @volume)
    `);

    insert.run(candle);

    const stmt = db.prepare('SELECT * FROM candles WHERE symbol = ? AND timestamp = ?');
    const result = stmt.get('TEST-PERP', 1000000) as DBCandle;

    expect(result.high).toBe(110);
    expect(result.close).toBe(105);
  });

  it('should query latest candle', () => {
    const stmt = db.prepare(`
      SELECT * FROM candles WHERE symbol = ? ORDER BY timestamp DESC LIMIT 1
    `);
    
    const latest = stmt.get('TEST-PERP') as DBCandle;
    
    expect(latest.timestamp).toBe(1060000);
  });
});

