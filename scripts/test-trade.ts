#!/usr/bin/env tsx
/**
 * Test script to open and close a trade on Drift
 * Usage: npm run test:trade:live
 */

import 'dotenv/config';
import { DriftTradingClient } from '../src/trading/driftClient.js';
import { loadConfig } from '../src/config/index.js';
import { logger } from '../src/utils/logger.js';

async function testTrade() {
  const config = loadConfig();
  
  logger.info('=== DRIFT TRADE TEST ===');
  logger.info(`Symbol: ${config.trading.symbol}`);
  logger.info(`Network: ${config.wallet.network}`);
  logger.info(`RPC: ${config.wallet.rpcUrl.slice(0, 30)}...`);
  
  const client = new DriftTradingClient(config.wallet, config.trading);
  
  try {
    // Initialize
    logger.info('\n1. Initializing Drift client...');
    await client.initialize();
    logger.info('✅ Client initialized');
    
    // Skip account info - requires all spot markets subscribed
    logger.info('\n2. Skipping account info (requires full market subscriptions)');
    
    // Check current position
    logger.info('\n3. Checking current position...');
    const existingPosition = await client.getPosition(config.trading.symbol);
    if (existingPosition) {
      logger.info(`   Existing position: ${existingPosition.direction.toUpperCase()}`);
      logger.info(`   Entry: $${existingPosition.entryPrice.toFixed(2)}`);
      logger.info(`   PnL: $${existingPosition.unrealizedPnl.toFixed(2)}`);
      logger.warn('⚠️ Position already exists - will skip open test');
    } else {
      logger.info('   No existing position');
    }
    
    // Get oracle price
    logger.info('\n4. Getting oracle price...');
    const oraclePrice = client.getOraclePrice(config.trading.symbol);
    logger.info(`   Oracle price: $${oraclePrice.toFixed(2)}`);
    logger.info('✅ Oracle price retrieved');
    
    // Test open position (small size)
    if (!existingPosition) {
      const testSize = 10; // $10 position - very small
      logger.info(`\n5. Opening test position ($${testSize} LONG)...`);
      
      try {
        const txSig = await client.openPosition(
          config.trading.symbol,
          'long',
          testSize,
          config.trading.leverage
        );
        logger.info(`✅ Position opened! TX: ${txSig}`);
        
        // Wait for position to settle
        await new Promise(resolve => setTimeout(resolve, 3000));
        
        // Verify position
        logger.info('\n6. Verifying position...');
        const newPosition = await client.getPosition(config.trading.symbol);
        if (newPosition) {
          logger.info(`   Direction: ${newPosition.direction.toUpperCase()}`);
          logger.info(`   Entry: $${newPosition.entryPrice.toFixed(2)}`);
          logger.info('✅ Position verified');
          
          // Close position
          logger.info('\n7. Closing position...');
          const closeTx = await client.closePosition(config.trading.symbol);
          logger.info(`✅ Position closed! TX: ${closeTx}`);
        } else {
          logger.error('❌ Position not found after opening');
        }
      } catch (openError) {
        logger.error(`❌ Failed to open position: ${openError instanceof Error ? openError.message : openError}`);
        if (openError instanceof Error && openError.stack) {
          logger.error(`Stack trace:\n${openError.stack}`);
        }
      }
    } else {
      // If there's an existing position, test closing it
      logger.info('\n5. Testing close of existing position...');
      const response = await askUser('Close existing position? (y/n): ');
      
      if (response.toLowerCase() === 'y') {
        try {
          const closeTx = await client.closePosition(config.trading.symbol);
          logger.info(`✅ Position closed! TX: ${closeTx}`);
        } catch (closeError) {
          logger.error(`❌ Failed to close position: ${closeError instanceof Error ? closeError.message : closeError}`);
          if (closeError instanceof Error && closeError.stack) {
            logger.error(`Stack trace:\n${closeError.stack}`);
          }
        }
      }
    }
    
    logger.info('\n=== TEST COMPLETE ===');
    
  } catch (error) {
    logger.error(`\n❌ Test failed: ${error instanceof Error ? error.message : error}`);
    if (error instanceof Error && error.stack) {
      logger.error(`Stack trace:\n${error.stack}`);
    }
  } finally {
    await client.disconnect();
    process.exit(0);
  }
}

function askUser(question: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(question);
    process.stdin.once('data', (data) => {
      resolve(data.toString().trim());
    });
  });
}

testTrade().catch(console.error);

