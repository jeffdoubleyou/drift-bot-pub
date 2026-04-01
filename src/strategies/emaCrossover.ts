import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * EMA Crossover Strategy
 *
 * Long when fast EMA crosses above slow EMA.
 * Short when fast EMA crosses below slow EMA.
 *
 * Classic trend-following. Supports HTF filter and entry filters.
 */
export class EMACrossoverStrategy extends BaseStrategy {
  name = 'ema-crossover';
  description = 'EMA crossover: long when fast crosses above slow, short when fast crosses below. Optional HTF and entry filters.';

  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const fastPeriod = (config.emaFastPeriod as number) ?? 9;
    const slowPeriod = (config.emaSlowPeriod as number) ?? 21;
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = (config.htfSmaPeriod as number) ?? 20;
    const htfFilterOnClose = (config.htfFilterOnClose as boolean) ?? true;

    const minCandles = Math.max(fastPeriod, slowPeriod) + 5;
    if (candles.length < minCandles) {
      return { shouldTrade: false, strategyName: this.name };
    }

    const closes = candles.map(c => c.close);
    const emaFast = this.calculateEMA(closes, fastPeriod);
    const emaSlow = this.calculateEMA(closes, slowPeriod);
    const lastIndex = candles.length - 2;

    const cross = this.detectCrossover(emaFast, emaSlow, lastIndex);
    if (cross === 0) {
      logger.debug(`EMA Crossover: No cross at index ${lastIndex}`);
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

    if (cross === 1) {
      if (htfEnabled && htfBias === 'bearish' && shouldApplyHtf(isClosing('long'))) {
        logger.info('EMA Crossover: Long FILTERED - HTF bearish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'long', false);
      if (!filterResult.allowed) {
        logger.info(`EMA Crossover: Long FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info(`EMA Crossover: LONG - EMA(${fastPeriod}) crossed above EMA(${slowPeriod})`);
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `EMA(${fastPeriod}) crossed above EMA(${slowPeriod})`,
          confidence: htfBias === 'bullish' ? 0.8 : 0.7,
        },
        strategyName: this.name,
      };
    }

    if (cross === -1) {
      if (htfEnabled && htfBias === 'bullish' && shouldApplyHtf(isClosing('short'))) {
        logger.info('EMA Crossover: Short FILTERED - HTF bullish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'short', false);
      if (!filterResult.allowed) {
        logger.info(`EMA Crossover: Short FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info(`EMA Crossover: SHORT - EMA(${fastPeriod}) crossed below EMA(${slowPeriod})`);
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `EMA(${fastPeriod}) crossed below EMA(${slowPeriod})`,
          confidence: htfBias === 'bearish' ? 0.8 : 0.7,
        },
        strategyName: this.name,
      };
    }

    return { shouldTrade: false, strategyName: this.name };
  }
}

export default EMACrossoverStrategy;
