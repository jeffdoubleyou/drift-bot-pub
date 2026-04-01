#!/usr/bin/env node
/**
 * Backtest Runner CLI
 * 
 * Usage:
 *   npm run backtest -- --symbol BTC-PERP --strategy wavetrend-colorflip --days 30
 * 
 * Options:
 *   --symbol        Trading pair (default: BTC-PERP)
 *   --strategy      Strategy name(s), comma-separated (default: from env)
 *   --timeframe     Timeframe in minutes (default: from env or 1)
 *   --days          Number of days to backtest (default: 30)
 *   --capital       Initial capital in USDC (default: 1000)
 *   --size          Trade size in USDC (default: from env or 25)
 *   --leverage      Leverage multiplier (default: from env or 10)
 *   --tp            Take profit % (default: from env or 5)
 *   --sl            Stop loss % (default: from env or 2)
 *   --htf           Enable HTF filter (default: from env)
 *   --htf-period    HTF SMA period (default: 20)
 *   --htf-tf        HTF timeframe in minutes (default: 60)
 *   --htf-filter-on-close  Apply HTF filter when closing positions (default: true)
 *   --trail-activation    Trailing stop activation % (default: from env)
 *   --trail-distance      Trailing stop distance % (default: from env)
 *   --profit-protection-trigger  Profit protection: trigger when PnL hits this % (0 = disabled)
 *   --profit-protection-floor    Profit protection: close if PnL drops to this % after trigger
 *   --filter-atr-enabled      Enable ATR entry filter (default: from env / false)
 *   --filter-atr-max-percent  Skip if ATR > this % of price (default: 3)
 *   --filter-extension-enabled   Enable extension/chase filter (default: from env / false)
 *   --filter-extension-max-percent  Skip if price beyond SMA by this % (default: 2)
 *   --trades        Show trade list (default: false)
 *   --limit         Max trades to show (default: 20, use 0 for all)
 *   --all-trades    Show all trades (equivalent to --trades --limit 0)
 *   --verbose       Show strategy logs during backtest (default: false)
 *   --taker-fee     Taker fee as decimal (e.g., 0.00033 = 0.033%, default: 0.0005)
 *   --maker-fee     Maker fee as decimal (e.g., 0.0002 = 0.02%, default: 0.0002)
 */

import { config as dotenvConfig } from 'dotenv';
dotenvConfig();

import { BacktestEngine, BacktestConfig, formatBacktestReport, formatTradeList } from './engine.js';
import { getCandles, getAggregatedCandles, getCandleCount } from '../database/index.js';
import { loadTradingConfig, loadStrategyConfig } from '../config/index.js';
import { StrategyConfig } from '../types/index.js';
import { setLogLevel } from '../utils/logger.js';

// Silence strategy logs during backtest unless --verbose is passed
const isVerbose = process.argv.includes('--verbose');
if (!isVerbose) {
  setLogLevel('warn');
}

function parseArgs(): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  const argv = process.argv.slice(2);
  
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  
  return args;
}

async function main() {
  const args = parseArgs();
  const tradingConfig = loadTradingConfig();
  const envStrategyConfig = loadStrategyConfig();
  
  // Parse arguments with defaults from env
  const symbol = (args.symbol as string) || tradingConfig.symbol;
  const strategies = args.strategy 
    ? (args.strategy as string).split(',').map(s => s.trim())
    : tradingConfig.enabledStrategies;
  const days = parseInt(args.days as string) || 30;
  const initialCapital = parseFloat(args.capital as string) || 1000;
  const tradeSizeUsdc = parseFloat(args.size as string) || tradingConfig.tradeSizeUsdc;
  const leverage = parseFloat(args.leverage as string) || tradingConfig.leverage;
  const takeProfitPercent = parseFloat(args.tp as string) || tradingConfig.takeProfitPercent;
  const stopLossPercent = parseFloat(args.sl as string) || tradingConfig.stopLossPercent;
  const showTrades = args.trades === true || args.trades === 'true' || args['all-trades'] === true;
  const tradeLimit = args['all-trades'] === true 
    ? 0  // 0 means all trades
    : (parseInt(args.limit as string) || 20);
  const timeframe = parseInt(args.timeframe as string) || tradingConfig.timeframe;

  // HTF settings (explicit --htf true/false overrides env)
  const htfEnabled = args.htf !== undefined
    ? (args.htf === true || args.htf === 'true')
    : envStrategyConfig.htfEnabled;
  const htfSmaPeriod = parseInt(args['htf-period'] as string) || envStrategyConfig.htfSmaPeriod || 20;
  const htfTimeframe = parseInt(args['htf-tf'] as string) || envStrategyConfig.htfTimeframe || 60;
  const htfFilterOnClose = args['htf-filter-on-close'] !== undefined
    ? (args['htf-filter-on-close'] === true || args['htf-filter-on-close'] === 'true')
    : (envStrategyConfig.htfFilterOnClose ?? true); // Default: true

  const toBool = (v: string | boolean | undefined) => v === true || v === 'true';

  // Entry filters: env or CLI (CLI wins so backtest works without relying on inline env)
  const strategyConfig: StrategyConfig = {
    ...envStrategyConfig,
    htfEnabled,
    htfSmaPeriod,
    htfTimeframe,
    htfFilterOnClose,
    filterATREnabled: args['filter-atr-enabled'] !== undefined ? toBool(args['filter-atr-enabled']) : envStrategyConfig.filterATREnabled,
    filterATRPeriod: args['filter-atr-period'] !== undefined ? parseInt(args['filter-atr-period'] as string) || 14 : envStrategyConfig.filterATRPeriod,
    filterATRMaxPercent: args['filter-atr-max-percent'] !== undefined ? parseFloat(args['filter-atr-max-percent'] as string) || 3 : envStrategyConfig.filterATRMaxPercent,
    filterATRMinPercent: args['filter-atr-min-percent'] !== undefined ? parseFloat(args['filter-atr-min-percent'] as string) ?? 0 : envStrategyConfig.filterATRMinPercent,
    filterExtensionEnabled: args['filter-extension-enabled'] !== undefined ? toBool(args['filter-extension-enabled']) : envStrategyConfig.filterExtensionEnabled,
    filterExtensionSmaPeriod: args['filter-extension-sma-period'] !== undefined ? parseInt(args['filter-extension-sma-period'] as string) || 20 : envStrategyConfig.filterExtensionSmaPeriod,
    filterExtensionMaxPercent: args['filter-extension-max-percent'] !== undefined ? parseFloat(args['filter-extension-max-percent'] as string) || 2 : envStrategyConfig.filterExtensionMaxPercent,
    filterVolumeEnabled: args['filter-volume-enabled'] !== undefined ? toBool(args['filter-volume-enabled']) : envStrategyConfig.filterVolumeEnabled,
    filterVolumeMinAvg: args['filter-volume-min-avg'] !== undefined ? parseFloat(args['filter-volume-min-avg'] as string) ?? 0 : envStrategyConfig.filterVolumeMinAvg,
    filterVolumeLookback: args['filter-volume-lookback'] !== undefined ? parseInt(args['filter-volume-lookback'] as string) || 5 : envStrategyConfig.filterVolumeLookback,
  };
  
  console.log('\n🔍 Loading candle data...');
  
  // Check available data
  const candleCount = getCandleCount(symbol);
  if (candleCount === 0) {
    console.error(`\n❌ No candle data found for ${symbol}`);
    console.log('   Run the bot first to collect data, or sync historical data.');
    process.exit(1);
  }
  
  // Calculate how many candles we need
  const candlesNeeded = Math.ceil((days * 24 * 60) / timeframe);
  
  console.log(`   Found ${candleCount} candles for ${symbol}`);
  console.log(`   Requesting ${candlesNeeded} candles for ${days} days`);
  
  // Load candles
  const candles = getCandles(symbol, Math.min(candlesNeeded, candleCount));
  
  if (candles.length < 100) {
    console.error(`\n❌ Not enough candle data (${candles.length} < 100 minimum)`);
    process.exit(1);
  }
  
  // Load HTF candles if needed
  let htfCandles;
  if (htfEnabled) {
    console.log(`   Loading HTF candles (${htfTimeframe}m)...`);
    const htfCandlesNeeded = Math.ceil(candlesNeeded / htfTimeframe) + htfSmaPeriod + 10;
    htfCandles = getAggregatedCandles(symbol, htfTimeframe, htfCandlesNeeded);
    console.log(`   Loaded ${htfCandles.length} HTF candles`);
  }
  
  // Trailing stop settings
  const trailingStopActivation = parseFloat(args['trail-activation'] as string) || tradingConfig.trailingStopActivation;
  const trailingStopDistance = parseFloat(args['trail-distance'] as string) || tradingConfig.trailingStopDistance;
  // Profit protection (0 = disabled)
  const profitProtectionTrigger = parseFloat(args['profit-protection-trigger'] as string) ?? tradingConfig.profitProtectionTrigger ?? 0;
  const profitProtectionFloor = parseFloat(args['profit-protection-floor'] as string) ?? tradingConfig.profitProtectionFloor ?? 0;

  // Fee settings (defaults: 0.05% taker, 0.02% maker)
  const takerFee = args['taker-fee'] ? parseFloat(args['taker-fee'] as string) : 0.0005;
  const makerFee = args['maker-fee'] ? parseFloat(args['maker-fee'] as string) : 0.0002;
  
  // Build config
  const config: BacktestConfig = {
    symbol,
    initialCapital,
    tradeSizeUsdc,
    leverage,
    takeProfitPercent,
    stopLossPercent,
    trailingStopActivation,
    trailingStopDistance,
    profitProtectionTrigger,
    profitProtectionFloor,
    enabledStrategies: strategies,
    strategyConfig,
    timeframe,
    takerFee,
    makerFee,
  };
  
  const collateral = tradeSizeUsdc / leverage;
  const feePerTrade = tradeSizeUsdc * takerFee * 2; // entry + exit
  
  console.log('\n⚙️  Running backtest...');
  console.log(`   Strategy: ${strategies.join(', ')}`);
  console.log(`   Timeframe: ${timeframe} minutes`);
  console.log(`   Period: ${days} days (${candles.length} candles)`);
  console.log(`   Capital: $${initialCapital}`);
  console.log(`   Position: $${tradeSizeUsdc.toLocaleString()} notional @ ${leverage}x (collateral: $${collateral.toFixed(2)})`);
  if (collateral > initialCapital) {
    console.log(`   ⚠️  Collateral ($${collateral.toFixed(2)}) > capital ($${initialCapital}) - positions will be scaled down`);
  }
  console.log(`   TP/SL: +${takeProfitPercent}% / -${stopLossPercent}% (of collateral)`);
  if (trailingStopActivation && trailingStopDistance) {
    console.log(`   Trailing Stop: Activates at +${trailingStopActivation}%, trails ${trailingStopDistance}% below peak`);
  }
  if (profitProtectionTrigger > 0) {
    console.log(`   Profit Protection: Trigger +${profitProtectionTrigger}%, floor +${profitProtectionFloor}%`);
  }
  const feePercent = (takerFee * 100).toFixed(3);
  console.log(`   Est. fees: ~$${feePerTrade.toFixed(2)}/trade (${feePercent}% × 2 on notional)`);
  if (htfEnabled) {
    console.log(`   HTF Filter: ${htfTimeframe}m SMA(${htfSmaPeriod})`);
  }
  if (strategyConfig.filterATREnabled || strategyConfig.filterExtensionEnabled || strategyConfig.filterVolumeEnabled) {
    const parts: string[] = [];
    if (strategyConfig.filterATREnabled) parts.push(`ATR ${strategyConfig.filterATRMaxPercent}%${(strategyConfig.filterATRMinPercent ?? 0) > 0 ? ` (min ${strategyConfig.filterATRMinPercent}%)` : ''}`);
    if (strategyConfig.filterExtensionEnabled) parts.push(`Extension ${strategyConfig.filterExtensionMaxPercent}%`);
    if (strategyConfig.filterVolumeEnabled && (strategyConfig.filterVolumeMinAvg ?? 0) > 0) parts.push('Volume');
    console.log(`   Entry filters: ${parts.join(', ')}`);
  }

  // Run backtest with progress callback
  const engine = new BacktestEngine(config);
  const startTime = Date.now();
  const result = engine.run(candles, htfCandles, (percent, current, total, trades, netPnl, currentTimestamp) => {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const eta = percent > 0 ? ` (~${((Date.now() - startTime) / 1000 / percent * (100 - percent)).toFixed(0)}s left)` : '';
    const pnlStr = netPnl >= 0 ? `+$${netPnl.toFixed(2)}` : `-$${Math.abs(netPnl).toFixed(2)}`;
    const dateStr = new Date(currentTimestamp).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    process.stdout.write(`\r   Progress: ${percent}% (${current}/${total}) | ${dateStr} | ${trades} trades | PnL: ${pnlStr} | ${elapsed}s${eta}   `);
  });
  process.stdout.write('\r' + ' '.repeat(100) + '\r'); // Clear progress line before report
  
  // Print results
  console.log(formatBacktestReport(result));
  
  if (showTrades && result.trades.length > 0) {
    console.log(formatTradeList(result.trades, tradeLimit));
  }
  
  // Exit summary
  const emoji = result.summary.netPnl >= 0 ? '✅' : '❌';
  console.log(`\n${emoji} Backtest complete: ${result.summary.totalTrades} trades, ${result.summary.netPnl >= 0 ? '+' : ''}$${result.summary.netPnl.toFixed(2)} net PnL\n`);
}

main().catch(error => {
  console.error('Backtest failed:', error);
  process.exit(1);
});

