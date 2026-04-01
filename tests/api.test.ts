import { describe, it, expect } from 'vitest';
import { fetchCandles, getCurrentPrice } from '../src/api/driftData.js';

describe('Drift Data API', () => {
  it('should fetch candles for BTC-PERP', async () => {
    const candles = await fetchCandles({
      symbol: 'BTC-PERP',
      resolution: 1,
    });

    expect(candles).toBeDefined();
    expect(Array.isArray(candles)).toBe(true);
    expect(candles.length).toBeGreaterThan(0);

    const candle = candles[0];
    expect(candle).toHaveProperty('timestamp');
    expect(candle).toHaveProperty('open');
    expect(candle).toHaveProperty('high');
    expect(candle).toHaveProperty('low');
    expect(candle).toHaveProperty('close');
    expect(candle).toHaveProperty('volume');
  }, 30000);

  it('should fetch candles with time range', async () => {
    const now = Math.floor(Date.now() / 1000);
    const oneHourAgo = now - 3600;

    const candles = await fetchCandles({
      symbol: 'BTC-PERP',
      resolution: 1,
      startTime: oneHourAgo,
      endTime: now,
    });

    expect(candles).toBeDefined();
    expect(candles.length).toBeGreaterThan(0);
    // API may return more candles than requested time range
    expect(candles.length).toBeLessThanOrEqual(200);
  }, 30000);

  it('should get current price', async () => {
    const price = await getCurrentPrice('BTC-PERP');

    expect(price).toBeDefined();
    expect(typeof price).toBe('number');
    expect(price).toBeGreaterThan(0);
  }, 30000);

  it('should fetch candles for SOL-PERP', async () => {
    const candles = await fetchCandles({
      symbol: 'SOL-PERP',
      resolution: 1,
    });

    expect(candles).toBeDefined();
    expect(candles.length).toBeGreaterThan(0);
  }, 30000);

  it('should handle different resolutions', async () => {
    const candles5m = await fetchCandles({
      symbol: 'BTC-PERP',
      resolution: 5,
    });

    const candles15m = await fetchCandles({
      symbol: 'BTC-PERP',
      resolution: 15,
    });

    expect(candles5m).toBeDefined();
    expect(candles15m).toBeDefined();
  }, 30000);
});

