import { Strategy, StrategyResult, StrategyConfig, StrategyContext, OHLCCandle, TradeDirection } from '../types/index.js';

/**
 * Base class for trading strategies
 * All strategies should extend this class
 */
export abstract class BaseStrategy implements Strategy {
  abstract name: string;
  abstract description: string;
  
  abstract execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult;
  
  /**
   * Calculate Simple Moving Average
   */
  protected calculateSMA(prices: number[], period: number): number[] {
    const sma: number[] = [];
    
    for (let i = 0; i < prices.length; i++) {
      if (i < period - 1) {
        sma.push(NaN);
        continue;
      }
      
      let sum = 0;
      for (let j = 0; j < period; j++) {
        sum += prices[i - j];
      }
      sma.push(sum / period);
    }
    
    return sma;
  }
  
  /**
   * Calculate Exponential Moving Average
   */
  protected calculateEMA(prices: number[], period: number): number[] {
    const ema: number[] = [];
    const multiplier = 2 / (period + 1);
    
    // First EMA is SMA
    let sum = 0;
    for (let i = 0; i < period && i < prices.length; i++) {
      sum += prices[i];
    }
    
    const firstEma = sum / Math.min(period, prices.length);
    
    for (let i = 0; i < prices.length; i++) {
      if (i < period - 1) {
        ema.push(NaN);
        continue;
      }
      
      if (i === period - 1) {
        ema.push(firstEma);
        continue;
      }
      
      const prevEma = ema[i - 1];
      ema.push((prices[i] - prevEma) * multiplier + prevEma);
    }
    
    return ema;
  }
  
  /**
   * Calculate RSI (Relative Strength Index)
   */
  protected calculateRSI(prices: number[], period: number = 14): number[] {
    const rsi: number[] = [];
    const gains: number[] = [];
    const losses: number[] = [];
    
    for (let i = 1; i < prices.length; i++) {
      const change = prices[i] - prices[i - 1];
      gains.push(change > 0 ? change : 0);
      losses.push(change < 0 ? Math.abs(change) : 0);
    }
    
    // Fill first values with NaN
    for (let i = 0; i < period; i++) {
      rsi.push(NaN);
    }
    
    // Calculate first average gain/loss
    let avgGain = gains.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let avgLoss = losses.slice(0, period).reduce((a, b) => a + b, 0) / period;
    
    // Calculate RSI
    for (let i = period; i < prices.length; i++) {
      if (avgLoss === 0) {
        rsi.push(100);
      } else {
        const rs = avgGain / avgLoss;
        rsi.push(100 - (100 / (1 + rs)));
      }
      
      // Update averages
      if (i < prices.length - 1) {
        avgGain = (avgGain * (period - 1) + gains[i]) / period;
        avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
      }
    }
    
    return rsi;
  }
  
  /**
   * Detect crossover between two series
   * Returns: 1 for bullish crossover, -1 for bearish crossover, 0 for no crossover
   */
  protected detectCrossover(fast: number[], slow: number[], index: number): number {
    if (index < 1 || isNaN(fast[index]) || isNaN(slow[index]) || 
        isNaN(fast[index - 1]) || isNaN(slow[index - 1])) {
      return 0;
    }
    
    const prevFastAbove = fast[index - 1] > slow[index - 1];
    const currFastAbove = fast[index] > slow[index];
    
    if (!prevFastAbove && currFastAbove) {
      return 1; // Bullish crossover
    }
    
    if (prevFastAbove && !currFastAbove) {
      return -1; // Bearish crossover
    }
    
    return 0;
  }
  
  /**
   * Calculate Wave Trend Oscillator
   * Based on LazyBear's Wave Trend indicator
   * Returns: { wt1: main line, wt2: signal line }
   */
  protected calculateWaveTrend(
    candles: { high: number; low: number; close: number }[],
    channelLength: number = 10,
    averageLength: number = 21
  ): { wt1: number[]; wt2: number[] } {
    const wt1: number[] = [];
    const wt2: number[] = [];
    
    // Calculate HLC3 (typical price)
    const hlc3 = candles.map(c => (c.high + c.low + c.close) / 3);
    
    // Calculate EMA of HLC3
    const esa = this.calculateEMA(hlc3, channelLength);
    
    // Calculate absolute difference from ESA
    const d: number[] = [];
    for (let i = 0; i < hlc3.length; i++) {
      d.push(Math.abs(hlc3[i] - (esa[i] || 0)));
    }
    
    // EMA of the difference
    const de = this.calculateEMA(d, channelLength);
    
    // Calculate CI (Channel Index)
    const ci: number[] = [];
    for (let i = 0; i < hlc3.length; i++) {
      if (isNaN(esa[i]) || isNaN(de[i]) || de[i] === 0) {
        ci.push(0);
      } else {
        ci.push((hlc3[i] - esa[i]) / (0.015 * de[i]));
      }
    }
    
    // Calculate WT1 (EMA of CI) - this is the main wave trend line
    const wt1Raw = this.calculateEMA(ci, averageLength);
    
    // Calculate WT2 (SMA of WT1) - this is the signal line
    const wt2Raw = this.calculateSMA(wt1Raw, 4);
    
    // Fill arrays
    for (let i = 0; i < candles.length; i++) {
      wt1.push(wt1Raw[i] || NaN);
      wt2.push(wt2Raw[i] || NaN);
    }
    
    return { wt1, wt2 };
  }
  
  /**
   * Detect if Wave Trend color is bullish (green) or bearish (red)
   * Green = wt1 > wt2 (main line above signal)
   * Red = wt1 < wt2 (main line below signal)
   */
  protected getWaveTrendColor(wt1: number, wt2: number): 'green' | 'red' | 'neutral' {
    if (isNaN(wt1) || isNaN(wt2)) return 'neutral';
    if (wt1 > wt2) return 'green';
    if (wt1 < wt2) return 'red';
    return 'neutral';
  }

  /**
   * Calculate standard deviation of prices over a rolling window
   */
  protected calculateStdDev(prices: number[], period: number): number[] {
    const stdDev: number[] = [];
    for (let i = 0; i < prices.length; i++) {
      if (i < period - 1) {
        stdDev.push(NaN);
        continue;
      }
      const slice = prices.slice(i - period + 1, i + 1);
      const mean = slice.reduce((a, b) => a + b, 0) / period;
      const variance = slice.reduce((sum, p) => sum + (p - mean) ** 2, 0) / period;
      stdDev.push(Math.sqrt(variance));
    }
    return stdDev;
  }

  /**
   * Calculate MACD (Moving Average Convergence Divergence)
   * Returns: { macd: MACD line, signal: signal line, histogram: MACD - signal }
   */
  protected calculateMACD(
    prices: number[],
    fastPeriod: number = 12,
    slowPeriod: number = 26,
    signalPeriod: number = 9
  ): { macd: number[]; signal: number[]; histogram: number[] } {
    const emaFast = this.calculateEMA(prices, fastPeriod);
    const emaSlow = this.calculateEMA(prices, slowPeriod);
    const macd: number[] = [];
    for (let i = 0; i < prices.length; i++) {
      if (isNaN(emaFast[i]) || isNaN(emaSlow[i])) {
        macd.push(NaN);
      } else {
        macd.push(emaFast[i] - emaSlow[i]);
      }
    }
    // Signal = EMA of MACD; use 0 for NaN so EMA can run (signal will be invalid until we have enough MACD)
    const macdForEma = macd.map(v => (isNaN(v) ? 0 : v));
    const signalRaw = this.calculateEMA(macdForEma, signalPeriod);
    const signal = macd.map((m, i) => (isNaN(m) ? NaN : signalRaw[i]));
    const histogram: number[] = [];
    for (let i = 0; i < prices.length; i++) {
      if (isNaN(macd[i]) || isNaN(signal[i])) {
        histogram.push(NaN);
      } else {
        histogram.push(macd[i] - signal[i]);
      }
    }
    return { macd, signal, histogram };
  }

  /**
   * Calculate Bollinger Bands
   * Returns: { upper, middle, lower }
   */
  protected calculateBollingerBands(
    prices: number[],
    period: number = 20,
    stdDevMultiplier: number = 2
  ): { upper: number[]; middle: number[]; lower: number[] } {
    const middle = this.calculateSMA(prices, period);
    const stdDev = this.calculateStdDev(prices, period);
    const upper: number[] = [];
    const lower: number[] = [];
    for (let i = 0; i < prices.length; i++) {
      if (isNaN(middle[i]) || isNaN(stdDev[i])) {
        upper.push(NaN);
        lower.push(NaN);
      } else {
        upper.push(middle[i] + stdDevMultiplier * stdDev[i]);
        lower.push(middle[i] - stdDevMultiplier * stdDev[i]);
      }
    }
    return { upper, middle, lower };
  }

  /**
   * Calculate Average True Range (ATR) using EMA of true range.
   * True range = max(high - low, |high - prevClose|, |low - prevClose|).
   */
  protected calculateATR(candles: { high: number; low: number; close: number }[], period: number = 14): number[] {
    const tr: number[] = [];
    for (let i = 0; i < candles.length; i++) {
      if (i === 0) {
        tr.push(candles[i].high - candles[i].low);
      } else {
        const hl = candles[i].high - candles[i].low;
        const hc = Math.abs(candles[i].high - candles[i - 1].close);
        const lc = Math.abs(candles[i].low - candles[i - 1].close);
        tr.push(Math.max(hl, hc, lc));
      }
    }
    return this.calculateEMA(tr, period);
  }

  /**
   * Apply optional entry filters to avoid opening at "bad" times (high volatility, chasing, low volume).
   * Call this only when opening a new position (not when closing). Returns { allowed, reason }.
   */
  protected applyEntryFilters(
    candles: OHLCCandle[],
    config: StrategyConfig,
    direction: TradeDirection,
    isClosing: boolean
  ): { allowed: boolean; reason?: string } {
    if (isClosing) return { allowed: true };

    const lastIdx = candles.length - 1;
    const close = candles[lastIdx]?.close;
    if (close == null || close <= 0) return { allowed: true };

    // ATR filter: skip when volatility is too high or (optionally) too low
    if (config.filterATREnabled) {
      const period = config.filterATRPeriod ?? 14;
      const maxPct = config.filterATRMaxPercent ?? 3;
      const minPct = config.filterATRMinPercent ?? 0;
      if (candles.length < period + 5) return { allowed: true }; // not enough data
      const atr = this.calculateATR(candles, period);
      const atrVal = atr[lastIdx];
      if (atrVal != null && !isNaN(atrVal)) {
        const atrPercent = (atrVal / close) * 100;
        if (atrPercent > maxPct) {
          return { allowed: false, reason: `ATR filter: volatility ${atrPercent.toFixed(2)}% > ${maxPct}%` };
        }
        if (minPct > 0 && atrPercent < minPct) {
          return { allowed: false, reason: `ATR filter: volatility ${atrPercent.toFixed(2)}% < ${minPct}%` };
        }
      }
    }

    // Extension filter: don't chase — skip long if price too far above SMA, short if too far below
    if (config.filterExtensionEnabled) {
      const smaPeriod = config.filterExtensionSmaPeriod ?? 20;
      const maxPct = config.filterExtensionMaxPercent ?? 2;
      if (candles.length < smaPeriod + 1) return { allowed: true };
      const closes = candles.map(c => c.close);
      const sma = this.calculateSMA(closes, smaPeriod);
      const smaVal = sma[lastIdx];
      if (smaVal != null && !isNaN(smaVal) && smaVal > 0) {
        const pctFromSma = ((close - smaVal) / smaVal) * 100;
        if (direction === 'long' && pctFromSma > maxPct) {
          return { allowed: false, reason: `Extension filter: price ${pctFromSma.toFixed(2)}% above SMA (max ${maxPct}%)` };
        }
        if (direction === 'short' && pctFromSma < -maxPct) {
          return { allowed: false, reason: `Extension filter: price ${Math.abs(pctFromSma).toFixed(2)}% below SMA (max ${maxPct}%)` };
        }
      }
    }

    // Volume filter: skip when recent average volume is below threshold
    if (config.filterVolumeEnabled && (config.filterVolumeMinAvg ?? 0) > 0) {
      const lookback = config.filterVolumeLookback ?? 5;
      const minAvg = config.filterVolumeMinAvg!;
      if (candles.length < lookback) return { allowed: true };
      let sum = 0;
      for (let i = 0; i < lookback; i++) {
        sum += candles[lastIdx - i].volume ?? 0;
      }
      const avgVol = sum / lookback;
      if (avgVol < minAvg) {
        return { allowed: false, reason: `Volume filter: avg volume ${avgVol.toFixed(0)} < ${minAvg}` };
      }
    }

    return { allowed: true };
  }
}

