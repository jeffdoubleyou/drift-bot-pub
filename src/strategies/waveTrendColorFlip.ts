import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * Wave Trend Color Flip Strategy
 * 
 * This strategy generates signals based on color changes at overbought/oversold levels:
 * - When in OVERSOLD territory and color flips from red → green → LONG
 * - When in OVERBOUGHT territory and color flips from green → red → SHORT
 * 
 * The Wave Trend oscillator uses:
 * - WT1: Main wave trend line (EMA of channel index)
 * - WT2: Signal line (SMA of WT1)
 * - Color is green when WT1 > WT2, red when WT1 < WT2
 * 
 * Higher Time Frame (HTF) Filter:
 * When enabled, trades are only taken if they align with the HTF SMA trend:
 * - Long signals only trigger when price is ABOVE the HTF SMA (bullish bias)
 * - Short signals only trigger when price is BELOW the HTF SMA (bearish bias)
 * 
 * HTF Filter on Close:
 * By default, HTF filter applies to both opening and closing positions.
 * Set htfFilterOnClose=false to disable HTF filter when closing positions,
 * allowing signals to close trades even if HTF would normally filter them.
 */
export class WaveTrendColorFlipStrategy extends BaseStrategy {
  name = 'wavetrend-colorflip';
  description = 'Wave Trend strategy that signals on color flips at overbought/oversold levels. Long when oversold + red→green, short when overbought + green→red. Optional HTF SMA filter with configurable close behavior.';
  
  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const channelLength = (config.wtChannelLength as number) || 10;
    const averageLength = (config.wtAverageLength as number) || 21;
    const oversoldLevel = (config.wtOversoldLevel as number) || -60;
    const overboughtLevel = (config.wtOverboughtLevel as number) || 60;
    
    // HTF filter settings
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = (config.htfSmaPeriod as number) || 20;
    const htfTimeframe = (config.htfTimeframe as number) || 60;
    const htfFilterOnClose = (config.htfFilterOnClose as boolean) ?? true; // Default: apply HTF filter on close
    
    // Check if we have a current position
    const currentPosition = context?.currentPosition;
    
    const minCandles = Math.max(channelLength, averageLength) + 10;
    
    if (candles.length < minCandles) {
      logger.debug(`WaveTrend ColorFlip: Not enough candles (${candles.length}/${minCandles} required)`);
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
    
    if (isNaN(wt1[lastIndex]) || isNaN(wt2[lastIndex]) || 
        isNaN(wt1[prevIndex]) || isNaN(wt2[prevIndex])) {
      logger.debug('WaveTrend ColorFlip: Not enough data for valid calculation');
      return {
        shouldTrade: false,
        strategyName: this.name,
      };
    }
    
    const lastWT1 = wt1[lastIndex];
    const lastWT2 = wt2[lastIndex];
    const prevWT1 = wt1[prevIndex];
    const prevWT2 = wt2[prevIndex];
    
    // Determine colors
    const lastColor = this.getWaveTrendColor(lastWT1, lastWT2);
    const prevColor = this.getWaveTrendColor(prevWT1, prevWT2);
    
    // Check overbought/oversold conditions
    const isOversold = lastWT1 < oversoldLevel || prevWT1 < oversoldLevel;
    const isOverbought = lastWT1 > overboughtLevel || prevWT1 > overboughtLevel;
    
    // Zone description
    const zone = isOversold ? 'OVERSOLD' : isOverbought ? 'OVERBOUGHT' : 'NEUTRAL';
    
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
    
    logger.info(`WaveTrend ColorFlip: WT1=${lastWT1.toFixed(2)} WT2=${lastWT2.toFixed(2)} | Color: ${prevColor}→${lastColor} | Zone: ${zone}`);
    
    // Long signal: was oversold AND color flipped from red to green
    if (isOversold && prevColor === 'red' && lastColor === 'green') {
      // Check if we're closing a position (signal direction opposite to current position)
      const isClosing = currentPosition?.direction === 'short';
      // Skip HTF filter if we're closing and htfFilterOnClose is false
      const shouldApplyHtfFilter = !isClosing || htfFilterOnClose;
      
      if (htfEnabled && htfBias === 'bearish' && shouldApplyHtfFilter) {
        logger.info(`WaveTrend ColorFlip: Long signal FILTERED - HTF bias is bearish (price below HTF SMA)`);
        return {
          shouldTrade: false,
          strategyName: this.name,
        };
      }
      
      if (isClosing && !htfFilterOnClose) {
        logger.info(`WaveTrend ColorFlip: Long signal (closing short) - HTF filter bypassed`);
      }
      
      // Entry filters: always apply when opening a position (including after a flip)
      const filterResult = this.applyEntryFilters(candles, config, 'long', false);
      if (!filterResult.allowed) {
        logger.info(`WaveTrend ColorFlip: Long signal FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      
      const htfInfo = htfEnabled && htfSMAValue 
        ? ` (HTF aligned: ${htfBias})` 
        : '';
      
      logger.info('WaveTrend ColorFlip: LONG signal! Oversold + Red→Green flip' + htfInfo);
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `Wave Trend oversold (WT1=${lastWT1.toFixed(2)}) with bullish color flip (red→green)${htfInfo}`,
          confidence: htfBias === 'bullish' ? 0.85 : Math.min(0.9, 0.7 + Math.abs(lastWT1 / 100) * 0.2),
        },
        strategyName: this.name,
      };
    }
    
    // Short signal: was overbought AND color flipped from green to red
    if (isOverbought && prevColor === 'green' && lastColor === 'red') {
      // Check if we're closing a position (signal direction opposite to current position)
      const isClosing = currentPosition?.direction === 'long';
      // Skip HTF filter if we're closing and htfFilterOnClose is false
      const shouldApplyHtfFilter = !isClosing || htfFilterOnClose;
      
      if (htfEnabled && htfBias === 'bullish' && shouldApplyHtfFilter) {
        logger.info(`WaveTrend ColorFlip: Short signal FILTERED - HTF bias is bullish (price above HTF SMA)`);
        return {
          shouldTrade: false,
          strategyName: this.name,
        };
      }
      
      if (isClosing && !htfFilterOnClose) {
        logger.info(`WaveTrend ColorFlip: Short signal (closing long) - HTF filter bypassed`);
      }
      
      // Entry filters: always apply when opening a position (including after a flip)
      const filterResult = this.applyEntryFilters(candles, config, 'short', false);
      if (!filterResult.allowed) {
        logger.info(`WaveTrend ColorFlip: Short signal FILTERED - ${filterResult.reason}`);
        return { shouldTrade: false, strategyName: this.name };
      }
      
      const htfInfo = htfEnabled && htfSMAValue 
        ? ` (HTF aligned: ${htfBias})` 
        : '';
      
      logger.info('WaveTrend ColorFlip: SHORT signal! Overbought + Green→Red flip' + htfInfo);
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `Wave Trend overbought (WT1=${lastWT1.toFixed(2)}) with bearish color flip (green→red)${htfInfo}`,
          confidence: htfBias === 'bearish' ? 0.85 : Math.min(0.9, 0.7 + Math.abs(lastWT1 / 100) * 0.2),
        },
        strategyName: this.name,
      };
    }
    
    logger.debug('WaveTrend ColorFlip: No signal - conditions not met');
    return {
      shouldTrade: false,
      strategyName: this.name,
    };
  }
}

export default WaveTrendColorFlipStrategy;

