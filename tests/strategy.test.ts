import { describe, it, expect } from 'vitest';
import { SMAStrategy } from '../src/strategies/sma.js';
import { OHLCCandle, StrategyConfig } from '../src/types/index.js';

function generateCandles(prices: number[], baseTimestamp = Date.now()): OHLCCandle[] {
  return prices.map((price, i) => ({
    timestamp: baseTimestamp + i * 60000,
    open: price,
    high: price + 1,
    low: price - 1,
    close: price,
    volume: 1000,
  }));
}

describe('SMAStrategy', () => {
  const strategy = new SMAStrategy();
  const config: StrategyConfig = { smaPeriod: 5 };

  it('should have correct name and description', () => {
    expect(strategy.name).toBe('sma');
    expect(strategy.description).toContain('Simple Moving Average');
  });

  it('should return no trade when not enough candles', () => {
    const candles = generateCandles([100, 101, 102]);
    const result = strategy.execute(candles, config);
    
    expect(result.shouldTrade).toBe(false);
    expect(result.strategyName).toBe('sma');
  });

  it('should detect bullish crossover', () => {
    // Create prices that cross from below SMA to above SMA
    // SMA(5) at each point, we want the second-to-last candle to cross above
    // Price sequence: go below SMA, then cross above in the second-to-last candle
    const prices = [
      100, 100, 100, 100, 100,  // SMA = 100
      100, 100, 100, 100, 100,  // SMA = 100
      90, 90, 90, 90, 90,       // SMA dropping: 98, 96, 94, 92, 90, price below SMA
      90, 90, 90, 90,           // SMA = 90, price = SMA
      105,                       // Second-to-last: price 105, SMA ~92 (previous 5 avg), crosses above!
      110                        // Last candle (current, not used for signal)
    ];
    
    const candles = generateCandles(prices);
    const result = strategy.execute(candles, config);
    
    // Should detect bullish crossover
    expect(result.shouldTrade).toBe(true);
    expect(result.signal?.direction).toBe('long');
  });

  it('should detect bearish crossover', () => {
    // Create prices that cross from above SMA to below SMA
    // For SMA(5), at each index i, SMA = avg(prices[i-4] to prices[i])
    // We need: prices[prevIndex] > SMA[prevIndex] AND prices[lastIndex] < SMA[lastIndex]
    
    // Using 16 candles, lastIndex=14, prevIndex=13
    // We want price[13] > SMA[13] and price[14] < SMA[14]
    const prices = [
      100, 100, 100, 100, 100,  // indices 0-4
      100, 100, 100,            // indices 5-7  
      115, 115, 115, 115, 115,  // indices 8-12: SMA catches up, price well above
      120,                       // index 13: price 120, SMA(13)=(115+115+115+115+120)/5=116, 120>116 ✓
      100,                       // index 14: price 100, SMA(14)=(115+115+115+120+100)/5=113, 100<113 ✓ CROSSOVER!
      95                         // index 15: last candle (current, not evaluated)
    ];
    
    const candles = generateCandles(prices);
    const result = strategy.execute(candles, config);
    
    // Should detect bearish crossover
    expect(result.shouldTrade).toBe(true);
    expect(result.signal?.direction).toBe('short');
  });

  it('should return no trade when no crossover', () => {
    // Create stable prices above SMA
    const prices = [
      100, 102, 104, 106, 108,
      110, 112, 114, 116, 118,
      120, 122, 124, 126, 128   // Consistently rising, always above SMA
    ];
    
    const candles = generateCandles(prices);
    const result = strategy.execute(candles, config);
    
    // No crossover, so no trade
    expect(result.shouldTrade).toBe(false);
  });

  it('should work with different SMA periods', () => {
    const configLong: StrategyConfig = { smaPeriod: 10 };
    const prices = Array.from({ length: 25 }, (_, i) => 100 + i);
    
    const candles = generateCandles(prices);
    const result = strategy.execute(candles, configLong);
    
    // Should not error with longer period
    expect(result.strategyName).toBe('sma');
  });
});

