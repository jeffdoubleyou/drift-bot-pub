import cron from 'node-cron';
import { AppConfig, StrategyResult, StrategyContext, TradeDirection } from '../types/index.js';
import { DriftTradingClient } from '../trading/driftClient.js';
import { fetchHistoricalCandles, fetchCandlesSince } from '../api/driftData.js';
import { getCandles, insertCandles, getLatestCandle, getCandleCount, recordTrade, getOpenTrades, closeTrade, getAggregatedCandles } from '../database/index.js';
import { getStrategies } from '../strategies/index.js';
import { logger } from '../utils/logger.js';

const MAX_ORDER_RETRIES = 3;
const RETRY_DELAY_MS = 2000;

export class TradingBot {
  private config: AppConfig;
  private tradingClient: DriftTradingClient;
  private cronJob: cron.ScheduledTask | null = null;
  private tpSlCronJob: cron.ScheduledTask | null = null;
  private isRunning = false;
  private isTpSlRunning = false;
  private lastExecutionTime = 0;
  /** Track highest PnL reached for trailing stop (per symbol) */
  private peakPnL: Map<string, number> = new Map();
  /** Track if trailing stop is active (per symbol) */
  private trailingStopActive: Map<string, boolean> = new Map();
  /** Track if profit protection is active (per symbol) - triggered when PnL hits trigger % */
  private profitProtectionActive: Map<string, boolean> = new Map();

  constructor(config: AppConfig) {
    this.config = config;
    this.tradingClient = new DriftTradingClient(config.wallet, config.trading);
  }

  /**
   * Initialize the bot: load historical data and setup trading client
   */
  async initialize(): Promise<void> {
    logger.info('Initializing trading bot...');
    
    // Initialize trading client
    await this.tradingClient.initialize();
    
    // Load/update historical candle data
    await this.syncCandleData();
    
    logger.info('Trading bot initialized successfully');
  }

  /**
   * Check if an error is an RPC/connection issue that warrants a retry
   */
  private isRpcError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('timeout') ||
           message.includes('Oracle data') ||
           message.includes('RPC') ||
           message.includes('undefined') ||
           message.includes('Cannot read properties') ||
           message.includes('fetch failed') ||
           message.includes('ECONNREFUSED');
  }

  /**
   * Open a position with retry logic for RPC failures
   */
  private async openPositionWithRetry(
    symbol: string,
    direction: TradeDirection,
    sizeUsdc: number,
    leverage: number
  ): Promise<string> {
    let lastError: Error | null = null;
    
    for (let attempt = 1; attempt <= MAX_ORDER_RETRIES; attempt++) {
      try {
        const txSig = await this.tradingClient.openPosition(symbol, direction, sizeUsdc, leverage);
        if (attempt > 1) {
          logger.info(`✅ Position opened successfully on attempt ${attempt}`);
        }
        return txSig;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        
        // Don't retry non-RPC errors (like "already have position")
        if (!this.isRpcError(error)) {
          throw lastError;
        }
        
        logger.warn(`⚠️ Open position attempt ${attempt}/${MAX_ORDER_RETRIES} failed: ${lastError.message}`);
        
        if (attempt < MAX_ORDER_RETRIES) {
          logger.info(`Refreshing subscriptions and waiting for healthy state...`);
          try {
            await this.tradingClient.refreshSubscriptions();
            // Verify oracle data is available before retrying
            const isHealthy = await this.tradingClient.waitForHealthy(symbol, 5000);
            if (!isHealthy) {
              logger.warn('Oracle data still unavailable after refresh');
            }
          } catch (refreshError) {
            logger.warn('Failed to refresh subscriptions:', refreshError);
          }
          await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
        }
      }
    }
    
    throw lastError || new Error('Failed to open position after max retries');
  }

  /**
   * Close a position with retry logic for RPC failures
   */
  private async closePositionWithRetry(symbol: string): Promise<string | null> {
    let lastError: Error | null = null;
    
    for (let attempt = 1; attempt <= MAX_ORDER_RETRIES; attempt++) {
      try {
        const txSig = await this.tradingClient.closePosition(symbol);
        if (attempt > 1) {
          logger.info(`✅ Position closed successfully on attempt ${attempt}`);
        }
        return txSig;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        
        // Don't retry non-RPC errors
        if (!this.isRpcError(error)) {
          throw lastError;
        }
        
        logger.warn(`⚠️ Close position attempt ${attempt}/${MAX_ORDER_RETRIES} failed: ${lastError.message}`);
        
        if (attempt < MAX_ORDER_RETRIES) {
          logger.info(`Refreshing subscriptions and waiting for healthy state...`);
          try {
            await this.tradingClient.refreshSubscriptions();
            // Verify oracle data is available before retrying
            const symbol = this.config.trading.symbol;
            const isHealthy = await this.tradingClient.waitForHealthy(symbol, 5000);
            if (!isHealthy) {
              logger.warn('Oracle data still unavailable after refresh');
            }
          } catch (refreshError) {
            logger.warn('Failed to refresh subscriptions:', refreshError);
          }
          await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
        }
      }
    }
    
    throw lastError || new Error('Failed to close position after max retries');
  }

  /**
   * Check if price has moved too much recently (to avoid chasing after big moves)
   * @returns true if the move is too big and we should skip the trade
   */
  private checkBigMoveFilter(candles: { open: number; close: number; high: number; low: number }[], direction: TradeDirection): { skip: boolean; movePercent: number } {
    const { maxRecentMovePercent, maxRecentMoveLookback } = this.config.trading;
    
    // If filter is disabled (0), don't skip
    if (maxRecentMovePercent <= 0) {
      return { skip: false, movePercent: 0 };
    }
    
    // Need at least lookback + 1 candles
    if (candles.length < maxRecentMoveLookback + 1) {
      return { skip: false, movePercent: 0 };
    }
    
    // Get the candles to analyze (most recent N candles)
    const recentCandles = candles.slice(-maxRecentMoveLookback);
    
    // Calculate the move from the first candle's open to the last candle's close
    const startPrice = recentCandles[0].open;
    const endPrice = recentCandles[recentCandles.length - 1].close;
    const movePercent = ((endPrice - startPrice) / startPrice) * 100;
    
    // For LONG signals, we want to skip if price already moved UP significantly
    // For SHORT signals, we want to skip if price already moved DOWN significantly
    const isBigMoveInSignalDirection = 
      (direction === 'long' && movePercent >= maxRecentMovePercent) ||
      (direction === 'short' && movePercent <= -maxRecentMovePercent);
    
    if (isBigMoveInSignalDirection) {
      logger.warn(`⚠️ BIG MOVE FILTER: Price moved ${movePercent > 0 ? '+' : ''}${movePercent.toFixed(2)}% in last ${maxRecentMoveLookback} candles (threshold: ${maxRecentMovePercent}%)`);
      logger.warn(`   Skipping ${direction.toUpperCase()} signal to avoid chasing. Waiting for next opportunity.`);
      return { skip: true, movePercent };
    }
    
    return { skip: false, movePercent };
  }

  /**
   * Calculate the minimum number of candles needed based on strategy requirements
   */
  private getRequiredCandleMinutes(): number {
    const { strategyConfig } = this.config.trading;
    
    // Base requirement: 24 hours for regular strategies
    let requiredMinutes = 1440;
    
    // If HTF is enabled, we need enough data to build HTF candles for the SMA
    if (strategyConfig.htfEnabled && strategyConfig.htfTimeframe) {
      const htfTimeframe = strategyConfig.htfTimeframe;
      const htfSmaPeriod = strategyConfig.htfSmaPeriod || 20;
      
      // Need htfSmaPeriod + buffer HTF candles, each requiring htfTimeframe minutes
      const htfRequiredMinutes = (htfSmaPeriod + 5) * htfTimeframe;
      requiredMinutes = Math.max(requiredMinutes, htfRequiredMinutes);
    }
    
    return requiredMinutes;
  }

  /**
   * Sync candle data from API to database
   */
  async syncCandleData(): Promise<void> {
    const { symbol, timeframe } = this.config.trading;
    
    const latestCandle = getLatestCandle(symbol);
    const candleCount = getCandleCount(symbol);
    const requiredMinutes = this.getRequiredCandleMinutes();
    const requiredCandles = Math.ceil(requiredMinutes / timeframe);
    
    if (!latestCandle || candleCount < requiredCandles) {
      // Initial load or need more data for HTF
      const needMore = candleCount > 0 && candleCount < requiredCandles;
      if (needMore) {
        logger.info(`Need more history for HTF filter (have ${candleCount}, need ${requiredCandles})`);
      } else {
        logger.info(`Loading initial candle data for ${symbol}...`);
      }
      
      const candles = await fetchHistoricalCandles(symbol, timeframe, requiredMinutes);
      const inserted = insertCandles(candles);
      logger.info(`Inserted ${inserted} candles into database`);
    } else {
      // Fill in any missing candles since last sync
      const timeSinceLastCandle = Date.now() - latestCandle.timestamp;
      const minutesSinceLastCandle = Math.floor(timeSinceLastCandle / 60000);
      
      if (minutesSinceLastCandle >= timeframe) {
        const candles = await fetchCandlesSince(symbol, timeframe, latestCandle.timestamp);
        
        // Filter to only candles newer than what we have
        const newCandles = candles.filter(c => c.timestamp > latestCandle.timestamp);
        
        if (newCandles.length > 0) {
          const inserted = insertCandles(newCandles);
          logger.info(`Synced ${inserted} new candles (${minutesSinceLastCandle} min gap)`);
        } else {
          logger.debug('No new candles to sync');
        }
      } else {
        logger.debug('Candle data is up to date');
      }
    }
  }

  /**
   * Check Take Profit, Stop Loss, and Trailing Stop conditions
   * Returns true if position was closed, false otherwise
   */
  async checkTpSl(): Promise<boolean> {
    if (this.isTpSlRunning) {
      logger.debug('Previous TP/SL check still running, skipping...');
      return false;
    }

    this.isTpSlRunning = true;

    try {
      const {
        symbol,
        leverage,
        takeProfitPercent,
        stopLossPercent,
        trailingStopActivation,
        trailingStopDistance,
        profitProtectionTrigger,
        profitProtectionFloor,
      } = this.config.trading;

      // Check current position
      const currentPosition = await this.tradingClient.getPosition(symbol);
      const hasPosition = currentPosition !== null;

      if (!hasPosition || currentPosition.entryPrice <= 0) {
        // No position - reset all tracking
        this.peakPnL.delete(symbol);
        this.trailingStopActive.delete(symbol);
        this.profitProtectionActive.delete(symbol);
        return false;
      }

      // Get real-time oracle price (not delayed candle data!)
      const currentPrice = this.tradingClient.getOraclePrice(symbol);
      const entryPrice = currentPosition.entryPrice;
      
      // Calculate PnL percentage on collateral
      // For long: (currentPrice - entryPrice) / entryPrice * leverage * 100
      // For short: (entryPrice - currentPrice) / entryPrice * leverage * 100
      const priceChangePercent = (currentPrice - entryPrice) / entryPrice;
      const pnlPercent = currentPosition.direction === 'long'
        ? priceChangePercent * leverage * 100
        : -priceChangePercent * leverage * 100;
      
      const pnlSign = pnlPercent >= 0 ? '+' : '';
      
      // Update peak PnL tracking
      const currentPeak = this.peakPnL.get(symbol) || 0;
      if (pnlPercent > currentPeak) {
        this.peakPnL.set(symbol, pnlPercent);
      }
      const peak = this.peakPnL.get(symbol) || 0;
      
      // Check if trailing stop should be activated
      const isTrailingActive = this.trailingStopActive.get(symbol) || false;
      if (!isTrailingActive && pnlPercent >= trailingStopActivation) {
        this.trailingStopActive.set(symbol, true);
        logger.info(`🔔 TRAILING STOP ACTIVATED at ${pnlSign}${pnlPercent.toFixed(2)}% (threshold: ${trailingStopActivation}%)`);
      }

      // Check if profit protection should be activated (independent of trailing)
      const isProfitProtectionActive = this.profitProtectionActive.get(symbol) || false;
      if (profitProtectionTrigger > 0 && !isProfitProtectionActive && pnlPercent >= profitProtectionTrigger) {
        this.profitProtectionActive.set(symbol, true);
        logger.info(`🛡️ PROFIT PROTECTION ACTIVATED at ${pnlSign}${pnlPercent.toFixed(2)}% (trigger: ${profitProtectionTrigger}%, floor: ${profitProtectionFloor}%)`);
      }
      
      // Calculate trailing stop level
      const trailingStopLevel = peak - trailingStopDistance;
      const trailingActive = this.trailingStopActive.get(symbol) || false;
      
      // Build status message
      let statusMsg = `📈 PnL: ${pnlSign}${pnlPercent.toFixed(2)}% | Entry: $${entryPrice.toFixed(2)} | Current: $${currentPrice.toFixed(2)}`;
      if (trailingActive) {
        statusMsg += ` | 🎯 Trail: ${trailingStopLevel.toFixed(2)}% (peak: ${peak.toFixed(2)}%)`;
      } else {
        statusMsg += ` | TP: +${takeProfitPercent}% | SL: -${stopLossPercent}%`;
        if (pnlPercent > 0) {
          statusMsg += ` | Trail activates at: +${trailingStopActivation}%`;
        }
      }
      if (profitProtectionTrigger > 0 && isProfitProtectionActive) {
        statusMsg += ` | 🛡️ Profit protect floor: ${profitProtectionFloor}%`;
      }
      logger.info(statusMsg);
      
      // Check Take Profit (always closes at TP regardless of trailing)
      if (pnlPercent >= takeProfitPercent) {
        logger.info(`🎯 TAKE PROFIT triggered! PnL ${pnlSign}${pnlPercent.toFixed(2)}% >= +${takeProfitPercent}%`);
        await this.closePositionWithRetry(symbol);
        
        // Record trade closure and reset tracking
        const openTrades = getOpenTrades(symbol);
        if (openTrades.length > 0) {
          closeTrade(openTrades[0].id, currentPrice, currentPosition.unrealizedPnl);
        }
        this.peakPnL.delete(symbol);
        this.trailingStopActive.delete(symbol);
        this.profitProtectionActive.delete(symbol);
        logger.info(`✅ Position closed at $${currentPrice.toFixed(2)} - Take Profit`);
        return true;
      }

      // Check Profit Protection (independent of trailing; only if triggered and PnL dropped to floor)
      if (profitProtectionTrigger > 0 && profitProtectionFloor >= 0 && isProfitProtectionActive && pnlPercent <= profitProtectionFloor) {
        logger.info(`🛡️ PROFIT PROTECTION triggered! PnL ${pnlSign}${pnlPercent.toFixed(2)}% <= floor ${profitProtectionFloor}%`);
        await this.closePositionWithRetry(symbol);
        const openTrades = getOpenTrades(symbol);
        if (openTrades.length > 0) {
          closeTrade(openTrades[0].id, currentPrice, currentPosition.unrealizedPnl);
        }
        this.peakPnL.delete(symbol);
        this.trailingStopActive.delete(symbol);
        this.profitProtectionActive.delete(symbol);
        logger.info(`✅ Position closed at $${currentPrice.toFixed(2)} - Profit Protection (locked in ${pnlPercent.toFixed(2)}% profit)`);
        return true;
      }
      
      // Check Trailing Stop (only if activated)
      if (trailingActive && pnlPercent <= trailingStopLevel) {
        logger.info(`📉 TRAILING STOP triggered! PnL ${pnlSign}${pnlPercent.toFixed(2)}% <= ${trailingStopLevel.toFixed(2)}% (peak was ${peak.toFixed(2)}%)`);
        await this.closePositionWithRetry(symbol);
        
        // Record trade closure and reset tracking
        const openTrades = getOpenTrades(symbol);
        if (openTrades.length > 0) {
          closeTrade(openTrades[0].id, currentPrice, currentPosition.unrealizedPnl);
        }
        this.peakPnL.delete(symbol);
        this.trailingStopActive.delete(symbol);
        this.profitProtectionActive.delete(symbol);
        logger.info(`✅ Position closed at $${currentPrice.toFixed(2)} - Trailing Stop (locked in ${trailingStopLevel.toFixed(2)}% profit)`);
        return true;
      }
      
      // Check Stop Loss (hard stop, regardless of trailing)
      if (pnlPercent <= -stopLossPercent) {
        logger.info(`🛑 STOP LOSS triggered! PnL ${pnlSign}${pnlPercent.toFixed(2)}% <= -${stopLossPercent}%`);
        await this.closePositionWithRetry(symbol);
        
        // Record trade closure and reset tracking
        const openTrades = getOpenTrades(symbol);
        if (openTrades.length > 0) {
          closeTrade(openTrades[0].id, currentPrice, currentPosition.unrealizedPnl);
        }
        this.peakPnL.delete(symbol);
        this.trailingStopActive.delete(symbol);
        this.profitProtectionActive.delete(symbol);
        logger.info(`❌ Position closed at $${currentPrice.toFixed(2)} - Stop Loss`);
        return true;
      }

      return false;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      
      // Check if this is an RPC/connection issue
      if (errorMessage.includes('timeout') || 
          errorMessage.includes('Oracle data') || 
          errorMessage.includes('RPC') ||
          errorMessage.includes('undefined')) {
        logger.warn(`⚠️ TP/SL check skipped - RPC issue: ${errorMessage}`);
      } else {
        logger.error('Error in TP/SL check:', error);
      }
      return false;
    } finally {
      this.isTpSlRunning = false;
    }
  }

  /**
   * Execute trading logic for the current candle
   */
  async executeTradingCycle(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Previous trading cycle still running, skipping...');
      return;
    }

    this.isRunning = true;
    const cycleStart = Date.now();

    try {
      const { symbol, enabledStrategies, strategyConfig, tradeSizeUsdc, leverage, takeProfitPercent, stopLossPercent } = this.config.trading;

      // Sync latest candle data
      await this.syncCandleData();

      // Get candles from database
      const candles = getCandles(symbol, 200);
      
      if (candles.length < 50) {
        logger.warn('Not enough candle data for strategy execution');
        return;
      }

      // Get enabled strategies
      const strategies = getStrategies(enabledStrategies);
      
      if (strategies.length === 0) {
        logger.warn('No valid strategies enabled');
        return;
      }

      // Check current position
      const currentPosition = await this.tradingClient.getPosition(symbol);
      const hasPosition = currentPosition !== null;

      // Get latest price and range for logging
      const latestCandle = candles[candles.length - 1];
      const price = latestCandle.close;
      
      // Calculate price range over last 100 candles
      const recentCandles = candles.slice(-100);
      const high = Math.max(...recentCandles.map(c => c.high));
      const low = Math.min(...recentCandles.map(c => c.low));
      const range = high - low;
      const positionInRange = range > 0 ? (price - low) / range : 0.5;
      
      // Create visual bar (20 chars wide)
      const barWidth = 20;
      const filledPos = Math.round(positionInRange * barWidth);
      const bar = '░'.repeat(filledPos) + '█' + '░'.repeat(barWidth - filledPos);
      
      const posStr = hasPosition ? currentPosition.direction.toUpperCase() : 'NONE';
      logger.info(`[${symbol}] $${price.toFixed(0)} [${bar}] L:$${low.toFixed(0)} H:$${high.toFixed(0)} | Pos: ${posStr}`);

      // Build strategy context with HTF data if enabled
      const strategyContext: StrategyContext = {};
      
      // Add current position info to context (for strategies that need to know if closing)
      if (hasPosition) {
        strategyContext.currentPosition = {
          direction: currentPosition.direction,
        };
      }
      
      if (strategyConfig.htfEnabled && strategyConfig.htfTimeframe) {
        const htfTimeframe = strategyConfig.htfTimeframe;
        const htfPeriod = strategyConfig.htfSmaPeriod || 20;
        const htfCandlesNeeded = htfPeriod + 1;
        
        // Get enough aggregated candles for the HTF SMA calculation
        const htfCandles = getAggregatedCandles(symbol, htfTimeframe, htfPeriod + 10);
        
        if (htfCandles.length >= htfCandlesNeeded) {
          strategyContext.htfCandles = htfCandles;
        } else if (htfCandles.length > 0) {
          logger.warn(`HTF: Only ${htfCandles.length}/${htfCandlesNeeded} candles available for ${htfTimeframe}m timeframe (need more history)`);
        } else {
          logger.warn(`HTF enabled but no aggregated candles available for ${htfTimeframe}m timeframe`);
        }
      }

      // Execute each strategy
      const results: StrategyResult[] = [];
      
      for (const strategy of strategies) {
        try {
          const result = strategy.execute(candles, strategyConfig, strategyContext);
          results.push(result);
          
          if (result.shouldTrade && result.signal) {
            logger.info(`🚨 SIGNAL from ${result.strategyName}: ${result.signal.direction.toUpperCase()} - ${result.signal.reason}`);
          }
        } catch (error) {
          logger.error(`Error executing strategy ${strategy.name}:`, error);
        }
      }

      // Aggregate signals (simple majority voting)
      const tradingSignals = results.filter(r => r.shouldTrade && r.signal);
      
      if (tradingSignals.length === 0) {
        logger.debug('No trading signals from strategies');
        return;
      }

      // Get the most confident signal
      const bestSignal = tradingSignals.reduce((best, current) => 
        (current.signal!.confidence > (best.signal?.confidence || 0)) ? current : best
      );

      if (!bestSignal.signal) return;

      const { direction, reason } = bestSignal.signal;

      // Trading logic
      if (hasPosition) {
        // Check if signal is opposite to current position
        if (currentPosition.direction !== direction) {
          // Check big move filter before flipping position
          const bigMoveCheck = this.checkBigMoveFilter(candles, direction);
          if (bigMoveCheck.skip) {
            logger.info(`Holding current ${currentPosition.direction} position instead of flipping`);
            return; // Skip this signal, hold current position
          }
          
          logger.info(`Signal direction (${direction}) differs from position (${currentPosition.direction}). Closing position...`);
          await this.closePositionWithRetry(symbol);
          
          // Record trade closure using oracle price
          const openTrades = getOpenTrades(symbol);
          if (openTrades.length > 0) {
            const exitPrice = this.tradingClient.getOraclePrice(symbol);
            const pnl = currentPosition.unrealizedPnl;
            closeTrade(openTrades[0].id, exitPrice, pnl);
          }

          // Open new position in opposite direction
          logger.info(`Opening new ${direction} position...`);
          await this.openPositionWithRetry(symbol, direction, tradeSizeUsdc, leverage);
          
          // Wait briefly for position data to update, then get actual fill price from Drift
          await new Promise(resolve => setTimeout(resolve, 1000));
          const newPosition = await this.tradingClient.getPosition(symbol);
          const entryPrice = newPosition?.entryPrice || this.tradingClient.getOraclePrice(symbol);
          
          recordTrade({
            symbol,
            direction,
            entryPrice,
            size: tradeSizeUsdc,
            leverage,
            strategy: bestSignal.strategyName,
          });

          // Calculate TP/SL based on actual entry price and collateral percentage
          // Price change needed = collateral% / leverage
          // E.g., 50% profit on collateral at 20x leverage = 2.5% price move
          const effectiveLeverage = leverage > 0 ? leverage : 10;
          const tpPriceChange = takeProfitPercent / 100 / effectiveLeverage;
          const slPriceChange = stopLossPercent / 100 / effectiveLeverage;
          
          const tpPrice = direction === 'long' 
            ? entryPrice * (1 + tpPriceChange)
            : entryPrice * (1 - tpPriceChange);
          const slPrice = direction === 'long'
            ? entryPrice * (1 - slPriceChange)
            : entryPrice * (1 + slPriceChange);
          
          logger.info(`📊 Entry: $${entryPrice.toFixed(2)} | TP: $${tpPrice.toFixed(2)} (+${takeProfitPercent}%) | SL: $${slPrice.toFixed(2)} (-${stopLossPercent}%)`);
        } else {
          logger.debug(`Signal direction matches current position, holding...`);
        }
      } else {
        // No position - check big move filter before opening
        const bigMoveCheck = this.checkBigMoveFilter(candles, direction);
        if (bigMoveCheck.skip) {
          return; // Skip this signal, wait for next opportunity
        }
        
        // Open new position
        logger.info(`Opening ${direction} position based on signal: ${reason}`);
        await this.openPositionWithRetry(symbol, direction, tradeSizeUsdc, leverage);
        
        // Wait briefly for position data to update, then get actual fill price from Drift
        await new Promise(resolve => setTimeout(resolve, 1000));
        const newPosition = await this.tradingClient.getPosition(symbol);
        const entryPrice = newPosition?.entryPrice || this.tradingClient.getOraclePrice(symbol);
        
        recordTrade({
          symbol,
          direction,
          entryPrice,
          size: tradeSizeUsdc,
          leverage,
          strategy: bestSignal.strategyName,
        });

        // Calculate TP/SL based on actual entry price and collateral percentage
        // Price change needed = collateral% / leverage
        const effectiveLeverage = leverage > 0 ? leverage : 10;
        const tpPriceChange = takeProfitPercent / 100 / effectiveLeverage;
        const slPriceChange = stopLossPercent / 100 / effectiveLeverage;
        
        const tpPrice = direction === 'long' 
          ? entryPrice * (1 + tpPriceChange)
          : entryPrice * (1 - tpPriceChange);
        const slPrice = direction === 'long'
          ? entryPrice * (1 - slPriceChange)
          : entryPrice * (1 + slPriceChange);
        
        logger.info(`📊 Entry: $${entryPrice.toFixed(2)} | TP: $${tpPrice.toFixed(2)} (+${takeProfitPercent}%) | SL: $${slPrice.toFixed(2)} (-${stopLossPercent}%)`);
      }

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      
      // Check if this is an RPC/connection issue
      if (errorMessage.includes('timeout') || 
          errorMessage.includes('Oracle data') || 
          errorMessage.includes('RPC') ||
          errorMessage.includes('undefined')) {
        logger.error(`⚠️ RPC connection issue detected: ${errorMessage}`);
        logger.info('Attempting to refresh subscriptions...');
        try {
          await this.tradingClient.refreshSubscriptions();
          logger.info('✅ Subscriptions refreshed successfully');
        } catch (refreshError) {
          logger.error('Failed to refresh subscriptions:', refreshError);
        }
      } else {
        logger.error('Error in trading cycle:', error);
      }
    } finally {
      this.isRunning = false;
      this.lastExecutionTime = Date.now() - cycleStart;
      logger.debug(`Trading cycle completed in ${this.lastExecutionTime}ms`);
    }
  }

  /**
   * Start the bot with scheduled execution
   */
  start(): void {
    const { timeframe, tpSlTimeframe } = this.config.trading;
    
    // Run strategy execution on the configured timeframe (at second 5 to ensure candle data is available)
    const strategyCronExpression = `5 */${timeframe} * * * *`;
    
    // Run TP/SL checks on the configured tpSlTimeframe (at second 30 to offset from strategy execution)
    const tpSlCronExpression = `30 */${tpSlTimeframe} * * * *`;
    
    logger.info(`Starting trading bot with ${timeframe}-minute timeframe`);
    logger.info(`TP/SL monitoring: every ${tpSlTimeframe} minute(s)`);
    logger.info(`Wallet: ${this.tradingClient.getWalletPublicKey()}`);
    logger.info(`Symbol: ${this.config.trading.symbol}`);
    logger.info(`Strategies: ${this.config.trading.enabledStrategies.join(', ')}`);
    
    // Execute immediately on start
    this.executeTradingCycle();
    this.checkTpSl();
    
    // Schedule recurring strategy execution
    this.cronJob = cron.schedule(strategyCronExpression, () => {
      this.executeTradingCycle();
    });
    
    // Schedule TP/SL monitoring on configured interval
    this.tpSlCronJob = cron.schedule(tpSlCronExpression, () => {
      this.checkTpSl();
    });
    
    logger.info('Trading bot started. Press Ctrl+C to stop.');
  }

  /**
   * Stop the bot
   */
  async stop(): Promise<void> {
    logger.info('Stopping trading bot...');
    
    if (this.cronJob) {
      this.cronJob.stop();
      this.cronJob = null;
    }
    
    if (this.tpSlCronJob) {
      this.tpSlCronJob.stop();
      this.tpSlCronJob = null;
    }
    
    await this.tradingClient.disconnect();
    
    logger.info('Trading bot stopped');
  }

  /**
   * Get bot status
   */
  getStatus(): {
    isRunning: boolean;
    lastExecutionTime: number;
    wallet: string;
    symbol: string;
    strategies: string[];
  } {
    return {
      isRunning: this.isRunning,
      lastExecutionTime: this.lastExecutionTime,
      wallet: this.tradingClient.getWalletPublicKey(),
      symbol: this.config.trading.symbol,
      strategies: this.config.trading.enabledStrategies,
    };
  }

  /**
   * Execute a single trading cycle (for testing)
   */
  async runOnce(): Promise<void> {
    await this.executeTradingCycle();
  }

  /**
   * Get the trading client for direct access
   */
  getTradingClient(): DriftTradingClient {
    return this.tradingClient;
  }
}

export default TradingBot;

