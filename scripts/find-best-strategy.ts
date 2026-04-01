#!/usr/bin/env node
/**
 * Multi-stage strategy discovery: quickly find the best strategy + settings combination.
 *
 * Stage 1: Quick screen - all strategies, short period (7 days), 1m TF, default settings
 * Stage 2: Expand timeframes - top strategies × timeframes (1, 5, 15m)
 * Stage 3: Longer period - top combos on 30 days
 * Stage 4: Refine filters - HTF, ATR, extension, TP/SL on best combos
 * Stage 5: Final validation - best config on longest period (90 days)
 *
 * Usage:
 *   npm run find-best -- --symbol BTC-PERP
 *   npm run find-best -- --symbol BTC-PERP --days 14,30,90 --top-each 3
 *   npm run find-best -- --skip-stage 4  # Skip filter refinement
 */

import { config as dotenvConfig } from 'dotenv';
dotenvConfig();

import { BacktestEngine, BacktestConfig, BacktestSummary } from '../src/backtest/engine.js';
import { getCandles, getAggregatedCandles, getCandleCount } from '../src/database/index.js';
import { loadTradingConfig, loadStrategyConfig } from '../src/config/index.js';
import { getAvailableStrategies } from '../src/strategies/index.js';
import { StrategyConfig, OHLCCandle } from '../src/types/index.js';
import { setLogLevel } from '../src/utils/logger.js';

setLogLevel('error');

interface RunResult {
  strategy: string;
  timeframe: number;
  days: number;
  params: Record<string, unknown>;
  summary: BacktestSummary;
}

interface StageConfig {
  strategies: string[];
  timeframes: number[];
  days: number;
  paramVariants?: Array<Record<string, unknown>>;
}

function parseArgs(): Record<string, string | string[] | boolean> {
  const args: Record<string, string | string[] | boolean> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = key === 'skip-stage' || key === 'days' ? next.split(',').map(s => s.trim()) : next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function loadCandles(symbol: string, timeframe: number, days: number): OHLCCandle[] {
  const candlesNeeded = Math.ceil((days * 24 * 60) / timeframe) + 200;
  if (timeframe === 1) {
    return getCandles(symbol, Math.min(candlesNeeded, getCandleCount(symbol)));
  }
  return getAggregatedCandles(symbol, timeframe, candlesNeeded);
}

function runBacktest(
  candles: OHLCCandle[],
  config: BacktestConfig,
  htfCandles?: OHLCCandle[]
): BacktestSummary {
  const engine = new BacktestEngine(config);
  const result = engine.run(candles, htfCandles);
  return result.summary;
}

function runStage(
  stageName: string,
  symbol: string,
  baseConfig: Partial<BacktestConfig>,
  stage: StageConfig,
  topN: number
): RunResult[] {
  const results: RunResult[] = [];
  const tradingConfig = loadTradingConfig();
  const strategyConfig = loadStrategyConfig();

  const paramVariants = stage.paramVariants ?? [{}];
  const total = stage.strategies.length * stage.timeframes.length * paramVariants.length;

  let done = 0;
  const start = Date.now();

  for (const strategy of stage.strategies) {
    for (const tf of stage.timeframes) {
      const candles = loadCandles(symbol, tf, stage.days);
      if (candles.length < 100) continue;

      let htfCandles: OHLCCandle[] | undefined;
      const anyHtf = paramVariants.some(p => p.htfEnabled === true) || strategyConfig.htfEnabled;
      if (anyHtf) {
        const htfTf = (strategyConfig.htfTimeframe ?? 60);
        const htfPeriod = (strategyConfig.htfSmaPeriod ?? 20);
        const htfNeeded = Math.ceil(candles.length / htfTf) + htfPeriod + 10;
        htfCandles = getAggregatedCandles(symbol, htfTf, htfNeeded);
      }

      for (const params of paramVariants) {
        const { tp, sl, trailActivation, trailDistance, ...strategyParams } = params;
        const sc: StrategyConfig = { ...strategyConfig, ...strategyParams };
        const config: BacktestConfig = {
          ...baseConfig,
          symbol,
          enabledStrategies: [strategy],
          strategyConfig: sc,
          timeframe: tf,
          takeProfitPercent: (tp as number) ?? tradingConfig.takeProfitPercent ?? 25,
          stopLossPercent: (sl as number) ?? tradingConfig.stopLossPercent ?? 5,
          trailingStopActivation: (trailActivation as number) ?? tradingConfig.trailingStopActivation ?? 3,
          trailingStopDistance: (trailDistance as number) ?? tradingConfig.trailingStopDistance ?? 1,
        } as BacktestConfig;

        try {
          const summary = runBacktest(candles, config, htfCandles);
          if (summary.totalTrades > 0 && isFinite(summary.netPnlPercent)) {
            results.push({
              strategy,
              timeframe: tf,
              days: stage.days,
              params: { ...params, tp: config.takeProfitPercent, sl: config.stopLossPercent },
              summary,
            });
          }
        } catch {
          /* skip failed runs */
        }
        done++;
        if (done % 20 === 0 || done === total) {
          process.stdout.write(`\r   ${stageName}: ${done}/${total} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
        }
      }
    }
  }
  process.stdout.write('\r' + ' '.repeat(60) + '\r');

  results.sort((a, b) => b.summary.netPnlPercent - a.summary.netPnlPercent);
  return results.slice(0, topN);
}

function printTop(label: string, results: RunResult[], metric: keyof BacktestSummary = 'netPnlPercent') {
  console.log(`\n${label}`);
  console.log('─'.repeat(90));
  results.forEach((r, i) => {
    const val = r.summary[metric] as number;
    const valStr = typeof val === 'number' && isFinite(val) ? val.toFixed(2) : 'N/A';
    const extras = Object.entries(r.params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
    console.log(
      `  ${(i + 1).toString().padStart(2)} │ ${r.strategy.padEnd(22)} │ ${r.timeframe}m │ ${r.days}d │ ` +
        `${valStr.padStart(8)}% │ ${r.summary.totalTrades} trades │ ${extras || '-'}`
    );
  });
}

async function main() {
  const args = parseArgs();
  const symbol = (args.symbol as string) || process.env.SYMBOL || 'BTC-PERP';
  const daysArg = args.days as string[] | undefined;
  const days = daysArg?.map(d => parseInt(d, 10)).filter(d => !isNaN(d)) ?? [7, 30, 90];
  const [days1, days2, days3] = [days[0] ?? 7, days[1] ?? 30, days[2] ?? 90];
  const topEach = parseInt((args['top-each'] as string) || '3', 10) || 3;
  const skipStages = new Set((args['skip-stage'] as string[] ?? []).map(s => parseInt(s, 10)).filter(n => !isNaN(n)));

  const tradingConfig = loadTradingConfig();
  const strategyConfig = loadStrategyConfig();

  const candleCount = getCandleCount(symbol);
  if (candleCount < 1000) {
    console.error(`\n❌ Need more candle data for ${symbol} (have ${candleCount}). Run: npm run sync -- --symbol ${symbol} --days 90\n`);
    process.exit(1);
  }

  const baseConfig: Partial<BacktestConfig> = {
    symbol,
    initialCapital: 1000,
    tradeSizeUsdc: tradingConfig.tradeSizeUsdc ?? 100,
    leverage: tradingConfig.leverage ?? 20,
    takerFee: 0.00033,
    strategyConfig: strategyConfig,
  };

  console.log('\n🔬 Strategy Discovery Funnel');
  console.log(`   Symbol: ${symbol} | Data: ${candleCount} candles`);
  console.log(`   Stages: 1→2→3→4→5 | Top ${topEach} per stage | Periods: ${days1}/${days2}/${days3} days\n`);

  const allStrategies = getAvailableStrategies();
  let currentStrategies = allStrategies;
  let currentTimeframes = [1];
  let currentParams: Array<Record<string, unknown>> = [{}];
  const bestOverall: RunResult[] = [];

  // Stage 1: Quick screen
  if (!skipStages.has(1)) {
    console.log('📋 Stage 1: Quick screen (all strategies, short period, 1m)');
    const r1 = runStage('Stage 1', symbol, baseConfig, {
      strategies: allStrategies,
      timeframes: [1],
      days: days1,
    }, topEach);
    if (r1.length === 0) {
      console.error('\n❌ No valid results in Stage 1. Check data and strategies.\n');
      process.exit(1);
    }
    printTop(`   Top ${topEach} after Stage 1:`, r1);
    currentStrategies = [...new Set(r1.map(r => r.strategy))];
  }

  // Stage 2: Expand timeframes
  if (!skipStages.has(2)) {
    console.log('\n📋 Stage 2: Expand timeframes (top strategies × 1m, 5m, 15m)');
    const r2 = runStage('Stage 2', symbol, baseConfig, {
      strategies: currentStrategies,
      timeframes: [1, 5, 15],
      days: days1,
    }, topEach);
    if (r2.length > 0) {
      printTop(`   Top ${topEach} after Stage 2:`, r2);
      currentStrategies = [...new Set(r2.map(r => r.strategy))];
      currentTimeframes = [...new Set(r2.map(r => r.timeframe))];
    }
  }

  // Stage 3: Longer period
  if (!skipStages.has(3)) {
    console.log('\n📋 Stage 3: Longer period (top combos on ' + days2 + ' days)');
    const r3 = runStage('Stage 3', symbol, baseConfig, {
      strategies: currentStrategies,
      timeframes: currentTimeframes,
      days: days2,
    }, topEach);
    if (r3.length > 0) {
      printTop(`   Top ${topEach} after Stage 3:`, r3);
      bestOverall.push(...r3);
    }
  }

  // Stage 4: Refine filters (HTF, ATR, extension, TP/SL)
  if (!skipStages.has(4)) {
    console.log('\n📋 Stage 4: Refine filters (HTF, entry filters, TP/SL)');
    const filterVariants: Array<Record<string, unknown>> = [
      {},
      { htfEnabled: true },
      { filterATREnabled: true },
      { filterExtensionEnabled: true },
      { htfEnabled: true, filterATREnabled: true },
      { htfEnabled: true, filterExtensionEnabled: true },
      { tp: 15, sl: 5 },
      { tp: 25, sl: 5 },
      { tp: 25, sl: 10 },
      { htfEnabled: true, tp: 25, sl: 5 },
    ];

    const r4 = runStage('Stage 4', symbol, baseConfig, {
      strategies: currentStrategies,
      timeframes: currentTimeframes,
      days: days2,
      paramVariants: filterVariants,
    }, topEach);

    if (r4.length > 0) {
      printTop(`   Top ${topEach} after Stage 4:`, r4);
      bestOverall.length = 0;
      bestOverall.push(...r4);
    }
  }

  // Stage 5: Final validation
  if (!skipStages.has(5) && bestOverall.length > 0) {
    console.log('\n📋 Stage 5: Final validation (' + days3 + ' days)');
    const topForFinal = bestOverall.slice(0, Math.min(5, bestOverall.length));
    const r5: RunResult[] = [];

    for (const r of topForFinal) {
      const candles = loadCandles(symbol, r.timeframe, days3);
      if (candles.length < 100) continue;

      const sc: StrategyConfig = { ...strategyConfig, ...r.params };
      const config: BacktestConfig = {
        ...baseConfig,
        symbol,
        enabledStrategies: [r.strategy],
        strategyConfig: sc,
        timeframe: r.timeframe,
        takeProfitPercent: (r.params.tp as number) ?? 25,
        stopLossPercent: (r.params.sl as number) ?? 5,
      } as BacktestConfig;

      try {
        const summary = runBacktest(candles, config);
        if (summary.totalTrades > 0) {
          r5.push({ strategy: r.strategy, timeframe: r.timeframe, days: days3, params: r.params, summary });
        }
      } catch {
        /* skip */
      }
    }
    r5.sort((a, b) => b.summary.netPnlPercent - a.summary.netPnlPercent);
    if (r5.length > 0) {
      printTop(`   Final top (${days3} days):`, r5);
      bestOverall.length = 0;
      bestOverall.push(...r5);
    }
  }

  // Summary and recommended command
  const best = bestOverall[0];
  if (!best) {
    console.log('\n⚠️  No final results. Run more stages (avoid --skip-stage 3,4,5) or ensure sufficient data.\n');
  } else {
    console.log('\n' + '═'.repeat(90));
    console.log('🏆 RECOMMENDED CONFIG');
    console.log('═'.repeat(90));
    console.log(`   Strategy: ${best.strategy}`);
    console.log(`   Timeframe: ${best.timeframe}m`);
    console.log(`   TP/SL: ${(best.params.tp as number) ?? 25}% / ${(best.params.sl as number) ?? 5}%`);
    if (best.params.htfEnabled) console.log('   HTF: enabled');
    if (best.params.filterATREnabled) console.log('   ATR filter: enabled');
    if (best.params.filterExtensionEnabled) console.log('   Extension filter: enabled');
    console.log('\n   Run backtest:');
    const parts = [`--strategy ${best.strategy}`, `--timeframe ${best.timeframe}`, `--days ${best.days}`];
    if (best.params.htfEnabled) parts.push('--htf true');
    if (best.params.tp) parts.push(`--tp ${best.params.tp}`);
    if (best.params.sl) parts.push(`--sl ${best.params.sl}`);
    console.log(`   npm run backtest -- ${parts.join(' ')}\n`);
  }
}

main().catch(err => {
  console.error('Error:', err);
  process.exit(1);
});
