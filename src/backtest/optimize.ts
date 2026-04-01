#!/usr/bin/env node
/**
 * Parameter Optimization Script
 * 
 * Runs backtests with various parameter combinations to find optimal settings.
 * 
 * Usage:
 *   npm run optimize -- --strategy wavetrend-colorflip --days 30
 * 
 * Configuration is done via a config file or command line arguments.
 */

import { config as dotenvConfig } from 'dotenv';
dotenvConfig();

import { BacktestEngine, BacktestConfig, BacktestSummary } from './engine.js';
import { getCandles, getAggregatedCandles, getCandleCount } from '../database/index.js';
import { loadTradingConfig, loadStrategyConfig } from '../config/index.js';
import { StrategyConfig, OHLCCandle } from '../types/index.js';
import { setLogLevel } from '../utils/logger.js';

// Silence logs during optimization
setLogLevel('error');

interface ParameterRange {
  name: string;
  values: (number | string | boolean)[];
}

interface OptimizationConfig {
  symbol: string;
  strategy: string;
  days: number;
  initialCapital: number;
  parameters: Record<string, ParameterRange>;
  fixedParams?: Record<string, unknown>;
  metric: 'netPnlPercent' | 'sharpeRatio' | 'profitFactor' | 'winRate' | 'totalTrades';
  sortOrder: 'asc' | 'desc';
  topN?: number; // Show top N results
}

interface OptimizationResult {
  config: BacktestConfig;
  summary: BacktestSummary;
  params: Record<string, unknown>;
}

/**
 * Generate all combinations of parameter values
 */
function generateCombinations(parameters: Record<string, ParameterRange>): Array<Record<string, unknown>> {
  const keys = Object.keys(parameters);
  const values = keys.map(key => parameters[key].values);
  
  // Generate cartesian product
  const combinations: Array<Record<string, unknown>> = [];
  
  function generate(index: number, current: Record<string, unknown>): void {
    if (index === keys.length) {
      combinations.push({ ...current });
      return;
    }
    
    const key = keys[index];
    for (const value of values[index]) {
      current[key] = value;
      generate(index + 1, current);
    }
  }
  
  generate(0, {});
  return combinations;
}

/**
 * Create parameter range from start, end, and step
 */
function createRange(start: number, end: number, step: number): number[] {
  const range: number[] = [];
  for (let i = start; i <= end; i += step) {
    range.push(i);
  }
  return range;
}

/**
 * Parse command line arguments for parameter ranges
 */
function parseParameterRanges(args: Record<string, string | boolean>): Record<string, ParameterRange> {
  const parameters: Record<string, ParameterRange> = {};
  
  // Common parameter patterns
  const paramPatterns = [
    { key: 'timeframe', arg: 'timeframe-range' },
    { key: 'sl', arg: 'sl-range' },
    { key: 'tp', arg: 'tp-range' },
    { key: 'htf-tf', arg: 'htf-tf-range' },
    { key: 'htf-period', arg: 'htf-period-range' },
    { key: 'leverage', arg: 'leverage-range' },
    { key: 'size', arg: 'size-range' },
    { key: 'trail-activation', arg: 'trail-activation-range' },
    { key: 'trail-distance', arg: 'trail-distance-range' },
    // Entry filters
    { key: 'filter-atr-max-percent', arg: 'filter-atr-max-percent-range' },
    { key: 'filter-atr-min-percent', arg: 'filter-atr-min-percent-range' },
    { key: 'filter-atr-period', arg: 'filter-atr-period-range' },
    { key: 'filter-extension-max-percent', arg: 'filter-extension-max-percent-range' },
    { key: 'filter-extension-sma-period', arg: 'filter-extension-sma-period-range' },
    { key: 'filter-volume-min-avg', arg: 'filter-volume-min-avg-range' },
    { key: 'filter-volume-lookback', arg: 'filter-volume-lookback-range' },
  ];
  
  for (const pattern of paramPatterns) {
    const rangeArg = args[pattern.arg] as string;
    if (rangeArg) {
      // Format: "start:end:step" or "value1,value2,value3"
      if (rangeArg.includes(':')) {
        const [start, end, step] = rangeArg.split(':').map(Number);
        parameters[pattern.key] = {
          name: pattern.key,
          values: createRange(start, end, step || 1),
        };
      } else if (rangeArg.includes(',')) {
        parameters[pattern.key] = {
          name: pattern.key,
          values: rangeArg.split(',').map(v => {
            const trimmed = v.trim();
            // Try to parse as number, otherwise keep as string
            const num = Number(trimmed);
            return isNaN(num) ? trimmed : num;
          }),
        };
      } else {
        // Single value
        const num = Number(rangeArg);
        parameters[pattern.key] = {
          name: pattern.key,
          values: isNaN(num) ? [rangeArg] : [num],
        };
      }
    }
  }
  
  // Boolean parameters
  if (args['htf-range']) {
    parameters['htf'] = {
      name: 'htf',
      values: [true, false],
    };
  }
  
  // htf-filter-on-close range support
  if (args['htf-filter-on-close-range']) {
    parameters['htf-filter-on-close'] = {
      name: 'htf-filter-on-close',
      values: [true, false],
    };
  }

  // Entry filter boolean ranges (true/false)
  if (args['filter-atr-enabled-range']) {
    parameters['filter-atr-enabled'] = {
      name: 'filter-atr-enabled',
      values: [true, false],
    };
  }
  if (args['filter-extension-enabled-range']) {
    parameters['filter-extension-enabled'] = {
      name: 'filter-extension-enabled',
      values: [true, false],
    };
  }
  if (args['filter-volume-enabled-range']) {
    parameters['filter-volume-enabled'] = {
      name: 'filter-volume-enabled',
      values: [true, false],
    };
  }
  
  // If htf-tf is specified but htf is not explicitly set, 
  // allow testing both enabled and disabled
  if (parameters['htf-tf'] && !parameters['htf'] && !args['htf']) {
    // Don't auto-enable - let user control via --htf flag or --htf-range
    // If neither is set, default to false (HTF disabled) to match manual backtest behavior
  }
  
  return parameters;
}

/**
 * Build backtest config from parameters
 */
function buildBacktestConfig(
  baseConfig: Partial<BacktestConfig>,
  params: Record<string, unknown>,
  fixedParams?: Record<string, unknown>
): BacktestConfig {
  const config = {
    ...baseConfig,
    ...fixedParams,
  } as unknown as BacktestConfig;
  // Merge strategy config so baseConfig.strategyConfig (env) is not lost when fixedParams has strategyConfig
  const fixedSc = (fixedParams as Record<string, unknown>)?.strategyConfig as Record<string, unknown> | undefined;
  if (baseConfig.strategyConfig || fixedSc) {
    config.strategyConfig = {
      ...(baseConfig.strategyConfig || {}),
      ...(fixedSc || {}),
    } as StrategyConfig;
  }

  // Map parameter names to config properties
  const paramMap: Record<string, keyof BacktestConfig> = {
    'timeframe': 'timeframe',
    'sl': 'stopLossPercent',
    'tp': 'takeProfitPercent',
    'leverage': 'leverage',
    'size': 'tradeSizeUsdc',
    'trail-activation': 'trailingStopActivation',
    'trail-distance': 'trailingStopDistance',
  };
  
  // Strategy config mapping
  const strategyParamMap: Record<string, string> = {
    'htf-tf': 'htfTimeframe',
    'htf-period': 'htfSmaPeriod',
    'htf': 'htfEnabled',
    'htf-filter-on-close': 'htfFilterOnClose',
    // Entry filters
    'filter-atr-enabled': 'filterATREnabled',
    'filter-atr-period': 'filterATRPeriod',
    'filter-atr-max-percent': 'filterATRMaxPercent',
    'filter-atr-min-percent': 'filterATRMinPercent',
    'filter-extension-enabled': 'filterExtensionEnabled',
    'filter-extension-sma-period': 'filterExtensionSmaPeriod',
    'filter-extension-max-percent': 'filterExtensionMaxPercent',
    'filter-volume-enabled': 'filterVolumeEnabled',
    'filter-volume-min-avg': 'filterVolumeMinAvg',
    'filter-volume-lookback': 'filterVolumeLookback',
  };

  const booleanStrategyParams = new Set([
    'htf', 'htf-filter-on-close',
    'filter-atr-enabled', 'filter-extension-enabled', 'filter-volume-enabled',
  ]);

  for (const [paramKey, paramValue] of Object.entries(params)) {
    if (paramMap[paramKey]) {
      (config as unknown as Record<string, unknown>)[paramMap[paramKey]] = paramValue;
    } else if (strategyParamMap[paramKey]) {
      if (!config.strategyConfig) {
        config.strategyConfig = {};
      }
      let mappedValue = paramValue;
      if (booleanStrategyParams.has(paramKey)) {
        if (typeof paramValue === 'string') {
          mappedValue = paramValue === 'true';
        } else {
          mappedValue = Boolean(paramValue);
        }
      }
      config.strategyConfig[strategyParamMap[paramKey] as keyof StrategyConfig] = mappedValue as never;
    }
  }
  
  // If htf-tf or htf-period is set but htf is NOT in params, explicitly disable HTF
  // (Setting htf-tf doesn't mean we want HTF enabled - user must use --htf or --htf-range)
  if (!config.strategyConfig) {
    config.strategyConfig = {};
  }
  if ((params['htf-tf'] || params['htf-period']) && !params['htf']) {
    // HTF timeframe/period specified but htf enabled not in params - disable HTF
    config.strategyConfig.htfEnabled = false;
  } else if (!params['htf'] && config.strategyConfig.htfEnabled === undefined) {
    // No HTF params at all - ensure it's disabled
    config.strategyConfig.htfEnabled = false;
  }
  
  return config;
}

/**
 * Format optimization result for display
 */
function formatResult(result: OptimizationResult, index: number): string {
  const { summary, params } = result;
  const paramsStr = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  
  // Handle NaN and invalid values
  const formatNumber = (val: number, decimals: number = 2): string => {
    if (isNaN(val) || !isFinite(val)) return 'N/A'.padStart(decimals === 2 ? 8 : decimals === 1 ? 5 : 6);
    return val.toFixed(decimals);
  };
  
  const netPnl = formatNumber(summary.netPnlPercent, 2);
  const sharpe = formatNumber(summary.sharpeRatio, 2);
  const pf = formatNumber(summary.profitFactor, 2);
  const winRate = formatNumber(summary.winRate, 1);
  const trades = summary.totalTrades.toString();
  
  return `${String(index + 1).padStart(4)} │ ${netPnl.padStart(8)}% │ ${sharpe.padStart(6)} │ ${pf.padStart(6)} │ ${winRate.padStart(5)}% │ ${trades.padStart(5)} │ ${paramsStr}`;
}

async function main() {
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
  
  const tradingConfig = loadTradingConfig();
  const envStrategyConfig = loadStrategyConfig();
  
  // Parse arguments
  const symbol = (args.symbol as string) || tradingConfig.symbol;
  const strategy = (args.strategy as string) || tradingConfig.enabledStrategies[0];
  const days = parseInt(args.days as string) || 30;
  const initialCapital = parseFloat(args.capital as string) || 1000;
  const metric = (args.metric as OptimizationConfig['metric']) || 'netPnlPercent';
  const sortOrder = (args.sort as 'asc' | 'desc') || 'desc';
  const topN = args.top ? parseInt(args.top as string) : 20;
  
  // Parse HTF enabled flag (if explicitly set)
  const htfEnabled = args.htf !== undefined 
    ? (args.htf === true || args.htf === 'true')
    : undefined;
  
  // Parse parameter ranges
  const parameters = parseParameterRanges(args);
  
  if (Object.keys(parameters).length === 0) {
    console.error('❌ No parameters to optimize!');
    console.log('\nUsage:');
    console.log('  npm run optimize -- --strategy wavetrend-colorflip \\');
    console.log('    --timeframe-range "1:60:1" \\');
    console.log('    --sl-range "1:25:1" \\');
    console.log('    --htf-tf-range "60:480:60"');
    console.log('\nEntry filter ranges:');
    console.log('    --filter-atr-enabled-range          (true/false)');
    console.log('    --filter-atr-max-percent-range "1:5:0.5"');
    console.log('    --filter-extension-enabled-range    (true/false)');
    console.log('    --filter-extension-max-percent-range "0.5:3:0.5"');
    console.log('\nParameter format: "start:end:step" or "val1,val2,val3"');
    process.exit(1);
  }
  
  // Fixed parameters (single-value args apply when not using a range)
  const fixedParams: Record<string, unknown> = {
    symbol,
    initialCapital,
    enabledStrategies: [strategy],
    takerFee: 0.00033,
    ...(args.size ? { tradeSizeUsdc: parseFloat(args.size as string) } : {}),
    ...(args.timeframe !== undefined && !parameters['timeframe'] ? { timeframe: parseInt(args.timeframe as string, 10) } : {}),
    ...(args.sl !== undefined && !parameters['sl'] ? { stopLossPercent: parseFloat(args.sl as string) } : {}),
    ...(args.tp !== undefined && !parameters['tp'] ? { takeProfitPercent: parseFloat(args.tp as string) } : {}),
    ...(args.leverage !== undefined && !parameters['leverage'] ? { leverage: parseFloat(args.leverage as string) } : {}),
    ...(args['profit-protection-trigger'] !== undefined ? { profitProtectionTrigger: parseFloat(args['profit-protection-trigger'] as string) } : {}),
    ...(args['profit-protection-floor'] !== undefined ? { profitProtectionFloor: parseFloat(args['profit-protection-floor'] as string) } : {}),
    strategyConfig: {},
  };
  if (args['htf-tf'] !== undefined && !parameters['htf-tf']) {
    (fixedParams.strategyConfig as Record<string, unknown>).htfTimeframe = parseInt(args['htf-tf'] as string, 10);
  }
  if (args['htf-period'] !== undefined && !parameters['htf-period']) {
    (fixedParams.strategyConfig as Record<string, unknown>).htfSmaPeriod = parseInt(args['htf-period'] as string, 10);
  }
  if (htfEnabled !== undefined) {
    (fixedParams.strategyConfig as Record<string, unknown>).htfEnabled = htfEnabled;
  }
  // Handle htf-filter-on-close as fixed param if provided (not as range)
  if (args['htf-filter-on-close'] && !args['htf-filter-on-close-range']) {
    const htfFilterOnClose = args['htf-filter-on-close'] === true || args['htf-filter-on-close'] === 'true';
    (fixedParams.strategyConfig as Record<string, unknown>).htfFilterOnClose = htfFilterOnClose;
  }
  const toBool = (v: string | boolean) => v === true || v === 'true';
  // Entry filters as fixed params when not in a range
  if (args['filter-atr-enabled'] !== undefined && !args['filter-atr-enabled-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterATREnabled = toBool(args['filter-atr-enabled']);
  }
  if (args['filter-atr-max-percent'] !== undefined && !args['filter-atr-max-percent-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterATRMaxPercent = parseFloat(args['filter-atr-max-percent'] as string);
  }
  if (args['filter-atr-min-percent'] !== undefined && !args['filter-atr-min-percent-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterATRMinPercent = parseFloat(args['filter-atr-min-percent'] as string);
  }
  if (args['filter-atr-period'] !== undefined && !args['filter-atr-period-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterATRPeriod = parseInt(args['filter-atr-period'] as string, 10);
  }
  if (args['filter-extension-enabled'] !== undefined && !args['filter-extension-enabled-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterExtensionEnabled = toBool(args['filter-extension-enabled']);
  }
  if (args['filter-extension-max-percent'] !== undefined && !args['filter-extension-max-percent-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterExtensionMaxPercent = parseFloat(args['filter-extension-max-percent'] as string);
  }
  if (args['filter-extension-sma-period'] !== undefined && !args['filter-extension-sma-period-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterExtensionSmaPeriod = parseInt(args['filter-extension-sma-period'] as string, 10);
  }
  if (args['filter-volume-enabled'] !== undefined && !args['filter-volume-enabled-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterVolumeEnabled = toBool(args['filter-volume-enabled']);
  }
  if (args['filter-volume-min-avg'] !== undefined && !args['filter-volume-min-avg-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterVolumeMinAvg = parseFloat(args['filter-volume-min-avg'] as string);
  }
  if (args['filter-volume-lookback'] !== undefined && !args['filter-volume-lookback-range']) {
    (fixedParams.strategyConfig as Record<string, unknown>).filterVolumeLookback = parseInt(args['filter-volume-lookback'] as string, 10);
  }

  // Load candle data
  console.log('\n🔍 Loading candle data...');
  const candleCount = getCandleCount(symbol);
  if (candleCount === 0) {
    console.error(`\n❌ No candle data found for ${symbol}`);
    process.exit(1);
  }
  
  // Use the minimum timeframe for loading: fixed --timeframe, or range min, or env default
  const minTimeframe = parameters['timeframe']
    ? Math.min(...(parameters['timeframe'].values as number[]))
    : (args.timeframe !== undefined ? parseInt(args.timeframe as string, 10) : (tradingConfig.timeframe || 1));
  const candlesNeeded = Math.ceil((days * 24 * 60) / minTimeframe);
  
  // Load enough candles for the smallest timeframe being tested
  // Add buffer for strategy calculations
  const candlesToLoad = Math.min(candlesNeeded + 200, candleCount);
  const candles = getCandles(symbol, candlesToLoad);
  
  console.log(`   Loaded ${candles.length} candles (needed: ${candlesNeeded} for ${minTimeframe}m timeframe)`);
  
  if (candles.length < 100) {
    console.error(`\n❌ Not enough candle data (${candles.length} < 100 minimum)`);
    process.exit(1);
  }
  
  // Load HTF candles if needed
  let htfCandles: OHLCCandle[] | undefined;
  const needsHtf = parameters['htf-tf'] || parameters['htf-period'] || parameters['htf'];
  if (needsHtf) {
    const maxHtfTf = parameters['htf-tf'] 
      ? Math.max(...(parameters['htf-tf'].values as number[]))
      : 480;
    console.log(`   Loading HTF candles (up to ${maxHtfTf}m)...`);
    htfCandles = getAggregatedCandles(symbol, maxHtfTf, 100);
    console.log(`   Loaded ${htfCandles.length} HTF candles`);
  }
  
  console.log(`   Loaded ${candles.length} candles`);
  
  // Generate all parameter combinations
  const combinations = generateCombinations(parameters);
  const totalCombinations = combinations.length;
  
  console.log(`\n⚙️  Running ${totalCombinations} backtest combinations...`);
  console.log(`   Parameters: ${Object.keys(parameters).join(', ')}`);
  console.log(`   Metric: ${metric} (${sortOrder === 'desc' ? 'maximize' : 'minimize'})\n`);
  
  const results: OptimizationResult[] = [];
  let completed = 0;
  
  // Base config - default HTF to false unless explicitly enabled
  // Override env config to ensure HTF is disabled by default
  const baseConfig: Partial<BacktestConfig> = {
    symbol,
    initialCapital,
    enabledStrategies: [strategy],
    tradeSizeUsdc: tradingConfig.tradeSizeUsdc || 1000,
    strategyConfig: {
      ...envStrategyConfig,
      htfEnabled: htfEnabled !== undefined ? htfEnabled : false,
    },
    timeframe: tradingConfig.timeframe || 1,
    takerFee: 0.00033,
    leverage: tradingConfig.leverage || 20,
    takeProfitPercent: tradingConfig.takeProfitPercent || 25,
    stopLossPercent: tradingConfig.stopLossPercent || 5,
    profitProtectionTrigger: tradingConfig.profitProtectionTrigger ?? 0,
    profitProtectionFloor: tradingConfig.profitProtectionFloor ?? 0,
  };
  
  
  // Run backtests
  let errorCount = 0;
  let noTradeCount = 0;
  let invalidMetricCount = 0;
  let sampleConfig: BacktestConfig | null = null;
  let sampleResult: BacktestSummary | null = null;
  
  for (const params of combinations) {
    try {
      const config = buildBacktestConfig(baseConfig, params, fixedParams);
      
      // Ensure HTF is disabled if not explicitly enabled via params
      if (config.strategyConfig && !params['htf'] && config.strategyConfig.htfEnabled === undefined) {
        config.strategyConfig.htfEnabled = false;
      }
      
      // Save first config for debugging
      if (!sampleConfig) {
        sampleConfig = config;
      }
      
      const engine = new BacktestEngine(config);
      const result = engine.run(candles, htfCandles);
      
      // Save first result for debugging
      if (!sampleResult && result.summary.totalTrades === 0) {
        sampleResult = result.summary;
      }
      
      // Only include results with valid trades and valid metric value
      if (result.summary.totalTrades === 0) {
        noTradeCount++;
      } else {
        const metricValue = result.summary[metric];
        // Check if the metric we're sorting by is valid
        if (!isFinite(metricValue)) {
          invalidMetricCount++;
          // Debug: log first few invalid results to understand the issue
          if (invalidMetricCount <= 3) {
            console.log(`\n   ⚠️  Invalid ${metric} for params: ${JSON.stringify(params)}`);
            console.log(`      Trades: ${result.summary.totalTrades}, ${metric}: ${metricValue}, Net PnL%: ${result.summary.netPnlPercent}`);
            console.log(`      Winning: ${result.summary.winningTrades}, Losing: ${result.summary.losingTrades}`);
            console.log(`      Gross PnL: ${result.summary.totalPnlPercent}, Fees: ${result.summary.totalFees}`);
          }
        } else {
          // Valid result - include it
          results.push({
            config,
            summary: result.summary,
            params,
          });
        }
      }
      
      completed++;
      if (completed % 100 === 0 || completed === totalCombinations) {
        process.stdout.write(`\r   Progress: ${completed}/${totalCombinations} (${((completed / totalCombinations) * 100).toFixed(1)}%) | Valid: ${results.length} | Errors: ${errorCount}`);
      }
    } catch (error) {
      errorCount++;
      if (errorCount <= 3) {
        console.log(`\n   ❌ Error for params: ${JSON.stringify(params)}`);
        console.log(`      ${error instanceof Error ? error.message : String(error)}`);
      }
      completed++;
      if (completed % 100 === 0 || completed === totalCombinations) {
        process.stdout.write(`\r   Progress: ${completed}/${totalCombinations} (${((completed / totalCombinations) * 100).toFixed(1)}%) | Valid: ${results.length} | Errors: ${errorCount}`);
      }
    }
  }
  
  console.log('\n');
  if (noTradeCount > 0 || invalidMetricCount > 0 || errorCount > 0) {
    console.log(`📊 Backtest Statistics:`);
    console.log(`   Valid results: ${results.length}`);
    console.log(`   No trades: ${noTradeCount}`);
    console.log(`   Invalid metrics: ${invalidMetricCount}`);
    console.log(`   Errors: ${errorCount}`);
    console.log('');
  }
  
  console.log('\n');
  
  if (results.length === 0) {
    console.error('❌ No valid results found!');
    console.log('   Possible issues:');
    console.log('   - Not enough trades generated');
    console.log('   - Invalid parameter combinations');
    console.log('   - Insufficient historical data');
    console.log('   - HTF filter blocking all trades');
    console.log('');
    
    // Debug: Show sample config and result
    if (sampleConfig) {
      console.log('🔍 Sample Configuration (first combination):');
      console.log(`   Strategy: ${sampleConfig.enabledStrategies.join(', ')}`);
      console.log(`   Timeframe: ${sampleConfig.timeframe}`);
      console.log(`   TP/SL: +${sampleConfig.takeProfitPercent}% / -${sampleConfig.stopLossPercent}%`);
      console.log(`   HTF Enabled: ${sampleConfig.strategyConfig?.htfEnabled}`);
      console.log(`   HTF Timeframe: ${sampleConfig.strategyConfig?.htfTimeframe}`);
      console.log(`   HTF Period: ${sampleConfig.strategyConfig?.htfSmaPeriod}`);
      console.log(`   Candles: ${candles.length}`);
      console.log(`   HTF Candles: ${htfCandles?.length || 0}`);
    }
    
    if (sampleResult) {
      console.log('\n📊 Sample Result (first 0-trade combination):');
      console.log(`   Total Trades: ${sampleResult.totalTrades}`);
      console.log(`   Start Time: ${new Date(sampleResult.startTime).toLocaleString()}`);
      console.log(`   End Time: ${new Date(sampleResult.endTime).toLocaleString()}`);
      console.log(`   Duration: ${sampleResult.durationDays.toFixed(1)} days`);
    }
    
    console.log('\n💡 Try:');
    console.log('   - Disable HTF filter: add --htf-range to test with HTF disabled');
    console.log('   - Increase days: --days 30 or more');
    console.log('   - Check if strategy generates signals with: npm run backtest -- --strategy wavetrend-colorflip --days 7');
    process.exit(1);
  }
  
  // Sort results by metric (filter out NaN/Infinity)
  results.sort((a, b) => {
    const aVal = a.summary[metric];
    const bVal = b.summary[metric];
    
    // Handle NaN and Infinity
    if (!isFinite(aVal) && !isFinite(bVal)) return 0;
    if (!isFinite(aVal)) return 1; // a goes to end
    if (!isFinite(bVal)) return -1; // b goes to end
    
    return sortOrder === 'desc' ? bVal - aVal : aVal - bVal;
  });
  
  // Filter out invalid results
  const validResults = results.filter(r => 
    isFinite(r.summary[metric]) && 
    r.summary.totalTrades > 0
  );
  
  if (validResults.length === 0) {
    console.error('❌ No valid results after filtering!');
    console.log(`   Total results: ${results.length}`);
    console.log('   All results had invalid metrics or no trades.');
    process.exit(1);
  }
  
  // Display top results
  const topResults = validResults.slice(0, topN);
  
  console.log('═══════════════════════════════════════════════════════════════════════════════════════════════════════════');
  console.log(`                      TOP ${topResults.length} RESULTS (sorted by ${metric})`);
  console.log('═══════════════════════════════════════════════════════════════════════════════════════════════════════════');
  console.log('  #  │ Net PnL% │ Sharpe │ PF     │ Win%  │ Trades │ Parameters');
  console.log('───────────────────────────────────────────────────────────────────────────────────────────────────────────');
  
  for (let i = 0; i < topResults.length; i++) {
    console.log(formatResult(topResults[i], i));
  }
  
  console.log('═══════════════════════════════════════════════════════════════════════════════════════════════════════════');
  
  // Best result details
  if (topResults.length > 0) {
    const best = topResults[0];
    console.log('\n🏆 BEST CONFIGURATION:');
    
    const formatMetric = (val: number, suffix: string = '') => {
      if (isNaN(val) || !isFinite(val)) return 'N/A';
      const sign = val >= 0 && suffix === '%' ? '+' : '';
      return `${sign}${val.toFixed(2)}${suffix}`;
    };
    
    console.log(`   Net PnL: ${formatMetric(best.summary.netPnlPercent, '%')}`);
    console.log(`   Gross PnL: ${formatMetric(best.summary.totalPnlPercent, '%')}`);
    console.log(`   Total Fees: $${best.summary.totalFees.toFixed(2)}`);
    console.log(`   Sharpe Ratio: ${formatMetric(best.summary.sharpeRatio)}`);
    console.log(`   Profit Factor: ${formatMetric(best.summary.profitFactor)}`);
    console.log(`   Win Rate: ${formatMetric(best.summary.winRate, '%')}`);
    console.log(`   Total Trades: ${best.summary.totalTrades}`);
    console.log(`   Winning Trades: ${best.summary.winningTrades}`);
    console.log(`   Losing Trades: ${best.summary.losingTrades}`);
    console.log(`   Max Drawdown: ${formatMetric(best.summary.maxDrawdownPercent, '%')}`);
    console.log(`   Final Equity: $${best.summary.finalEquity.toFixed(2)}`);
    console.log(`   Parameters:`);
    for (const [key, value] of Object.entries(best.params)) {
      console.log(`     ${key}: ${value}`);
    }
  }
  
  console.log(`\n📊 Summary: ${validResults.length} valid results out of ${results.length} total`);
  console.log('');
}

main().catch(error => {
  console.error('Optimization failed:', error);
  process.exit(1);
});

