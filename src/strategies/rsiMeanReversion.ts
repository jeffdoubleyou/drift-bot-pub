import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * RSI Mean Reversion Strategy
 *
 * Long when RSI is oversold (< 30) and shows a bounce (RSI turning up or bullish candle).
 * Short when RSI is overbought (> 70) and shows rejection (RSI turning down or bearish candle).
 *
 * Supports HTF filter and entry filters.
 */
export class RSIMeanReversionStrategy extends BaseStrategy {
  name = 'rsi-meanreversion';
  description = 'RSI mean reversion: long when oversold + bounce, short when overbought + rejection. Optional HTF and entry filters.';

  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const period = (config.rsiPeriod as number) ?? 14;
    const oversold = (config.rsiOversold as number) ?? 30;
    const overbought = (config.rsiOverbought as number) ?? 70;
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = (config.htfSmaPeriod as number) ?? 20;
    const htfFilterOnClose = (config.htfFilterOnClose as boolean) ?? true;

    const minCandles = period + 5;
    if (candles.length < minCandles) {
      logger.debug(`RSI MeanReversion: Not enough candles (${candles.length}/${minCandles})`);
      return { shouldTrade: false, strategyName: this.name };
    }

    const closes = candles.map(c => c.close);
    const rsi = this.calculateRSI(closes, period);
    const lastIndex = candles.length - 2;
    const prevIndex = lastIndex - 1;

    if (isNaN(rsi[lastIndex]) || isNaN(rsi[prevIndex])) {
      return { shouldTrade: false, strategyName: this.name };
    }

    const lastRSI = rsi[lastIndex];
    const prevRSI = rsi[prevIndex];
    const lastCandle = candles[lastIndex];

    // Bounce: RSI was lower and now higher, or bullish candle (close > open)
    const bullishBounce = prevRSI < lastRSI || lastCandle.close > lastCandle.open;
    const bearishRejection = prevRSI > lastRSI || lastCandle.close < lastCandle.open;

    let htfBias: 'bullish' | 'bearish' | 'neutral' = 'neutral';
    let htfSMAValue: number | null = null;

    if (htfEnabled && context?.htfCandles && context.htfCandles.length >= htfPeriod + 1) {
      const htfCloses = context.htfCandles.map(c => c.close);
      const htfSma = this.calculateSMA(htfCloses, htfPeriod);
      const htfLastIndex = context.htfCandles.length - 2;
      if (!isNaN(htfSma[htfLastIndex])) {
        htfSMAValue = htfSma[htfLastIndex];
        const htfPrice = context.htfCandles[htfLastIndex].close;
        htfBias = htfPrice > htfSMAValue ? 'bullish' : 'bearish';
      }
    }

    const currentPosition = context?.currentPosition;
    const isClosing = (dir: 'long' | 'short') =>
      (dir === 'long' && currentPosition?.direction === 'short') ||
      (dir === 'short' && currentPosition?.direction === 'long');
    const shouldApplyHtf = (closing: boolean) => !closing || htfFilterOnClose;

    logger.info(`RSI MeanReversion: RSI=${lastRSI.toFixed(1)} (prev=${prevRSI.toFixed(1)}) | oversold=${lastRSI < oversold} overbought=${lastRSI > overbought}`);

    if (lastRSI < oversold && bullishBounce) {
      const closing = isClosing('long');
      if (htfEnabled && htfBias === 'bearish' && shouldApplyHtf(closing)) {
        logger.info('RSI MeanReversion: Long FILTERED - HTF bearish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'long', false);
      if (!filterResult.allowed) {
        logger.info(`RSI MeanReversion: Long FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `RSI oversold bounce (RSI=${lastRSI.toFixed(1)} < ${oversold})`,
          confidence: 0.7 + (lastRSI < 20 ? 0.1 : 0),
        },
        strategyName: this.name,
      };
    }

    if (lastRSI > overbought && bearishRejection) {
      const closing = isClosing('short');
      if (htfEnabled && htfBias === 'bullish' && shouldApplyHtf(closing)) {
        logger.info('RSI MeanReversion: Short FILTERED - HTF bullish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'short', false);
      if (!filterResult.allowed) {
        logger.info(`RSI MeanReversion: Short FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `RSI overbought rejection (RSI=${lastRSI.toFixed(1)} > ${overbought})`,
          confidence: 0.7 + (lastRSI > 80 ? 0.1 : 0),
        },
        strategyName: this.name,
      };
    }

    return { shouldTrade: false, strategyName: this.name };
  }
}

export default RSIMeanReversionStrategy;
