import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * Bollinger Band Bounce Strategy
 *
 * Long when price touches or breaks below lower band then bounces back inside.
 * Short when price touches or breaks above upper band then rejects back inside.
 *
 * Mean reversion at volatility extremes. Supports HTF filter and entry filters.
 */
export class BollingerBounceStrategy extends BaseStrategy {
  name = 'bollinger-bounce';
  description = 'Bollinger Band bounce: long at lower band + bounce, short at upper band + rejection. Optional HTF and entry filters.';

  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const period = (config.bbPeriod as number) ?? 20;
    const stdDevMult = (config.bbStdDev as number) ?? 2;
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = (config.htfSmaPeriod as number) ?? 20;
    const htfFilterOnClose = (config.htfFilterOnClose as boolean) ?? true;

    const minCandles = period + 5;
    if (candles.length < minCandles) {
      return { shouldTrade: false, strategyName: this.name };
    }

    const closes = candles.map(c => c.close);
    const { upper, lower } = this.calculateBollingerBands(closes, period, stdDevMult);
    const lastIndex = candles.length - 2;

    const lastClose = closes[lastIndex];
    const lastLow = candles[lastIndex].low;
    const lastHigh = candles[lastIndex].high;
    const lastUpper = upper[lastIndex];
    const lastLower = lower[lastIndex];

    if (isNaN(lastUpper) || isNaN(lastLower)) {
      return { shouldTrade: false, strategyName: this.name };
    }

    // Touched lower band: low at or below lower band; bounce: close back inside (above lower) or bullish candle
    const touchedLower = lastLow <= lastLower * 1.002; // small tolerance
    const bounceFromLower = lastClose > lastLower || candles[lastIndex].close > candles[lastIndex].open;

    // Touched upper band: high at or above upper band; rejection: close back inside (below upper) or bearish candle
    const touchedUpper = lastHigh >= lastUpper * 0.998;
    const rejectionFromUpper = lastClose < lastUpper || candles[lastIndex].close < candles[lastIndex].open;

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

    logger.debug(`Bollinger Bounce: close=${lastClose.toFixed(2)} upper=${lastUpper?.toFixed(2)} lower=${lastLower?.toFixed(2)}`);

    if (touchedLower && bounceFromLower) {
      const closing = isClosing('long');
      if (htfEnabled && htfBias === 'bearish' && shouldApplyHtf(closing)) {
        logger.info('Bollinger Bounce: Long FILTERED - HTF bearish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'long', false);
      if (!filterResult.allowed) {
        logger.info(`Bollinger Bounce: Long FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info('Bollinger Bounce: LONG - Price bounced from lower band');
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `Bollinger lower band bounce (BB ${period}, ${stdDevMult}σ)`,
          confidence: 0.7,
        },
        strategyName: this.name,
      };
    }

    if (touchedUpper && rejectionFromUpper) {
      const closing = isClosing('short');
      if (htfEnabled && htfBias === 'bullish' && shouldApplyHtf(closing)) {
        logger.info('Bollinger Bounce: Short FILTERED - HTF bullish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'short', false);
      if (!filterResult.allowed) {
        logger.info(`Bollinger Bounce: Short FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info('Bollinger Bounce: SHORT - Price rejected from upper band');
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `Bollinger upper band rejection (BB ${period}, ${stdDevMult}σ)`,
          confidence: 0.7,
        },
        strategyName: this.name,
      };
    }

    return { shouldTrade: false, strategyName: this.name };
  }
}

export default BollingerBounceStrategy;
