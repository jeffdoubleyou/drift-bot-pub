/**
 * Trading Integration Tests
 * 
 * These tests execute REAL trades on the Drift Protocol.
 * Configure your network (mainnet/devnet) in .env file.
 * Make sure your wallet is funded with SOL and USDC.
 * 
 * Run with: npm run test:trade
 */

import { loadConfig } from '../src/config/index.js';
import { DriftTradingClient } from '../src/trading/driftClient.js';
import { logger } from '../src/utils/logger.js';

// Load .env configuration (no overrides - uses your .env settings)

async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runTradingTests(): Promise<void> {
  const config = loadConfig();
  
  logger.info('='.repeat(60));
  logger.info('DRIFT TRADING INTEGRATION TESTS');
  logger.info('='.repeat(60));
  logger.info('');
  logger.info(`⚠️  WARNING: These tests execute REAL trades on ${config.wallet.network.toUpperCase()}!`);
  logger.info('⚠️  Make sure your wallet has SOL and USDC.');
  logger.info(`⚠️  RPC: ${config.wallet.rpcUrl}`);
  logger.info('');

  const client = new DriftTradingClient(config.wallet, config.trading);

  try {
    // Test 1: Initialize client
    logger.info('Test 1: Initialize Drift Client');
    logger.info('-'.repeat(40));
    await client.initialize();
    logger.info('✅ Client initialized successfully');
    logger.info(`   Wallet: ${client.getWalletPublicKey()}`);
    logger.info('');

    // Test 2: Get account info
    logger.info('Test 2: Get Account Info');
    logger.info('-'.repeat(40));
    const accountInfo = await client.getAccountInfo();
    logger.info('✅ Account info retrieved');
    logger.info(`   Authority: ${accountInfo.authority}`);
    logger.info(`   Equity: $${accountInfo.equity.toFixed(2)}`);
    logger.info(`   Free Collateral: $${accountInfo.freeCollateral.toFixed(2)}`);
    logger.info(`   Margin Ratio: ${(accountInfo.marginRatio * 100).toFixed(2)}%`);
    logger.info('');

    // Estimate margin required (notional / leverage)
    // Note: Actual margin depends on Drift account settings, this is approximate
    const estimatedMargin = config.trading.tradeSizeUsdc / config.trading.leverage;
    
    if (accountInfo.freeCollateral < estimatedMargin) {
      logger.warn(`⚠️  Insufficient collateral for test trades.`);
      logger.warn(`   Notional: $${config.trading.tradeSizeUsdc}, Est. Margin: $${estimatedMargin.toFixed(2)}, Available: $${accountInfo.freeCollateral.toFixed(2)}`);
      logger.warn('   Skipping trade execution tests.');
      return;
    }
    
    logger.info(`   Trade size: $${config.trading.tradeSizeUsdc} notional (~$${estimatedMargin.toFixed(2)} margin at ${config.trading.leverage}x)`);
    logger.info('');

    // Test 3: Check current position
    logger.info('Test 3: Check Current Position');
    logger.info('-'.repeat(40));
    const existingPosition = await client.getPosition(config.trading.symbol);
    if (existingPosition) {
      logger.info('✅ Found existing position');
      logger.info(`   Direction: ${existingPosition.direction}`);
      logger.info(`   Entry Price: $${existingPosition.entryPrice.toFixed(2)}`);
      logger.info(`   Unrealized PnL: $${existingPosition.unrealizedPnl.toFixed(2)}`);
      
      // Close existing position before testing
      logger.info('   Closing existing position...');
      await client.closePosition(config.trading.symbol);
      await sleep(5000); // Wait for transaction to confirm
      logger.info('   ✅ Position closed');
    } else {
      logger.info('✅ No existing position found');
    }
    logger.info('');

    // Test 4: Open a LONG position
    logger.info('Test 4: Open LONG Position');
    logger.info('-'.repeat(40));
    const longTx = await client.openPosition(
      config.trading.symbol,
      'long',
      config.trading.tradeSizeUsdc,
      config.trading.leverage
    );
    logger.info('✅ Long position opened');
    logger.info(`   Transaction: ${longTx}`);
    
    await sleep(5000); // Wait for transaction to confirm
    
    const longPosition = await client.getPosition(config.trading.symbol);
    if (longPosition) {
      logger.info(`   Direction: ${longPosition.direction}`);
      logger.info(`   Entry Price: $${longPosition.entryPrice.toFixed(2)}`);
    }
    logger.info('');

    // Test 5: Close LONG position
    logger.info('Test 5: Close LONG Position');
    logger.info('-'.repeat(40));
    const closeLongTx = await client.closePosition(config.trading.symbol);
    logger.info('✅ Long position closed');
    logger.info(`   Transaction: ${closeLongTx}`);
    
    await sleep(5000);
    logger.info('');

    // Test 6: Open a SHORT position
    logger.info('Test 6: Open SHORT Position');
    logger.info('-'.repeat(40));
    const shortTx = await client.openPosition(
      config.trading.symbol,
      'short',
      config.trading.tradeSizeUsdc,
      config.trading.leverage
    );
    logger.info('✅ Short position opened');
    logger.info(`   Transaction: ${shortTx}`);
    
    await sleep(5000);
    
    const shortPosition = await client.getPosition(config.trading.symbol);
    if (shortPosition) {
      logger.info(`   Direction: ${shortPosition.direction}`);
      logger.info(`   Entry Price: $${shortPosition.entryPrice.toFixed(2)}`);
    }
    logger.info('');

    // Test 7: Close SHORT position
    logger.info('Test 7: Close SHORT Position');
    logger.info('-'.repeat(40));
    const closeShortTx = await client.closePosition(config.trading.symbol);
    logger.info('✅ Short position closed');
    logger.info(`   Transaction: ${closeShortTx}`);
    
    await sleep(5000);
    logger.info('');

    // Summary
    logger.info('='.repeat(60));
    logger.info('ALL TESTS PASSED ✅');
    logger.info('='.repeat(60));

  } catch (error) {
    logger.error('Test failed:', error);
    throw error;
  } finally {
    await client.disconnect();
  }
}

// Run tests
runTradingTests().catch(error => {
  logger.error('Test suite failed:', error);
  process.exit(1);
});

