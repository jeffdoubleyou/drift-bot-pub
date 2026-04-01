import { OHLCCandle, DBCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

const DATA_API_BASE = 'https://data.api.drift.trade';

interface DriftCandleRecord {
  ts: number;
  fillOpen: number;
  fillHigh: number;
  fillLow: number;
  fillClose: number;
  oracleOpen: number;
  oracleHigh: number;
  oracleLow: number;
  oracleClose: number;
  quoteVolume: number;
  baseVolume: number;
}

interface DriftCandleResponse {
  success: boolean;
  records: DriftCandleRecord[];
}

export interface FetchCandlesOptions {
  symbol: string;
  resolution: number; // in minutes
  startTs?: number; // Unix timestamp in seconds
  endTs?: number; // Unix timestamp in seconds
  limit?: number; // Max candles to return (default 100, max ~1000)
}

/**
 * Fetch candle data from Drift Data API
 * Resolution: 1, 5, 15, 60, 240, 1440 (minutes)
 */
export async function fetchCandles(options: FetchCandlesOptions): Promise<OHLCCandle[]> {
  const { symbol, resolution, startTs, endTs, limit = 500 } = options;
  
  // Build URL with query parameters
  const url = new URL(`${DATA_API_BASE}/market/${symbol}/candles/${resolution}`);
  
  // Note: Drift API expects startTs < endTs (chronological order)
  if (startTs) {
    url.searchParams.set('startTs', startTs.toString());
  }
  if (endTs) {
    url.searchParams.set('endTs', endTs.toString());
  }
  if (limit) {
    url.searchParams.set('limit', limit.toString());
  }
  
  logger.debug(`Candle API request: ${url.toString()}`);
  
  logger.debug(`Fetching candles from: ${url.toString()}`);
  
  const response = await fetch(url.toString());
  
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to fetch candles: ${response.status} ${response.statusText} - ${errorText}`);
  }
  
  const data = await response.json() as DriftCandleResponse;
  
  if (!data.success || !Array.isArray(data.records)) {
    logger.warn('Unexpected response format from candles API', data);
    return [];
  }
  
  // Use oracle prices as they're more accurate, fall back to fill prices
  return data.records.map(candle => ({
    timestamp: candle.ts * 1000, // Convert to milliseconds
    open: candle.oracleOpen || candle.fillOpen,
    high: candle.oracleHigh || candle.fillHigh,
    low: candle.oracleLow || candle.fillLow,
    close: candle.oracleClose || candle.fillClose,
    volume: candle.quoteVolume,
  }));
}

export interface FetchHistoricalOptions {
  /** Max pagination iterations (each fetches up to batchSize candles). Default 500 = up to 500k candles. */
  maxIterations?: number;
  /** Candles per API request. Default 1000. */
  batchSize?: number;
}

/**
 * Fetch historical candles and convert to DB format
 * Uses limit parameter and pagination if needed
 */
export async function fetchHistoricalCandles(
  symbol: string,
  resolution: number,
  lookbackMinutes: number = 1440, // Default: 1 day
  options?: FetchHistoricalOptions
): Promise<DBCandle[]> {
  const now = Math.floor(Date.now() / 1000);
  const targetStartTs = now - (lookbackMinutes * 60);
  const candlesNeeded = Math.ceil(lookbackMinutes / resolution);

  const batchSize = options?.batchSize ?? 1000;
  const maxIterations = options?.maxIterations ?? 500; // Default: up to 500k candles

  const allCandles: OHLCCandle[] = [];
  let currentEndTs = now;
  
  logger.info(`Fetching ${lookbackMinutes} min of history (~${candlesNeeded} candles needed)...`);
  
  // Paginate backwards in time until we have enough data
  for (let i = 0; i < maxIterations; i++) {
    // Ensure we haven't gone past our target (currentEndTs should stay > targetStartTs)
    if (currentEndTs <= targetStartTs) {
      logger.info(`  Reached target time range, done`);
      break;
    }
    
    // Drift API: startTs is the newer time, endTs is the older time (reverse of typical convention)
    const candles = await fetchCandles({
      symbol,
      resolution,
      startTs: currentEndTs,    // More recent
      endTs: targetStartTs,      // Older
      limit: batchSize,
    });
    
    if (candles.length === 0) {
      logger.info(`  No more candles available from API`);
      break;
    }
    
    // Sort candles by timestamp to find oldest/newest
    candles.sort((a, b) => a.timestamp - b.timestamp);
    
    // Add candles we don't already have
    const existingTimestamps = new Set(allCandles.map(c => c.timestamp));
    const newCandles = candles.filter(c => !existingTimestamps.has(c.timestamp));
    
    if (newCandles.length === 0) {
      logger.info(`  No new unique candles, stopping`);
      break;
    }
    
    allCandles.push(...newCandles);
    logger.info(`  Page ${i + 1}: +${newCandles.length} candles (total: ${allCandles.length})`);
    
    // Find the oldest candle timestamp
    const oldestTimestamp = candles[0].timestamp / 1000; // Convert ms to seconds
    
    // Check if we've reached our target start time or have enough candles
    if (oldestTimestamp <= targetStartTs || allCandles.length >= candlesNeeded) {
      break;
    }
    
    // Check if we got fewer candles than requested (end of available data)
    if (candles.length < batchSize * 0.8) {
      logger.info(`  Got ${candles.length}/${batchSize} candles, no more data available`);
      break;
    }
    
    // Move the end time window back to fetch older candles
    currentEndTs = Math.floor(oldestTimestamp) - 1;
    
    // Small delay to avoid rate limiting
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  
  // Sort by timestamp ascending
  allCandles.sort((a, b) => a.timestamp - b.timestamp);
  
  logger.info(`Fetched ${allCandles.length} historical candles for ${symbol}`);
  
  return allCandles.map(candle => ({
    symbol,
    timestamp: candle.timestamp,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  }));
}

/**
 * Fetch candles since a specific timestamp to fill gaps
 */
export async function fetchCandlesSince(
  symbol: string,
  resolution: number,
  sinceTimestamp: number
): Promise<DBCandle[]> {
  const startTs = Math.floor(sinceTimestamp / 1000); // Convert from ms to seconds
  const now = Math.floor(Date.now() / 1000);
  
  // Drift API: startTs is the newer time, endTs is the older time
  const candles = await fetchCandles({
    symbol,
    resolution,
    startTs: now,      // More recent
    endTs: startTs,    // Older
    limit: 500,
  });
  
  logger.info(`Fetched ${candles.length} candles since ${new Date(sinceTimestamp).toISOString()}`);
  
  return candles.map(candle => ({
    symbol,
    timestamp: candle.timestamp,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  }));
}

/**
 * Get current market price
 */
export async function getCurrentPrice(symbol: string): Promise<number> {
  const candles = await fetchCandles({
    symbol,
    resolution: 1,
  });
  
  if (candles.length === 0) {
    throw new Error(`No candle data available for ${symbol}`);
  }
  
  // Return the most recent close price
  return candles[candles.length - 1].close;
}

/**
 * Fetch market info
 */
export async function fetchMarkets(): Promise<Array<{ symbol: string; marketIndex: number }>> {
  const response = await fetch(`${DATA_API_BASE}/markets`);
  
  if (!response.ok) {
    throw new Error(`Failed to fetch markets: ${response.status} ${response.statusText}`);
  }
  
  const data = await response.json() as Array<{ symbol: string; marketIndex: number }>;
  return data;
}

