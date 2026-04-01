import { loadConfig } from './config/index.js';
import { TradingBot } from './core/bot.js';
import { logger } from './utils/logger.js';
import { closeDb } from './database/index.js';

async function main(): Promise<void> {
  logger.info('='.repeat(50));
  logger.info('Drift Trading Bot Starting');
  logger.info('='.repeat(50));

  const config = loadConfig();
  
  logger.info('Configuration loaded:');
  logger.info(`  Symbol: ${config.trading.symbol}`);
  logger.info(`  Timeframe: ${config.trading.timeframe} minute(s)`);
  logger.info(`  TP/SL Check: ${config.trading.tpSlTimeframe} minute(s)`);
  logger.info(`  Trade Size: $${config.trading.tradeSizeUsdc} USDC`);
  logger.info(`  Leverage: ${config.trading.leverage}x`);
  logger.info(`  Take Profit: ${config.trading.takeProfitPercent}%`);
  logger.info(`  Stop Loss: ${config.trading.stopLossPercent}%`);
  logger.info(`  Trailing Stop: ${config.trading.trailingStopActivation > 0 ? `activates at +${config.trading.trailingStopActivation}%, trails by ${config.trading.trailingStopDistance}%` : 'disabled'}`);
  logger.info(`  Profit Protection: ${config.trading.profitProtectionTrigger > 0 ? `trigger +${config.trading.profitProtectionTrigger}%, floor +${config.trading.profitProtectionFloor}%` : 'disabled'}`);
  logger.info(`  Big Move Filter: ${config.trading.maxRecentMovePercent > 0 ? `${config.trading.maxRecentMovePercent}% over ${config.trading.maxRecentMoveLookback} candles` : 'disabled'}`);
  logger.info(`  Strategies: ${config.trading.enabledStrategies.join(', ')}`);
  
  // Strategy-specific config
  const sc = config.trading.strategyConfig;
  logger.info(`  SMA Period: ${sc.smaPeriod}`);
  if (sc.htfEnabled) {
    logger.info(`  HTF Filter: ${sc.htfTimeframe}m timeframe, SMA(${sc.htfSmaPeriod})`);
  } else {
    logger.info(`  HTF Filter: disabled`);
  }
  
  logger.info(`  Network: ${config.wallet.network}`);
  logger.info(`  RPC Mode: ${config.wallet.fullNodeRpcUrl ? 'Dual (Standard + Full Node)' : 'Single'}`);
  logger.info(`  Polling Interval: ${config.wallet.pollingIntervalMs}ms`);

  const bot = new TradingBot(config);

  // Handle graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info(`\nReceived ${signal}. Shutting down gracefully...`);
    await bot.stop();
    closeDb();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await bot.initialize();
    bot.start();
  } catch (error) {
    logger.error('Failed to start trading bot:', error);
    closeDb();
    process.exit(1);
  }
}

main().catch(error => {
  logger.error('Unhandled error:', error);
  process.exit(1);
});

