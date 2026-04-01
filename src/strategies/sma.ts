import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, StrategyContext, OHLCCandle } from '../types/index.js';
import { logger } from '../utils/logger.js';

/**
 * Simple Moving Average Crossover Strategy
 * 
 * This strategy generates signals based on price crossing the SMA line:
 * - When price crosses ABOVE the SMA → Long signal
 * - When price crosses BELOW the SMA → Short signal
 * 
 * Higher Time Frame (HTF) Filter:
 * When enabled, trades are only taken if they align with the HTF trend:
 * - Long signals only trigger when price is ABOVE the HTF SMA
 * - Short signals only trigger when price is BELOW the HTF SMA
 * 
 * We look at the previous completed candle to determine if a crossover occurred.
 */
export class SMAStrategy extends BaseStrategy {
  name = 'sma';
  description = 'Simple Moving Average crossover strategy. Generates signals when price crosses the SMA line. Optionally filters by higher time frame trend.';
  
  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult {
    const period = config.smaPeriod || 20;
    const htfEnabled = config.htfEnabled || false;
    const htfPeriod = config.htfSmaPeriod || 20;
    const htfTimeframe = config.htfTimeframe || 60;
    
    if (candles.length < period + 2) {
      logger.debug(`SMA: Not enough candles (${candles.length}/${period + 2} required)`);
      return {
        shouldTrade: false,
        strategyName: this.name,
      };
    }
    
    // Extract close prices
    const closes = candles.map(c => c.close);
    
    // Calculate SMA
    const sma = this.calculateSMA(closes, period);
    
    // Get the last two complete candles (excluding current in-progress candle)
    const lastIndex = candles.length - 2; // Previous completed candle
    const prevIndex = lastIndex - 1;      // Candle before that
    
    if (isNaN(sma[lastIndex]) || isNaN(sma[prevIndex])) {
      logger.info(`SMA(${period}): Not enough data for valid SMA calculation`);
      return {
        shouldTrade: false,
        strategyName: this.name,
      };
    }
    
    const lastCandle = candles[lastIndex];
    const prevCandle = candles[prevIndex];
    const lastSMA = sma[lastIndex];
    const prevSMA = sma[prevIndex];
    
    // Check for crossover
    const prevCrossedAbove = prevCandle.close > prevSMA;
    const lastCrossedAbove = lastCandle.close > lastSMA;
    
    // Calculate distance from SMA as percentage
    const distanceFromSMA = ((lastCandle.close - lastSMA) / lastSMA * 100).toFixed(3);
    const distanceSign = lastCandle.close > lastSMA ? '+' : '';
    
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
    
    logger.info(`SMA(${period}): Price $${lastCandle.close.toFixed(2)} | SMA $${lastSMA.toFixed(2)} | Diff: ${distanceSign}${distanceFromSMA}% | ${lastCrossedAbove ? 'ABOVE' : 'BELOW'}`);
    
    // Bullish crossover: price was below SMA, now above
    if (!prevCrossedAbove && lastCrossedAbove) {
      logger.info(`SMA: Bullish crossover detected! Price crossed above SMA(${period})`);
      
      // Check HTF filter - only allow longs when HTF is bullish
      if (htfEnabled && htfBias === 'bearish') {
        logger.info(`SMA: Long signal FILTERED - HTF bias is bearish (price below HTF SMA)`);
        return {
          shouldTrade: false,
          strategyName: this.name,
        };
      }
      
      const htfInfo = htfEnabled && htfSMAValue 
        ? ` (HTF aligned: ${htfBias})` 
        : '';
      
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `Price crossed above SMA(${period}). Close: ${lastCandle.close.toFixed(2)}, SMA: ${lastSMA.toFixed(2)}${htfInfo}`,
          confidence: htfBias === 'bullish' ? 0.8 : 0.7, // Higher confidence when HTF aligned
        },
        strategyName: this.name,
      };
    }
    
    // Bearish crossover: price was above SMA, now below
    if (prevCrossedAbove && !lastCrossedAbove) {
      logger.info(`SMA: Bearish crossover detected! Price crossed below SMA(${period})`);
      
      // Check HTF filter - only allow shorts when HTF is bearish
      if (htfEnabled && htfBias === 'bullish') {
        logger.info(`SMA: Short signal FILTERED - HTF bias is bullish (price above HTF SMA)`);
        return {
          shouldTrade: false,
          strategyName: this.name,
        };
      }
      
      const htfInfo = htfEnabled && htfSMAValue 
        ? ` (HTF aligned: ${htfBias})` 
        : '';
      
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `Price crossed below SMA(${period}). Close: ${lastCandle.close.toFixed(2)}, SMA: ${lastSMA.toFixed(2)}${htfInfo}`,
          confidence: htfBias === 'bearish' ? 0.8 : 0.7, // Higher confidence when HTF aligned
        },
        strategyName: this.name,
      };
    }
    
    logger.debug('SMA: No crossover detected');
    return {
      shouldTrade: false,
      strategyName: this.name,
    };
  }
}

export default SMAStrategy;

