import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * Wave Trend Zero Line Crossing Strategy
 * 
 * This strategy generates signals when the Wave Trend crosses the zero line:
 * - When WT1 crosses ABOVE zero → LONG
 * - When WT1 crosses BELOW zero → SHORT
 * 
 * This is a trend-following strategy that catches momentum shifts at the neutral zone.
 * 
 * Higher Time Frame (HTF) Filter:
 * When enabled, trades are only taken if they align with the HTF SMA trend:
 * - Long signals only trigger when price is ABOVE the HTF SMA (bullish bias)
 * - Short signals only trigger when price is BELOW the HTF SMA (bearish bias)
 */
export class WaveTrendZeroCrossStrategy extends BaseStrategy {
  name = 'wavetrend-zerocross';
  description = 'Wave Trend strategy that signals on zero line crossings. Long when crossing above zero, short when crossing below zero. Optional HTF SMA filter.';
  
  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const channelLength = (config.wtChannelLength as number) || 10;
    const averageLength = (config.wtAverageLength as number) || 21;
    const zeroLine = (config.wtZeroLine as number) || 0;
    
    // Optional: require color confirmation for stronger signals
    const requireColorConfirmation = (config.wtRequireColorConfirmation as boolean) ?? false;
    
    // HTF filter settings
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = (config.htfSmaPeriod as number) || 20;
    const htfTimeframe = (config.htfTimeframe as number) || 60;
    
    const minCandles = Math.max(channelLength, averageLength) + 10;
    
    if (candles.length < minCandles) {
      logger.debug(`WaveTrend ZeroCross: Not enough candles (${candles.length}/${minCandles} required)`);
      return {
        shouldTrade: false,
        strategyName: this.name,
      };
    }
    
    // Calculate Wave Trend
    const { wt1, wt2 } = this.calculateWaveTrend(candles, channelLength, averageLength);
    
    // Get the last two complete candles (excluding current in-progress candle)
    const lastIndex = candles.length - 2;
    const prevIndex = lastIndex - 1;
    
    if (isNaN(wt1[lastIndex]) || isNaN(wt1[prevIndex])) {
      logger.debug('WaveTrend ZeroCross: Not enough data for valid calculation');
      return {
        shouldTrade: false,
        strategyName: this.name,
      };
    }
    
    const lastWT1 = wt1[lastIndex];
    const lastWT2 = wt2[lastIndex];
    const prevWT1 = wt1[prevIndex];
    
    // Determine current color for confirmation
    const lastColor = this.getWaveTrendColor(lastWT1, lastWT2);
    
    // Check for zero line crossovers
    const crossedAbove = prevWT1 <= zeroLine && lastWT1 > zeroLine;
    const crossedBelow = prevWT1 >= zeroLine && lastWT1 < zeroLine;
    
    const crossType = crossedAbove ? 'BULLISH CROSS' : crossedBelow ? 'BEARISH CROSS' : 'NO CROSS';
    
    // HTF filter analysis
    let htfBias: 'bullish' | 'bearish' | 'neutral' = 'neutral';
    let htfSMAValue: number | null = null;
    
    if (htfEnabled) {
      if (context?.htfCandles && context.htfCandles.length >= htfPeriod + 1) {
        const htfCloses = context.htfCandles.map(c => c.close);
        const htfSma = this.calculateSMA(htfCloses, htfPeriod);
        
        // Use the last completed HTF candle
        const htfLastIndex = context.htfCandles.length - 2;
        
        if (!isNaN(htfSma[htfLastIndex])) {
          htfSMAValue = htfSma[htfLastIndex];
          const htfPrice = context.htfCandles[htfLastIndex].close;
          htfBias = htfPrice > htfSMAValue ? 'bullish' : 'bearish';
          
          const htfDistanceFromSMA = ((htfPrice - htfSMAValue) / htfSMAValue * 100).toFixed(3);
          const htfDistanceSign = htfPrice > htfSMAValue ? '+' : '';
          
          logger.info(`HTF(${htfTimeframe}m) SMA(${htfPeriod}): $${htfPrice.toFixed(2)} | SMA $${htfSMAValue.toFixed(2)} | ${htfDistanceSign}${htfDistanceFromSMA}% | ${htfBias.toUpperCase()}`);
        }
      } else {
        const haveCandles = context?.htfCandles?.length || 0;
        logger.debug(`HTF: Waiting for data (${haveCandles}/${htfPeriod + 1} candles)`);
      }
    }
    
    logger.info(`WaveTrend ZeroCross: WT1=${lastWT1.toFixed(2)} (prev=${prevWT1.toFixed(2)}) | Color: ${lastColor} | ${crossType}`);
    
    // Long signal: crossed above zero line
    if (crossedAbove) {
      // Optional color confirmation
      if (requireColorConfirmation && lastColor !== 'green') {
        logger.info('WaveTrend ZeroCross: Bullish cross but color not green, skipping');
        return {
          shouldTrade: false,
          strategyName: this.name,
        };
      }
      
      // Check HTF filter - only allow longs when HTF is bullish
      if (htfEnabled && htfBias === 'bearish') {
        logger.info(`WaveTrend ZeroCross: Long signal FILTERED - HTF bias is bearish (price below HTF SMA)`);
        return {
          shouldTrade: false,
          strategyName: this.name,
        };
      }
      
      // Entry filters: always apply when opening (including after a flip)
      const filterResult = this.applyEntryFilters(candles, config, 'long', false);
      if (!filterResult.allowed) {
        logger.info(`WaveTrend ZeroCross: Long signal FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      
      const htfInfo = htfEnabled && htfSMAValue 
        ? ` (HTF aligned: ${htfBias})` 
        : '';
      
      logger.info('WaveTrend ZeroCross: LONG signal! WT1 crossed above zero' + htfInfo);
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `Wave Trend crossed above zero (WT1: ${prevWT1.toFixed(2)} → ${lastWT1.toFixed(2)})${htfInfo}`,
          confidence: htfBias === 'bullish' ? 0.85 : (requireColorConfirmation && lastColor === 'green' ? 0.8 : 0.7),
        },
        strategyName: this.name,
      };
    }
    
    // Short signal: crossed below zero line
    if (crossedBelow) {
      // Optional color confirmation
      if (requireColorConfirmation && lastColor !== 'red') {
        logger.info('WaveTrend ZeroCross: Bearish cross but color not red, skipping');
        return {
          shouldTrade: false,
          strategyName: this.name,
        };
      }
      
      // Check HTF filter - only allow shorts when HTF is bearish
      if (htfEnabled && htfBias === 'bullish') {
        logger.info(`WaveTrend ZeroCross: Short signal FILTERED - HTF bias is bullish (price above HTF SMA)`);
        return {
          shouldTrade: false,
          strategyName: this.name,
        };
      }
      
      // Entry filters: always apply when opening (including after a flip)
      const filterResult = this.applyEntryFilters(candles, config, 'short', false);
      if (!filterResult.allowed) {
        logger.info(`WaveTrend ZeroCross: Short signal FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      
      const htfInfo = htfEnabled && htfSMAValue 
        ? ` (HTF aligned: ${htfBias})` 
        : '';
      
      logger.info('WaveTrend ZeroCross: SHORT signal! WT1 crossed below zero' + htfInfo);
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `Wave Trend crossed below zero (WT1: ${prevWT1.toFixed(2)} → ${lastWT1.toFixed(2)})${htfInfo}`,
          confidence: htfBias === 'bearish' ? 0.85 : (requireColorConfirmation && lastColor === 'red' ? 0.8 : 0.7),
        },
        strategyName: this.name,
      };
    }
    
    logger.debug('WaveTrend ZeroCross: No signal - no zero line crossing');
    return {
      shouldTrade: false,
      strategyName: this.name,
    };
  }
}

export default WaveTrendZeroCrossStrategy;

