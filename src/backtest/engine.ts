import { OHLCCandle, StrategyConfig, StrategyContext, TradeDirection } from '../types/index.js';
import { Strategy } from '../types/index.js';
import { getStrategies } from '../strategies/index.js';

export interface BacktestConfig {
  symbol: string;
  startTime?: number;          // Start timestamp (ms), defaults to beginning of data
  endTime?: number;            // End timestamp (ms), defaults to end of data
  initialCapital: number;      // Starting capital in USDC
  tradeSizeUsdc: number;       // NOTIONAL position size (the leveraged amount you're trading)
  leverage: number;            // Leverage multiplier (collateral = tradeSizeUsdc / leverage)
  takeProfitPercent: number;   // TP as % of collateral
  stopLossPercent: number;     // SL as % of collateral
  trailingStopActivation?: number; // Activate trailing stop at X% profit (default: 3%)
  trailingStopDistance?: number;   // Trail X% below peak (default: 1%)
  profitProtectionTrigger?: number; // Activate profit protection when PnL hits this % (0 = disabled)
  profitProtectionFloor?: number;   // Close if PnL drops to this % after trigger
  liquidationThreshold?: number; // Liquidation at X% loss on collateral (default: 80%)
  enabledStrategies: string[]; // Strategy names to use
  strategyConfig: StrategyConfig;
  timeframe: number;           // Candle timeframe in minutes
  // Fees (charged on NOTIONAL, not collateral)
  makerFee?: number;           // Maker fee as decimal (e.g., 0.0002 = 0.02%)
  takerFee?: number;           // Taker fee as decimal (e.g., 0.0005 = 0.05%)
}

export interface BacktestTrade {
  id: number;
  direction: TradeDirection;
  entryTime: number;
  entryPrice: number;
  exitTime?: number;
  exitPrice?: number;
  notional: number;           // The leveraged position size
  collateral: number;         // notional / leverage = margin required
  leverage: number;
  pnl?: number;               // Absolute PnL in USDC
  pnlPercent?: number;        // PnL as % of collateral
  exitReason?: 'signal' | 'tp' | 'sl' | 'profit-protection' | 'end';
  strategy: string;
  entryFee: number;           // Fee on entry (charged on notional)
  exitFee: number;            // Fee on exit (charged on notional)
  totalFees: number;          // entryFee + exitFee
}

export interface BacktestResult {
  config: BacktestConfig;
  trades: BacktestTrade[];
  summary: BacktestSummary;
  equityCurve: { timestamp: number; equity: number }[];
}

export interface BacktestSummary {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  totalPnl: number;
  totalPnlPercent: number;
  totalFees: number;
  netPnl: number;
  netPnlPercent: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  sharpeRatio: number;
  profitFactor: number;
  avgWin: number;
  avgLoss: number;
  avgWinPercent: number;
  avgLossPercent: number;
  largestWin: number;
  largestLoss: number;
  avgTradeDuration: number;  // in minutes
  avgNotional: number;       // Average notional per trade
  startTime: number;
  endTime: number;
  durationDays: number;
  finalEquity: number;
  accountBlown: boolean;     // True if equity dropped below minimum threshold
}

interface SimulatedPosition {
  direction: TradeDirection;
  entryPrice: number;
  entryTime: number;
  notional: number;
  collateral: number;
  leverage: number;
  strategy: string;
  entryFee: number;
  peakPnLPercent: number;
  trailingStopActive: boolean;
  profitProtectionActive: boolean; // Whether profit protection is active (trigger hit)
}

export class BacktestEngine {
  private config: BacktestConfig;
  private strategies: Strategy[];
  private candles: OHLCCandle[] = [];
  private trades: BacktestTrade[] = [];
  private equityCurve: { timestamp: number; equity: number }[] = [];
  private position: SimulatedPosition | null = null;
  private equity: number;
  private tradeCounter = 0;
  private peakEquity: number;
  private maxDrawdown: number = 0;

  constructor(config: BacktestConfig) {
    this.config = config;
    this.equity = config.initialCapital;
    this.peakEquity = config.initialCapital;
    this.strategies = getStrategies(config.enabledStrategies);
    
    if (this.strategies.length === 0) {
      throw new Error(`No valid strategies found: ${config.enabledStrategies.join(', ')}`);
    }
  }

  /**
   * Run backtest on provided candle data
   * @param onProgress Optional callback (percent, current, total, trades, netPnl, currentTimestamp) for progress updates
   */
  run(
    candles: OHLCCandle[],
    htfCandles?: OHLCCandle[],
    onProgress?: (percent: number, current: number, total: number, trades: number, netPnl: number, currentTimestamp: number) => void
  ): BacktestResult {
    this.candles = candles;
    this.trades = [];
    this.equityCurve = [];
    this.position = null;
    this.equity = this.config.initialCapital;
    this.peakEquity = this.config.initialCapital;
    this.maxDrawdown = 0;
    this.tradeCounter = 0;

    if (candles.length < 50) {
      throw new Error('Not enough candle data for backtesting (minimum 50 candles)');
    }

    const { startTime, endTime } = this.config;
    
    // Filter candles by time range
    let filteredCandles = candles;
    if (startTime) {
      filteredCandles = filteredCandles.filter(c => c.timestamp >= startTime);
    }
    if (endTime) {
      filteredCandles = filteredCandles.filter(c => c.timestamp <= endTime);
    }

    // We need a lookback window for strategy calculations
    const lookbackPeriod = 100;
    const totalCandles = filteredCandles.length - lookbackPeriod;
    const progressInterval = 1000; // Report every N candles
    let lastReportedCandle = -progressInterval;

    // Walk through candles bar-by-bar
    for (let i = lookbackPeriod; i < filteredCandles.length; i++) {
      if (onProgress && totalCandles > 0) {
        const current = i - lookbackPeriod + 1;
        const percent = Math.floor((current / totalCandles) * 100);
        const shouldReport =
          current - lastReportedCandle >= progressInterval || current === totalCandles;
        if (shouldReport) {
          lastReportedCandle = current;
          const netPnl = this.equity - this.config.initialCapital;
          const currentTimestamp = filteredCandles[i].timestamp;
          onProgress(percent, current, totalCandles, this.trades.length, netPnl, currentTimestamp);
        }
      }

      const currentCandle = filteredCandles[i];
      const historicalCandles = filteredCandles.slice(0, i + 1);
      
      // Build HTF context if available
      const htfContext = this.buildHtfContext(currentCandle.timestamp, htfCandles);
      
      // Check TP/SL first
      this.checkTpSl(currentCandle);
      
      // Run strategy if no position or looking to flip
      this.runStrategy(historicalCandles, currentCandle, htfContext);
      
      // Update equity curve
      const currentEquity = this.calculateEquity(currentCandle.close);
      this.equityCurve.push({
        timestamp: currentCandle.timestamp,
        equity: currentEquity,
      });
      
      // Track drawdown
      if (currentEquity > this.peakEquity) {
        this.peakEquity = currentEquity;
      }
      const drawdown = this.peakEquity - currentEquity;
      if (drawdown > this.maxDrawdown) {
        this.maxDrawdown = drawdown;
      }
    }

    // Close any remaining position at end
    if (this.position) {
      const lastCandle = filteredCandles[filteredCandles.length - 1];
      this.closePosition(lastCandle.close, lastCandle.timestamp, 'end');
    }

    return {
      config: this.config,
      trades: this.trades,
      summary: this.calculateSummary(),
      equityCurve: this.equityCurve,
    };
  }

  private buildHtfContext(currentTimestamp: number, htfCandles?: OHLCCandle[]): StrategyContext {
    const context: StrategyContext = {};
    
    // Add HTF candles if enabled
    if (htfCandles && this.config.strategyConfig.htfEnabled) {
      // Filter HTF candles up to current time
      const relevantHtf = htfCandles.filter(c => c.timestamp <= currentTimestamp);
      context.htfCandles = relevantHtf;
    }
    
    // Add current position info (for strategies that need to know if closing)
    if (this.position) {
      context.currentPosition = {
        direction: this.position.direction,
      };
    }
    
    return context;
  }

  private runStrategy(candles: OHLCCandle[], currentCandle: OHLCCandle, context: StrategyContext): void {
    for (const strategy of this.strategies) {
      try {
        const result = strategy.execute(candles, this.config.strategyConfig, context);
        
        if (result.shouldTrade && result.signal) {
          const { direction } = result.signal;
          
          if (this.position) {
            // Check if signal is opposite to current position
            if (this.position.direction !== direction) {
              // Close current position
              this.closePosition(currentCandle.close, currentCandle.timestamp, 'signal');
              // Open new position
              this.openPosition(direction, currentCandle.close, currentCandle.timestamp, result.strategyName);
            }
          } else {
            // No position - open new one
            this.openPosition(direction, currentCandle.close, currentCandle.timestamp, result.strategyName);
          }
          
          // Only process first signal
          break;
        }
      } catch (error) {
        // Strategy error - skip
      }
    }
  }

  private checkTpSl(candle: OHLCCandle): void {
    if (!this.position) return;

    const { takeProfitPercent, stopLossPercent, leverage } = this.config;
    const liquidationThreshold = this.config.liquidationThreshold ?? 80;
    const trailingStopActivation = this.config.trailingStopActivation ?? 3;
    const trailingStopDistance = this.config.trailingStopDistance ?? 1;
    const profitProtectionTrigger = this.config.profitProtectionTrigger ?? 0;
    const profitProtectionFloor = this.config.profitProtectionFloor ?? 0;
    
    // Calculate PnL at different price points to find peak
    // For longs: peak is at highest price (candle.high)
    // For shorts: peak is at lowest price (candle.low)
    let peakPrice: number;
    if (this.position.direction === 'long') {
      peakPrice = candle.high; // Best case for long
    } else {
      peakPrice = candle.low; // Best case for short
    }
    
    const peakPriceChange = (peakPrice - this.position.entryPrice) / this.position.entryPrice;
    const peakPnLPercent = this.position.direction === 'long'
      ? peakPriceChange * leverage * 100
      : -peakPriceChange * leverage * 100;
    
    // Update peak PnL if this candle reached a new high
    if (peakPnLPercent > this.position.peakPnLPercent) {
      this.position.peakPnLPercent = peakPnLPercent;
    }
    
    // Calculate current PnL at close (for reference)
    const priceChange = (candle.close - this.position.entryPrice) / this.position.entryPrice;
    const pnlPercent = this.position.direction === 'long'
      ? priceChange * leverage * 100
      : -priceChange * leverage * 100;
    
    // Activate trailing stop if threshold reached
    if (!this.position.trailingStopActive && pnlPercent >= trailingStopActivation) {
      this.position.trailingStopActive = true;
    }
    // Activate profit protection if trigger reached (independent of trailing)
    if (profitProtectionTrigger > 0 && !this.position.profitProtectionActive && peakPnLPercent >= profitProtectionTrigger) {
      this.position.profitProtectionActive = true;
    }
    
    // Calculate price targets based on collateral percentage
    // TP/SL are % of collateral, so price change = (percent / 100) / leverage
    const tpPriceChange = takeProfitPercent / 100 / leverage;
    const slPriceChange = stopLossPercent / 100 / leverage;
    const liqPriceChange = liquidationThreshold / 100 / leverage;
    
    // Calculate trailing stop price (if active)
    let trailingStopPrice: number | null = null;
    if (this.position.trailingStopActive) {
      const trailingStopPercent = this.position.peakPnLPercent - trailingStopDistance;
      const trailingPriceChange = trailingStopPercent / 100 / leverage;
      if (this.position.direction === 'long') {
        trailingStopPrice = this.position.entryPrice * (1 + trailingPriceChange);
      } else {
        trailingStopPrice = this.position.entryPrice * (1 - trailingPriceChange);
      }
    }
    // Calculate profit protection floor price (if active)
    let profitProtectionFloorPrice: number | null = null;
    if (profitProtectionTrigger > 0 && this.position.profitProtectionActive) {
      const floorPriceChange = profitProtectionFloor / 100 / leverage;
      if (this.position.direction === 'long') {
        profitProtectionFloorPrice = this.position.entryPrice * (1 + floorPriceChange);
      } else {
        profitProtectionFloorPrice = this.position.entryPrice * (1 - floorPriceChange);
      }
    }
    
    let tpPrice: number;
    let slPrice: number;
    let liqPrice: number;
    
    if (this.position.direction === 'long') {
      tpPrice = this.position.entryPrice * (1 + tpPriceChange);
      slPrice = this.position.entryPrice * (1 - slPriceChange);
      liqPrice = this.position.entryPrice * (1 - liqPriceChange);
      
      // Check liquidation first (worst case within candle)
      if (candle.low <= liqPrice) {
        this.closePosition(liqPrice, candle.timestamp, 'sl'); // Liquidation treated as SL
        return;
      }
      // Check Take Profit (always takes priority)
      if (candle.high >= tpPrice) {
        this.closePosition(tpPrice, candle.timestamp, 'tp');
        return;
      }
      // Check Trailing Stop (if active)
      if (trailingStopPrice !== null && candle.low <= trailingStopPrice) {
        this.closePosition(trailingStopPrice, candle.timestamp, 'sl');
        return;
      }
      // Check Profit Protection (if active; close when price drops to floor)
      if (profitProtectionFloorPrice !== null && candle.low <= profitProtectionFloorPrice) {
        this.closePosition(profitProtectionFloorPrice, candle.timestamp, 'profit-protection');
        return;
      }
      // Check Stop Loss (hard stop)
      if (candle.low <= slPrice) {
        this.closePosition(slPrice, candle.timestamp, 'sl');
        return;
      }
    } else {
      tpPrice = this.position.entryPrice * (1 - tpPriceChange);
      slPrice = this.position.entryPrice * (1 + slPriceChange);
      liqPrice = this.position.entryPrice * (1 + liqPriceChange);
      
      // Check liquidation first (worst case within candle)
      if (candle.high >= liqPrice) {
        this.closePosition(liqPrice, candle.timestamp, 'sl'); // Liquidation treated as SL
        return;
      }
      // Check Take Profit (always takes priority)
      if (candle.low <= tpPrice) {
        this.closePosition(tpPrice, candle.timestamp, 'tp');
        return;
      }
      // Check Trailing Stop (if active)
      if (trailingStopPrice !== null && candle.high >= trailingStopPrice) {
        this.closePosition(trailingStopPrice, candle.timestamp, 'sl');
        return;
      }
      // Check Profit Protection (if active; close when price rises to floor for short)
      if (profitProtectionFloorPrice !== null && candle.high >= profitProtectionFloorPrice) {
        this.closePosition(profitProtectionFloorPrice, candle.timestamp, 'profit-protection');
        return;
      }
      // Check Stop Loss (hard stop)
      if (candle.high >= slPrice) {
        this.closePosition(slPrice, candle.timestamp, 'sl');
        return;
      }
    }
  }

  private openPosition(direction: TradeDirection, price: number, timestamp: number, strategy: string): void {
    const leverage = this.config.leverage;
    const notional = this.config.tradeSizeUsdc;
    const collateral = notional / leverage;
    
    // Minimum equity to continue trading (10% of initial capital)
    const minEquity = this.config.initialCapital * 0.10;
    if (this.equity < minEquity) {
      // Account blown - stop trading
      return;
    }
    
    // Check if we have enough equity for the collateral (margin)
    // Keep buffer for fees
    const feeBuffer = this.calculateFee(notional) * 2; // entry + exit fees
    const maxCollateral = this.equity - feeBuffer;
    
    if (maxCollateral <= 0) {
      return; // Can't afford fees
    }
    
    let finalNotional: number;
    let finalCollateral: number;
    
    if (collateral > maxCollateral) {
      // Scale down the position to what we can afford
      finalCollateral = maxCollateral;
      finalNotional = finalCollateral * leverage;
    } else {
      finalNotional = notional;
      finalCollateral = collateral;
    }
    
    // Minimum position size check ($10 notional minimum)
    if (finalNotional < 10) {
      return; // Position too small to be meaningful
    }
    
    const entryFee = this.calculateFee(finalNotional);
    this.equity -= entryFee;
    
      this.position = {
        direction,
        entryPrice: price,
        entryTime: timestamp,
        notional: finalNotional,
        collateral: finalCollateral,
        leverage,
        strategy,
        entryFee,
        peakPnLPercent: 0,
        trailingStopActive: false,
        profitProtectionActive: false,
      };
    
    this.tradeCounter++;
  }

  private closePosition(exitPrice: number, exitTime: number, reason: 'signal' | 'tp' | 'sl' | 'profit-protection' | 'end'): void {
    if (!this.position) return;

    const exitFee = this.calculateFee(this.position.notional);
    
    // Calculate PnL on notional position
    const priceChange = (exitPrice - this.position.entryPrice) / this.position.entryPrice;
    
    // PnL in absolute terms = price change × notional
    const pnlAbsolute = this.position.direction === 'long'
      ? priceChange * this.position.notional
      : -priceChange * this.position.notional;
    
    // PnL as % of collateral
    const pnlPercent = (pnlAbsolute / this.position.collateral) * 100;
    
    // Update equity (add PnL, subtract exit fee)
    this.equity += pnlAbsolute - exitFee;
    
    // Record trade
    this.trades.push({
      id: this.tradeCounter,
      direction: this.position.direction,
      entryTime: this.position.entryTime,
      entryPrice: this.position.entryPrice,
      exitTime,
      exitPrice,
      notional: this.position.notional,
      collateral: this.position.collateral,
      leverage: this.position.leverage,
      pnl: pnlAbsolute,
      pnlPercent,
      exitReason: reason,
      strategy: this.position.strategy,
      entryFee: this.position.entryFee,
      exitFee,
      totalFees: this.position.entryFee + exitFee,
    });
    
    this.position = null;
  }

  private calculateFee(notional: number): number {
    // Fees are charged on NOTIONAL (the actual trade value), not collateral
    // Use taker fee by default (market orders)
    const feeRate = this.config.takerFee ?? 0.0005; // 0.05% default
    return notional * feeRate;
  }

  private calculateEquity(currentPrice: number): number {
    if (!this.position) {
      return this.equity;
    }
    
    // Calculate unrealized PnL on notional
    const priceChange = (currentPrice - this.position.entryPrice) / this.position.entryPrice;
    const unrealizedPnl = this.position.direction === 'long'
      ? priceChange * this.position.notional
      : -priceChange * this.position.notional;
    
    return this.equity + unrealizedPnl;
  }

  private calculateSummary(): BacktestSummary {
    const closedTrades = this.trades.filter(t => t.exitPrice !== undefined);
    
    if (closedTrades.length === 0) {
      return this.emptyResult();
    }

    const winningTrades = closedTrades.filter(t => (t.pnl ?? 0) > 0);
    const losingTrades = closedTrades.filter(t => (t.pnl ?? 0) <= 0);
    
    const totalPnl = closedTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0);
    const totalFees = closedTrades.reduce((sum, t) => sum + t.totalFees, 0);
    
    const grossWins = winningTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0);
    const grossLosses = Math.abs(losingTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0));
    
    const avgWin = winningTrades.length > 0
      ? winningTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0) / winningTrades.length
      : 0;
    const avgLoss = losingTrades.length > 0
      ? Math.abs(losingTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0) / losingTrades.length)
      : 0;
    
    const avgWinPercent = winningTrades.length > 0
      ? winningTrades.reduce((sum, t) => sum + (t.pnlPercent ?? 0), 0) / winningTrades.length
      : 0;
    const avgLossPercent = losingTrades.length > 0
      ? Math.abs(losingTrades.reduce((sum, t) => sum + (t.pnlPercent ?? 0), 0) / losingTrades.length)
      : 0;
    
    const largestWin = Math.max(...winningTrades.map(t => t.pnl ?? 0), 0);
    const largestLoss = Math.abs(Math.min(...losingTrades.map(t => t.pnl ?? 0), 0));
    
    // Calculate average trade duration
    const durations = closedTrades.map(t => 
      ((t.exitTime ?? 0) - t.entryTime) / (1000 * 60) // in minutes
    );
    const avgTradeDuration = durations.reduce((a, b) => a + b, 0) / durations.length;
    
    // Calculate average notional per trade
    const avgNotional = closedTrades.reduce((sum, t) => sum + t.notional, 0) / closedTrades.length;
    
    // Calculate Sharpe ratio (simplified - using trade returns)
    const returns = closedTrades.map(t => (t.pnlPercent ?? 0) / 100);
    const avgReturn = returns.reduce((a, b) => a + b, 0) / returns.length;
    const stdDev = Math.sqrt(
      returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / returns.length
    );
    const sharpeRatio = stdDev > 0 ? (avgReturn / stdDev) * Math.sqrt(252) : 0; // Annualized
    
    const startTime = this.candles[0]?.timestamp ?? 0;
    const endTime = this.candles[this.candles.length - 1]?.timestamp ?? 0;
    const durationDays = (endTime - startTime) / (1000 * 60 * 60 * 24);

    const minEquity = this.config.initialCapital * 0.10;
    const accountBlown = this.equity < minEquity;

    return {
      totalTrades: closedTrades.length,
      winningTrades: winningTrades.length,
      losingTrades: losingTrades.length,
      winRate: (winningTrades.length / closedTrades.length) * 100,
      totalPnl,
      totalPnlPercent: (totalPnl / this.config.initialCapital) * 100,
      totalFees,
      netPnl: totalPnl - totalFees,
      netPnlPercent: ((totalPnl - totalFees) / this.config.initialCapital) * 100,
      maxDrawdown: this.maxDrawdown,
      maxDrawdownPercent: (this.maxDrawdown / this.peakEquity) * 100,
      sharpeRatio,
      profitFactor: grossLosses > 0 ? grossWins / grossLosses : grossWins > 0 ? Infinity : 0,
      avgWin,
      avgLoss,
      avgWinPercent,
      avgLossPercent,
      largestWin,
      largestLoss,
      avgTradeDuration,
      avgNotional,
      startTime,
      endTime,
      durationDays,
      finalEquity: this.equity,
      accountBlown,
    };
  }

  private emptyResult(): BacktestSummary {
    return {
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      winRate: 0,
      totalPnl: 0,
      totalPnlPercent: 0,
      totalFees: 0,
      netPnl: 0,
      netPnlPercent: 0,
      maxDrawdown: 0,
      maxDrawdownPercent: 0,
      sharpeRatio: 0,
      profitFactor: 0,
      avgWin: 0,
      avgLoss: 0,
      avgWinPercent: 0,
      avgLossPercent: 0,
      largestWin: 0,
      largestLoss: 0,
      avgTradeDuration: 0,
      avgNotional: 0,
      startTime: 0,
      endTime: 0,
      durationDays: 0,
      finalEquity: this.config.initialCapital,
      accountBlown: false,
    };
  }
}

/**
 * Format backtest results for console output
 */
export function formatBacktestReport(result: BacktestResult): string {
  const { summary, config } = result;
  
    const notional = config.tradeSizeUsdc;
    const collateral = notional / config.leverage;
    const takerFee = config.takerFee ?? 0.0005;
    const feePerTrade = notional * takerFee * 2; // entry + exit
  const lines: string[] = [
    '',
    '═══════════════════════════════════════════════════════════════',
    '                      BACKTEST RESULTS                          ',
    '═══════════════════════════════════════════════════════════════',
    '',
    `Strategy: ${config.enabledStrategies.join(', ')}`,
    `Symbol: ${config.symbol}`,
    `Period: ${new Date(summary.startTime).toLocaleDateString()} - ${new Date(summary.endTime).toLocaleDateString()} (${summary.durationDays.toFixed(1)} days)`,
    `Initial Capital: $${config.initialCapital.toFixed(2)}`,
    `Position Size: $${notional.toLocaleString()} notional @ ${config.leverage}x (collateral: $${collateral.toFixed(2)})`,
    `TP/SL: +${config.takeProfitPercent}% / -${config.stopLossPercent}% (of collateral)`,
    ...(config.trailingStopActivation && config.trailingStopDistance
      ? [`Trailing Stop: Activates at +${config.trailingStopActivation}%, trails ${config.trailingStopDistance}% below peak`]
      : []),
    ...((config.profitProtectionTrigger ?? 0) > 0
      ? [`Profit Protection: Trigger +${config.profitProtectionTrigger}%, floor +${config.profitProtectionFloor}%`]
      : []),
    `Fees: ~$${feePerTrade.toFixed(2)}/trade (${(takerFee * 100).toFixed(3)}% × 2 on notional)`,
    '',
    '───────────────────────────────────────────────────────────────',
    '                      PERFORMANCE SUMMARY                       ',
    '───────────────────────────────────────────────────────────────',
    '',
    `Total Trades:      ${summary.totalTrades}`,
    `Winning Trades:    ${summary.winningTrades} (${summary.winRate.toFixed(1)}%)`,
    `Losing Trades:     ${summary.losingTrades}`,
    '',
    `Gross PnL:         ${summary.totalPnl >= 0 ? '+' : ''}$${summary.totalPnl.toFixed(2)} (${summary.totalPnlPercent >= 0 ? '+' : ''}${summary.totalPnlPercent.toFixed(2)}%)`,
    `Total Fees:        -$${summary.totalFees.toFixed(2)}`,
    `Net PnL:           ${summary.netPnl >= 0 ? '+' : ''}$${summary.netPnl.toFixed(2)} (${summary.netPnlPercent >= 0 ? '+' : ''}${summary.netPnlPercent.toFixed(2)}%)`,
    `Final Equity:      $${summary.finalEquity.toFixed(2)}`,
    '',
    '───────────────────────────────────────────────────────────────',
    '                      RISK METRICS                              ',
    '───────────────────────────────────────────────────────────────',
    '',
    `Max Drawdown:      $${summary.maxDrawdown.toFixed(2)} (${summary.maxDrawdownPercent.toFixed(2)}%)`,
    `Profit Factor:     ${summary.profitFactor === Infinity ? '∞' : summary.profitFactor.toFixed(2)}`,
    `Sharpe Ratio:      ${summary.sharpeRatio.toFixed(2)}`,
    '',
    '───────────────────────────────────────────────────────────────',
    '                      TRADE STATISTICS                          ',
    '───────────────────────────────────────────────────────────────',
    '',
    `Avg Win:           +$${summary.avgWin.toFixed(2)} (+${summary.avgWinPercent.toFixed(2)}%)`,
    `Avg Loss:          -$${summary.avgLoss.toFixed(2)} (-${summary.avgLossPercent.toFixed(2)}%)`,
    `Largest Win:       +$${summary.largestWin.toFixed(2)}`,
    `Largest Loss:      -$${summary.largestLoss.toFixed(2)}`,
    `Avg Notional:      $${summary.avgNotional.toFixed(2)}`,
    `Avg Duration:      ${summary.avgTradeDuration.toFixed(0)} minutes`,
  ];
  
  if (summary.accountBlown) {
    lines.push('');
    lines.push('⚠️  ACCOUNT BLOWN - Equity dropped below 10% of initial capital');
  }
  
  lines.push('');
  lines.push('═══════════════════════════════════════════════════════════════');
  
  return lines.join('\n');
}

/**
 * Format currency with appropriate precision
 */
function formatCurrency(value: number, forceSign: boolean = false): string {
  const sign = forceSign && value >= 0 ? '+' : '';
  const absValue = Math.abs(value);
  
  if (absValue >= 1) {
    return `${sign}$${value.toFixed(2)}`;
  } else if (absValue >= 0.01) {
    return `${sign}$${value.toFixed(3)}`;
  } else {
    return `${sign}$${value.toFixed(4)}`;
  }
}

/**
 * Format trade list for console output
 * @param limit - Number of trades to show (0 = all trades)
 */
export function formatTradeList(trades: BacktestTrade[], limit: number = 20): string {
  // Define column widths
  const colWidths = {
    id: 4,
    dir: 5,
    entryTime: 23,
    entry: 9,
    exit: 9,
    notional: 8,
    pnl: 9,
    pnlPct: 7,
    fees: 8,
    exitReason: 6,
  };
  
  // Build header - trim first, then pad to exact width
  const header = [
    '#'.padStart(colWidths.id),
    'Dir'.padEnd(colWidths.dir),
    'Entry Time'.padEnd(colWidths.entryTime),
    'Entry'.padEnd(colWidths.entry),
    'Exit'.padEnd(colWidths.exit),
    'Notional'.padEnd(colWidths.notional),
    'PnL'.padEnd(colWidths.pnl),
    'PnL %'.padEnd(colWidths.pnlPct),
    'Fees'.padEnd(colWidths.fees),
    'Exit'.padEnd(colWidths.exitReason),
  ];
  
  // Join with separators
  const headerRow = header.join(' │ ');
  
  const separator = '─'.repeat(headerRow.length + 2);
  
  const lines: string[] = [
    '',
    limit === 0 ? 'All Trades:' : 'Recent Trades:',
    separator,
    `│ ${headerRow} │`,
    separator,
  ];
  
  const recentTrades = limit === 0 ? trades : trades.slice(-limit);
  
  for (const trade of recentTrades) {
    const id = String(trade.id).padStart(colWidths.id);
    const dir = trade.direction.toUpperCase().padEnd(colWidths.dir);
    const entryTime = new Date(trade.entryTime).toLocaleString().padEnd(colWidths.entryTime);
    const entryPrice = `$${trade.entryPrice.toFixed(0)}`.padStart(colWidths.entry);
    const exitPrice = trade.exitPrice 
      ? `$${trade.exitPrice.toFixed(0)}`.padStart(colWidths.exit) 
      : '    -    '.padStart(colWidths.exit);
    const notional = `$${trade.notional.toFixed(0)}`.padStart(colWidths.notional);
    const pnl = trade.pnl !== undefined 
      ? formatCurrency(trade.pnl, true).padStart(colWidths.pnl)
      : '    -    '.padStart(colWidths.pnl);
    const pnlPct = trade.pnlPercent !== undefined
      ? `${trade.pnlPercent >= 0 ? '+' : ''}${trade.pnlPercent.toFixed(1)}%`.padStart(colWidths.pnlPct)
      : '   -   '.padStart(colWidths.pnlPct);
    const fees = formatCurrency(trade.totalFees).padStart(colWidths.fees);
    const reasonMap: Record<string, string> = { 'tp': 'TP', 'sl': 'SL', 'signal': 'SIG', 'profit-protection': 'PROT', 'end': 'END' };
    const reason = (reasonMap[trade.exitReason || ''] || trade.exitReason || '-').padEnd(colWidths.exitReason);
    
    const row = [
      id,
      dir,
      entryTime,
      entryPrice,
      exitPrice,
      notional,
      pnl,
      pnlPct,
      fees,
      reason,
    ].join(' │ ');
    
    lines.push(`│ ${row} │`);
  }
  
  lines.push(separator);
  
  // Summary
  const totalFees = recentTrades.reduce((sum, t) => sum + t.totalFees, 0);
  const avgFees = recentTrades.length > 0 ? totalFees / recentTrades.length : 0;
  const avgNotional = recentTrades.length > 0 
    ? recentTrades.reduce((sum, t) => sum + t.notional, 0) / recentTrades.length 
    : 0;
  lines.push(`Avg notional: $${avgNotional.toFixed(2)} | Avg fee/trade: $${avgFees.toFixed(4)}`);
  
  return lines.join('\n');
}

