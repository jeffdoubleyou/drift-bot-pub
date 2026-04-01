import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * EMA + RSI Confluence Strategy
 *
 * Long when price is above EMA(period) and RSI crosses above 50.
 * Short when price is below EMA(period) and RSI crosses below 50.
 *
 * Trend + momentum filter. Reduces false signals in choppy markets.
 * Supports HTF filter and entry filters.
 */
export class EMARsiConfluenceStrategy extends BaseStrategy {
  name = 'ema-rsi-confluence';
  description = 'EMA + RSI confluence: long when price above EMA and RSI crosses above 50, short when below EMA and RSI crosses below 50. Optional HTF and entry filters.';

  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const emaPeriod = (config.emaRsiEmaPeriod as number) ?? 20;
    const rsiPeriod = (config.emaRsiRsiPeriod as number) ?? 14;
    const rsiMid = (config.emaRsiRsiMid as number) ?? 50;
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = (config.htfSmaPeriod as number) ?? 20;
    const htfFilterOnClose = (config.htfFilterOnClose as boolean) ?? true;

    const minCandles = Math.max(emaPeriod, rsiPeriod) + 5;
    if (candles.length < minCandles) {
      return { shouldTrade: false, strategyName: this.name };
    }

    const closes = candles.map(c => c.close);
    const ema = this.calculateEMA(closes, emaPeriod);
    const rsi = this.calculateRSI(closes, rsiPeriod);
    const lastIndex = candles.length - 2;
    const prevIndex = lastIndex - 1;

    const lastClose = closes[lastIndex];
    const lastEma = ema[lastIndex];
    const lastRsi = rsi[lastIndex];
    const prevRsi = rsi[prevIndex];

    if (isNaN(lastEma) || isNaN(lastRsi) || isNaN(prevRsi)) {
      return { shouldTrade: false, strategyName: this.name };
    }

    const priceAboveEma = lastClose > lastEma;
    const priceBelowEma = lastClose < lastEma;
    const rsiCrossedAboveMid = prevRsi <= rsiMid && lastRsi > rsiMid;
    const rsiCrossedBelowMid = prevRsi >= rsiMid && lastRsi < rsiMid;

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

    logger.debug(`EMA+RSI: close=${lastClose.toFixed(2)} EMA=${lastEma?.toFixed(2)} RSI=${lastRsi?.toFixed(1)}`);

    if (priceAboveEma && rsiCrossedAboveMid) {
      if (htfEnabled && htfBias === 'bearish' && shouldApplyHtf(isClosing('long'))) {
        logger.info('EMA+RSI Confluence: Long FILTERED - HTF bearish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'long', false);
      if (!filterResult.allowed) {
        logger.info(`EMA+RSI Confluence: Long FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info('EMA+RSI Confluence: LONG - Price above EMA, RSI crossed above 50');
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `Price above EMA(${emaPeriod}), RSI crossed above ${rsiMid}`,
          confidence: htfBias === 'bullish' ? 0.8 : 0.75,
        },
        strategyName: this.name,
      };
    }

    if (priceBelowEma && rsiCrossedBelowMid) {
      if (htfEnabled && htfBias === 'bullish' && shouldApplyHtf(isClosing('short'))) {
        logger.info('EMA+RSI Confluence: Short FILTERED - HTF bullish');
        return { shouldTrade: false, strategyName: this.name };
      }
      const filterResult = this.applyEntryFilters(candles, config, 'short', false);
      if (!filterResult.allowed) {
        logger.info(`EMA+RSI Confluence: Short FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      logger.info('EMA+RSI Confluence: SHORT - Price below EMA, RSI crossed below 50');
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `Price below EMA(${emaPeriod}), RSI crossed below ${rsiMid}`,
          confidence: htfBias === 'bearish' ? 0.8 : 0.75,
        },
        strategyName: this.name,
      };
    }

    return { shouldTrade: false, strategyName: this.name };
  }
}

export default EMARsiConfluenceStrategy;
