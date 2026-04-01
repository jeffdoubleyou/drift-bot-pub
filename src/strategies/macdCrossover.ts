import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * MACD Crossover Strategy
 *
 * Long when MACD line crosses above signal line.
 * Short when MACD line crosses below signal line.
 *
 * Optional: require histogram direction (only long when histogram turning positive, etc.)
 * Supports HTF filter and entry filters.
 */
export class MACDCrossoverStrategy extends BaseStrategy {
  name = 'macd-crossover';
  description = 'MACD crossover: long when MACD crosses above signal, short when below. Optional HTF and entry filters.';

  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const fastPeriod = (config.macdFast as number) ?? 12;
    const slowPeriod = (config.macdSlow as number) ?? 26;
    const signalPeriod = (config.macdSignal as number) ?? 9;
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = (config.htfSmaPeriod as number) ?? 20;
    const htfFilterOnClose = (config.htfFilterOnClose as boolean) ?? true;

    const minCandles = slowPeriod + signalPeriod + 5;
    if (candles.length < minCandles) {
      return { shouldTrade: false, strategyName: this.name };
    }

    const closes = candles.map(c => c.close);
    const { macd, signal } = this.calculateMACD(closes, fastPeriod, slowPeriod, signalPeriod);
    const lastIndex = candles.length - 2;

    const cross = this.detectCrossover(macd, signal, lastIndex);
    if (cross === 0) {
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
        logger.info('MACD Crossover: Long FILTERED - HTF bearish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'long', false);
      if (!filterResult.allowed) {
        logger.info(`MACD Crossover: Long FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info(`MACD Crossover: LONG - MACD crossed above signal`);
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `MACD(${fastPeriod},${slowPeriod},${signalPeriod}) crossed above signal`,
          confidence: htfBias === 'bullish' ? 0.8 : 0.7,
        },
        strategyName: this.name,
      };
    }

    if (cross === -1) {
      if (htfEnabled && htfBias === 'bullish' && shouldApplyHtf(isClosing('short'))) {
        logger.info('MACD Crossover: Short FILTERED - HTF bullish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'short', false);
      if (!filterResult.allowed) {
        logger.info(`MACD Crossover: Short FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info(`MACD Crossover: SHORT - MACD crossed below signal`);
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `MACD(${fastPeriod},${slowPeriod},${signalPeriod}) crossed below signal`,
          confidence: htfBias === 'bearish' ? 0.8 : 0.7,
        },
        strategyName: this.name,
      };
    }

    return { shouldTrade: false, strategyName: this.name };
  }
}

export default MACDCrossoverStrategy;
