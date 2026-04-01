import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { DB_PATH } from '../config/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.CHART_PORT || 3333;

app.use(cors());
app.use(express.json());

// Serve static files from public directory
app.use(express.static(path.join(__dirname, '../../public')));

// Database connection
function getDb() {
  const db = new Database(DB_PATH, { readonly: true });
  return db;
}

// API: Get available symbols
app.get('/api/symbols', (_req, res) => {
  const db = getDb();
  try {
    const symbols = db.prepare(`
      SELECT DISTINCT symbol FROM candles ORDER BY symbol
    `).all() as { symbol: string }[];
    res.json(symbols.map(s => s.symbol));
  } finally {
    db.close();
  }
});

// API: Get candles
app.get('/api/candles/:symbol', (req, res) => {
  const db = getDb();
  try {
    const { symbol } = req.params;
    const limit = Math.min(parseInt(req.query.limit as string) || 500, 5000);
    const timeframe = parseInt(req.query.timeframe as string) || 1;
    
    if (timeframe === 1) {
      // Raw 1-minute candles
      const candles = db.prepare(`
        SELECT timestamp, open, high, low, close, volume 
        FROM candles 
        WHERE symbol = ?
        ORDER BY timestamp DESC 
        LIMIT ?
      `).all(symbol, limit) as any[];
      
      // Return in chronological order
      res.json(candles.reverse());
    } else {
      // Aggregate candles to higher timeframe
      const rawLimit = (limit + 1) * timeframe;
      const rawCandles = db.prepare(`
        SELECT timestamp, open, high, low, close, volume 
        FROM candles 
        WHERE symbol = ?
        ORDER BY timestamp DESC 
        LIMIT ?
      `).all(symbol, rawLimit) as any[];
      
      rawCandles.reverse();
      
      const timeframeMs = timeframe * 60 * 1000;
      const aggregated = new Map<number, any[]>();
      
      for (const candle of rawCandles) {
        const periodStart = Math.floor(candle.timestamp / timeframeMs) * timeframeMs;
        if (!aggregated.has(periodStart)) {
          aggregated.set(periodStart, []);
        }
        aggregated.get(periodStart)!.push(candle);
      }
      
      const result: any[] = [];
      const sortedPeriods = Array.from(aggregated.keys()).sort((a, b) => a - b);
      
      for (const periodStart of sortedPeriods) {
        const candles = aggregated.get(periodStart)!;
        candles.sort((a: any, b: any) => a.timestamp - b.timestamp);
        
        result.push({
          timestamp: periodStart,
          open: candles[0].open,
          high: Math.max(...candles.map((c: any) => c.high)),
          low: Math.min(...candles.map((c: any) => c.low)),
          close: candles[candles.length - 1].close,
          volume: candles.reduce((sum: number, c: any) => sum + c.volume, 0),
        });
      }
      
      res.json(result.slice(-limit));
    }
  } finally {
    db.close();
  }
});

// API: Get trades
app.get('/api/trades/:symbol', (req, res) => {
  const db = getDb();
  try {
    const { symbol } = req.params;
    const limit = Math.min(parseInt(req.query.limit as string) || 100, 1000);
    
    const trades = db.prepare(`
      SELECT id, symbol, direction, entry_price, exit_price, size, leverage, pnl, strategy, opened_at, closed_at, status
      FROM trades 
      WHERE symbol = ?
      ORDER BY opened_at DESC 
      LIMIT ?
    `).all(symbol, limit) as any[];
    
    res.json(trades.reverse());
  } finally {
    db.close();
  }
});

// API: Get candle stats
app.get('/api/stats/:symbol', (req, res) => {
  const db = getDb();
  try {
    const { symbol } = req.params;
    
    const stats = db.prepare(`
      SELECT 
        COUNT(*) as totalCandles,
        MIN(timestamp) as firstCandle,
        MAX(timestamp) as lastCandle,
        MIN(low) as allTimeLow,
        MAX(high) as allTimeHigh
      FROM candles 
      WHERE symbol = ?
    `).get(symbol) as any;
    
    const tradeStats = db.prepare(`
      SELECT 
        COUNT(*) as totalTrades,
        SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) as closedTrades,
        SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) as openTrades,
        SUM(CASE WHEN pnl > 0 THEN 1 ELSE 0 END) as winningTrades,
        SUM(CASE WHEN pnl < 0 THEN 1 ELSE 0 END) as losingTrades,
        SUM(pnl) as totalPnl
      FROM trades 
      WHERE symbol = ?
    `).get(symbol) as any;
    
    res.json({ ...stats, ...tradeStats });
  } finally {
    db.close();
  }
});

// API: Get P&L history for charting
app.get('/api/pnl-history/:symbol', (req, res) => {
  const db = getDb();
  try {
    const { symbol } = req.params;
    
    // Get all closed trades ordered by closed_at timestamp
    const trades = db.prepare(`
      SELECT id, direction, entry_price, exit_price, size, pnl, opened_at, closed_at
      FROM trades 
      WHERE symbol = ? AND status = 'closed' AND closed_at IS NOT NULL
      ORDER BY closed_at ASC
    `).all(symbol) as any[];
    
    // Calculate cumulative P&L
    let cumulativePnl = 0;
    const pnlHistory = trades.map((trade, index) => {
      cumulativePnl += trade.pnl || 0;
      return {
        timestamp: trade.closed_at,
        tradePnl: trade.pnl || 0,
        cumulativePnl,
        tradeNumber: index + 1,
        direction: trade.direction,
        entryPrice: trade.entry_price,
        exitPrice: trade.exit_price,
      };
    });
    
    res.json(pnlHistory);
  } finally {
    db.close();
  }
});

// API: Get all trades (not just by symbol) for overall P&L
app.get('/api/pnl-history', (_req, res) => {
  const db = getDb();
  try {
    // Get all closed trades across all symbols
    const trades = db.prepare(`
      SELECT id, symbol, direction, entry_price, exit_price, size, pnl, opened_at, closed_at
      FROM trades 
      WHERE status = 'closed' AND closed_at IS NOT NULL
      ORDER BY closed_at ASC
    `).all() as any[];
    
    // Calculate cumulative P&L
    let cumulativePnl = 0;
    const pnlHistory = trades.map((trade, index) => {
      cumulativePnl += trade.pnl || 0;
      return {
        timestamp: trade.closed_at,
        tradePnl: trade.pnl || 0,
        cumulativePnl,
        tradeNumber: index + 1,
        symbol: trade.symbol,
        direction: trade.direction,
        entryPrice: trade.entry_price,
        exitPrice: trade.exit_price,
      };
    });
    
    res.json(pnlHistory);
  } finally {
    db.close();
  }
});

// API: Calculate SMA
app.get('/api/indicators/sma/:symbol', (req, res) => {
  const db = getDb();
  try {
    const { symbol } = req.params;
    const period = parseInt(req.query.period as string) || 20;
    const limit = Math.min(parseInt(req.query.limit as string) || 500, 5000);
    
    // Get enough candles to calculate SMA for the requested range
    const candles = db.prepare(`
      SELECT timestamp, close 
      FROM candles 
      WHERE symbol = ?
      ORDER BY timestamp DESC 
      LIMIT ?
    `).all(symbol, limit + period) as any[];
    
    candles.reverse();
    
    // Calculate SMA
    const smaData: { timestamp: number; value: number }[] = [];
    
    for (let i = period - 1; i < candles.length; i++) {
      let sum = 0;
      for (let j = 0; j < period; j++) {
        sum += candles[i - j].close;
      }
      smaData.push({
        timestamp: candles[i].timestamp,
        value: sum / period,
      });
    }
    
    res.json(smaData.slice(-limit));
  } finally {
    db.close();
  }
});

// Fallback to index.html for SPA
app.get('/{*path}', (_req, res) => {
  res.sendFile(path.join(__dirname, '../../public/index.html'));
});

app.listen(PORT, () => {
  console.log(`📊 Chart server running at http://localhost:${PORT}`);
  console.log(`   Database: ${DB_PATH}`);
});

