import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * ATR Breakout Strategy
 *
 * Long when price closes above N-period high and ATR confirms volatility.
 * Short when price closes below N-period low.
 *
 * Trend-following breakout. Uses ATR to avoid dead markets. Supports HTF and entry filters.
 */
export class ATRBreakoutStrategy extends BaseStrategy {
  name = 'atr-breakout';
  description = 'ATR breakout: long on close above N-period high, short on close below N-period low. ATR volatility filter. Optional HTF and entry filters.';

  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const lookback = (config.breakoutLookback as number) ?? 20;
    const atrPeriod = (config.atrBreakoutPeriod as number) ?? 14;
    const atrMinPct = (config.atrBreakoutMinPercent as number) ?? 0.3; // Skip if ATR too low (dead market)
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = (config.htfSmaPeriod as number) ?? 20;
    const htfFilterOnClose = (config.htfFilterOnClose as boolean) ?? true;

    const minCandles = Math.max(lookback, atrPeriod) + 5;
    if (candles.length < minCandles) {
      return { shouldTrade: false, strategyName: this.name };
    }

    const lastIndex = candles.length - 2;
    const lastClose = candles[lastIndex].close;

    // N-period high/low of the lookback candles before the signal candle
    let periodHigh = -Infinity;
    let periodLow = Infinity;
    for (let i = Math.max(0, lastIndex - lookback); i < lastIndex; i++) {
      periodHigh = Math.max(periodHigh, candles[i].high);
      periodLow = Math.min(periodLow, candles[i].low);
    }

    const atr = this.calculateATR(candles, atrPeriod);
    const atrVal = atr[lastIndex];
    const atrPct = atrVal != null && !isNaN(atrVal) && lastClose > 0
      ? (atrVal / lastClose) * 100
      : 0;

    if (atrPct < atrMinPct) {
      logger.debug(`ATR Breakout: ATR ${atrPct.toFixed(2)}% < min ${atrMinPct}%, skipping (dead market)`);
      return { shouldTrade: false, strategyName: this.name };
    }

    const brokeAbove = lastClose > periodHigh;
    const brokeBelow = lastClose < periodLow;

    if (!brokeAbove && !brokeBelow) {
      return { shouldTrade: false, strategyName: this.name };
    }

    let htfBias: 'bullish' | 'bearish' | 'neutral' = 'neutral';
    if (htfEnabled && context?.htfCandles && context.htfCandles.length >= htfPeriod + 1) {
      const htfCloses = context.htfCandles.map(c => c.close);
      const htfSma = this.calculateSMA(htfCloses, htfPeriod);
      const htfLastIndex = context.htfCandles.length - 2;
      if (!isNaN(htfSma[htfLastIndex])) {
        const htfPrice = context.htfCandles[htfLastIndex].close;
        htfBias = htfPrice > htfSma[htfLastIndex] ? 'bullish' : 'bearish';
      }
    }

    const currentPosition = context?.currentPosition;
    const isClosing = (dir: 'long' | 'short') =>
      (dir === 'long' && currentPosition?.direction === 'short') ||
      (dir === 'short' && currentPosition?.direction === 'long');
    const shouldApplyHtf = (closing: boolean) => !closing || htfFilterOnClose;

    if (brokeAbove) {
      if (htfEnabled && htfBias === 'bearish' && shouldApplyHtf(isClosing('long'))) {
        logger.info('ATR Breakout: Long FILTERED - HTF bearish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'long', false);
      if (!filterResult.allowed) {
        logger.info(`ATR Breakout: Long FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info(`ATR Breakout: LONG - Close above ${lookback}-period high`);
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `Breakout above ${lookback}-period high (ATR ${atrPct.toFixed(2)}%)`,
          confidence: htfBias === 'bullish' ? 0.8 : 0.7,
        },
        strategyName: this.name,
      };
    }

    if (brokeBelow) {
      if (htfEnabled && htfBias === 'bullish' && shouldApplyHtf(isClosing('short'))) {
        logger.info('ATR Breakout: Short FILTERED - HTF bullish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'short', false);
      if (!filterResult.allowed) {
        logger.info(`ATR Breakout: Short FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info(`ATR Breakout: SHORT - Close below ${lookback}-period low`);
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `Breakout below ${lookback}-period low (ATR ${atrPct.toFixed(2)}%)`,
          confidence: htfBias === 'bearish' ? 0.8 : 0.7,
        },
        strategyName: this.name,
      };
    }

    return { shouldTrade: false, strategyName: this.name };
  }
}

export default ATRBreakoutStrategy;
