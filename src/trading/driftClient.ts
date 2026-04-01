import {
  DriftClient,
  Wallet,
  BN,
  PositionDirection,
  OrderType,
  MarketType,
  getMarketsAndOraclesForSubscription,
  BulkAccountLoader,
  QUOTE_PRECISION,
  BASE_PRECISION,
  PRICE_PRECISION,
  getUserAccountPublicKey,
  decodeUser,
} from '@drift-labs/sdk';
import { Connection, Keypair } from '@solana/web3.js';
import { WalletConfig, TradingConfig, TradeDirection, Position } from '../types/index.js';
import { loadOrCreateWallet, getPublicKeyString } from './wallet.js';
import { getMarketIndex } from '../config/index.js';
import { logger } from '../utils/logger.js';

export class DriftTradingClient {
  private driftClient: DriftClient | null = null;
  /** Connection for DriftClient - must support getProgramAccounts */
  private driftConnection: Connection;
  /** Optional lightweight connection for simple queries */
  private lightConnection: Connection | null = null;
  private wallet: Keypair;
  private config: WalletConfig;
  private tradingConfig: TradingConfig;
  private initialized = false;
  /** Lock to prevent concurrent trading operations */
  private tradingLock = false;

  constructor(walletConfig: WalletConfig, tradingConfig: TradingConfig) {
    this.config = walletConfig;
    this.tradingConfig = tradingConfig;
    
    // Build connection config with optional custom WebSocket URL
    const connectionConfig = {
      commitment: 'confirmed' as const,
      wsEndpoint: walletConfig.wsUrl, // Custom WebSocket URL if provided
    };
    
    // Drift SDK requires getProgramAccounts support for subscription
    // If fullNodeRpcUrl is set, use it for Drift; otherwise use rpcUrl for everything
    if (walletConfig.fullNodeRpcUrl) {
      // Dual mode: Full node for Drift SDK, standard for light queries
      this.driftConnection = new Connection(walletConfig.fullNodeRpcUrl, connectionConfig);
      this.lightConnection = new Connection(walletConfig.rpcUrl, 'confirmed');
      logger.info(`Dual RPC mode:`);
      logger.info(`  Drift SDK (needs gPA) → ${this.maskRpcUrl(walletConfig.fullNodeRpcUrl)}`);
      logger.info(`  Light queries         → ${this.maskRpcUrl(walletConfig.rpcUrl)}`);
      if (walletConfig.wsUrl) {
        logger.info(`  WebSocket             → ${this.maskRpcUrl(walletConfig.wsUrl)}`);
      }
    } else {
      // Single mode: One RPC for everything (must support getProgramAccounts)
      this.driftConnection = new Connection(walletConfig.rpcUrl, connectionConfig);
      logger.info(`Single RPC mode: ${this.maskRpcUrl(walletConfig.rpcUrl)}`);
      logger.info(`  ⚠️  RPC must support getProgramAccounts for Drift SDK`);
      if (walletConfig.wsUrl) {
        logger.info(`  WebSocket → ${this.maskRpcUrl(walletConfig.wsUrl)}`);
      }
    }
    
    this.wallet = loadOrCreateWallet(walletConfig.privateKey);
    logger.info(`Wallet loaded: ${getPublicKeyString(this.wallet)}`);
  }

  /**
   * Mask RPC URL for logging (hide API keys)
   */
  private maskRpcUrl(url: string): string {
    try {
      const parsed = new URL(url);
      // Mask any query params that might contain API keys
      if (parsed.search) {
        return `${parsed.protocol}//${parsed.host}${parsed.pathname}?***`;
      }
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    } catch {
      return url.substring(0, 30) + '...';
    }
  }

  /**
   * Get the appropriate connection for a given operation type
   * @param preferLight - If true and light connection exists, use it for simple queries
   */
  getConnection(preferLight: boolean = false): Connection {
    if (preferLight && this.lightConnection) {
      return this.lightConnection;
    }
    return this.driftConnection;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;

    logger.info('Initializing Drift client...');

    const walletWrapper = new Wallet(this.wallet);
    const env = this.config.network === 'mainnet' ? 'mainnet-beta' : 'devnet';
    
    // Get markets and oracles for subscription
    const allMarkets = getMarketsAndOraclesForSubscription(env);
    
    // Trading perp market
    const tradingMarketIndex = getMarketIndex(this.tradingConfig.symbol);
    const perpMarketIndexes = [tradingMarketIndex];
    
    // Detect which spot markets the user has collateral in
    // This optimizes subscriptions to only what's needed for transactions
    const userSpotMarkets = await this.detectUserSpotMarkets();
    
    // Always include USDC (index 0) + user's active spot markets
    const spotMarketIndexes = [...new Set([0, ...userSpotMarkets])].sort((a, b) => a - b);
    const oracleInfos = allMarkets.oracleInfos;
    
    logger.info(`Subscribing to ${this.tradingConfig.symbol} (perp index ${tradingMarketIndex}) + ${spotMarketIndexes.length} spot markets`);
    if (userSpotMarkets.length > 0) {
      logger.info(`  User has collateral in spot markets: [${userSpotMarkets.join(', ')}]`);
    }
    
    // Use configurable polling interval (default 5 seconds)
    const pollingInterval = this.config.pollingIntervalMs;
    logger.info(`Polling interval: ${pollingInterval}ms`);

    const bulkAccountLoader = new BulkAccountLoader(
      this.driftConnection,
      'confirmed',
      pollingInterval
    );

    this.driftClient = new DriftClient({
      connection: this.driftConnection,
      wallet: walletWrapper,
      env,
      perpMarketIndexes,
      spotMarketIndexes,
      oracleInfos,
      accountSubscription: {
        type: 'polling',
        accountLoader: bulkAccountLoader,
      },
    });

    await this.driftClient.subscribe();
    
    // Wait for the account loader to fetch initial data
    // This ensures oracle data is available before we start trading
    logger.info('Waiting for market data to load...');
    await new Promise(resolve => setTimeout(resolve, 2000));
    
    // Add user to the client
    logger.info('Adding user account to client...');
    await this.driftClient.addUser(0); // subAccountId 0
    logger.info('User account added successfully');
    
    this.initialized = true;
    
    logger.info('Drift client initialized successfully');
  }

  /**
   * Detect which spot markets the user has positions in by reading raw account data
   */
  private async detectUserSpotMarkets(): Promise<number[]> {
    try {
      // Get user account public key
      const programId = new (await import('@coral-xyz/anchor')).web3.PublicKey(
        'dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH'
      );
      
      const userAccountPublicKey = await getUserAccountPublicKey(
        programId,
        this.wallet.publicKey,
        0 // subAccountId
      );
      
      // Fetch raw account data
      const accountInfo = await this.driftConnection.getAccountInfo(userAccountPublicKey);
      
      if (!accountInfo) {
        logger.warn('No Drift user account found for this wallet.');
        logger.warn('Visit https://app.drift.trade to create an account and deposit collateral.');
        throw new Error('No Drift user account found. Please create one at https://app.drift.trade');
      }
      
      // Decode the user account
      const userAccount = decodeUser(accountInfo.data);
      
      // Find spot markets with non-zero balances
      const activeSpotMarkets: number[] = [];
      
      for (const spotPosition of userAccount.spotPositions) {
        // Check if position has any balance (scaled amount != 0)
        if (!spotPosition.scaledBalance.isZero()) {
          activeSpotMarkets.push(spotPosition.marketIndex);
        }
      }
      
      return activeSpotMarkets;
    } catch (error) {
      // If detection fails, fall back to all spot markets
      logger.warn(`Could not detect user spot markets: ${error instanceof Error ? error.message : error}`);
      logger.warn('Falling back to subscribing to all spot markets');
      const env = this.config.network === 'mainnet' ? 'mainnet-beta' : 'devnet';
      const allMarkets = getMarketsAndOraclesForSubscription(env);
      return allMarkets.spotMarketIndexes;
    }
  }

  private ensureInitialized(): DriftClient {
    if (!this.driftClient || !this.initialized) {
      throw new Error('DriftClient not initialized. Call initialize() first.');
    }
    return this.driftClient;
  }

  async getAccountInfo(): Promise<{
    authority: string;
    equity: number;
    freeCollateral: number;
    marginRatio: number;
  }> {
    const client = this.ensureInitialized();
    const user = client.getUser();
    
    const equity = user.getNetUsdValue();
    const freeCollateral = user.getFreeCollateral();
    const marginRatio = user.getMarginRatio();

    return {
      authority: user.getUserAccountPublicKey().toBase58(),
      equity: equity.toNumber() / QUOTE_PRECISION.toNumber(),
      freeCollateral: freeCollateral.toNumber() / QUOTE_PRECISION.toNumber(),
      marginRatio: marginRatio.toNumber() / 10000, // Convert to percentage
    };
  }

  async getPosition(symbol: string): Promise<Position | null> {
    const client = this.ensureInitialized();
    const marketIndex = getMarketIndex(symbol);
    const user = client.getUser();
    
    const position = user.getPerpPosition(marketIndex);
    
    if (!position || position.baseAssetAmount.isZero()) {
      return null;
    }

    const direction: TradeDirection = position.baseAssetAmount.gt(new BN(0)) ? 'long' : 'short';
    const entryPrice = position.quoteEntryAmount.abs().toNumber() / 
      position.baseAssetAmount.abs().toNumber() * 
      (BASE_PRECISION.toNumber() / QUOTE_PRECISION.toNumber());

    // Check if oracle data is available before calculating unrealized PnL
    const oracleData = client.getOracleDataForPerpMarket(marketIndex);
    if (!oracleData || !oracleData.price) {
      logger.warn(`Oracle data not yet available for market ${marketIndex}, skipping PnL calculation`);
      return {
        marketIndex,
        baseAssetAmount: position.baseAssetAmount,
        quoteAssetAmount: position.quoteEntryAmount,
        direction,
        entryPrice,
        unrealizedPnl: 0, // Unable to calculate without oracle data
      };
    }

    const unrealizedPnl = user.getUnrealizedPNL(true, marketIndex).toNumber() / QUOTE_PRECISION.toNumber();

    return {
      marketIndex,
      baseAssetAmount: position.baseAssetAmount,
      quoteAssetAmount: position.quoteEntryAmount,
      direction,
      entryPrice,
      unrealizedPnl,
    };
  }

  async openPosition(
    symbol: string,
    direction: TradeDirection,
    sizeUsdc: number,
    _leverage?: number // Leverage is set at account level in Drift, not per-order
  ): Promise<string> {
    // Prevent concurrent trading operations
    if (this.tradingLock) {
      logger.warn('Trading operation already in progress, skipping');
      throw new Error('Trading operation already in progress');
    }
    
    this.tradingLock = true;
    try {
      const client = this.ensureInitialized();
      const marketIndex = getMarketIndex(symbol);
      
      // Safety check: Don't open if we already have a position in this market
      const existingPosition = await this.getPosition(symbol);
      if (existingPosition) {
        logger.warn(`Already have a ${existingPosition.direction} position in ${symbol}, skipping open`);
        throw new Error(`Already have a ${existingPosition.direction} position in ${symbol}`);
      }
      
      // Safety check: Don't open if we have pending orders
      const openOrders = await this.getOpenOrders(symbol);
      if (openOrders.length > 0) {
        logger.warn(`Have ${openOrders.length} pending orders in ${symbol}, skipping open`);
        throw new Error(`Have ${openOrders.length} pending orders in ${symbol}`);
      }
      
      // Get current oracle price for the market
      const perpMarket = client.getPerpMarketAccount(marketIndex);
      if (!perpMarket) {
        throw new Error(`Perp market not found for index ${marketIndex}. RPC may be unavailable.`);
      }
      
      const oraclePrice = client.getOracleDataForPerpMarket(marketIndex);
      if (!oraclePrice || !oraclePrice.price) {
        throw new Error(`Oracle data unavailable for ${symbol}. RPC connection may have timed out. Please check your RPC endpoint.`);
      }
      const priceNumber = oraclePrice.price.toNumber() / PRICE_PRECISION.toNumber();
      
      // Calculate position size:
      // sizeUsdc = notional position size in USD (how much BTC exposure you want)
      // leverage = informational only (Drift uses account-level margin mode)
      // baseAssetAmount = sizeUsdc / price
      // 
      // Example: sizeUsdc=$50 at BTC=$90,000 → baseAsset = 0.000556 BTC
      // Your actual margin used depends on your Drift account's leverage setting
      const notionalValue = sizeUsdc;
      const baseAssetAmountNumber = notionalValue / priceNumber;
      const baseAssetAmount = new BN(Math.floor(baseAssetAmountNumber * BASE_PRECISION.toNumber()));

      const orderParams = {
        orderType: OrderType.MARKET,
        marketType: MarketType.PERP,
        marketIndex,
        direction: direction === 'long' ? PositionDirection.LONG : PositionDirection.SHORT,
        baseAssetAmount,
      };

      logger.info(`Opening ${direction} position on ${symbol}: $${notionalValue.toFixed(2)} notional (${baseAssetAmountNumber.toFixed(6)} BTC) @ $${priceNumber.toFixed(2)}`);

      // Pre-flight checks: Ensure all required data is available before placing order
      const preflightOracle = client.getOracleDataForPerpMarket(marketIndex);
      if (!preflightOracle || !preflightOracle.price) {
        throw new Error(`Oracle data unavailable before order placement.`);
      }
      
      // Check user account is loaded
      try {
        const user = client.getUser();
        const userAccount = user.getUserAccount();
        if (!userAccount) {
          throw new Error('User account not loaded');
        }
        logger.debug(`Pre-flight: User account OK, authority: ${userAccount.authority.toString().slice(0, 8)}...`);
      } catch (userError) {
        throw new Error(`User account not available: ${userError instanceof Error ? userError.message : userError}`);
      }
      
      // Perp market already checked above
      logger.debug(`Pre-flight: Perp market OK, status: ${perpMarket.status}`);
      
      // Check state account is loaded
      try {
        const state = client.getStateAccount();
        if (!state) {
          throw new Error('State account not loaded');
        }
        logger.debug(`Pre-flight: State account OK`);
      } catch (stateError) {
        throw new Error(`State account not available: ${stateError instanceof Error ? stateError.message : stateError}`);
      }

      try {
        const txSig = await client.placePerpOrder(orderParams);
        logger.info(`Position opened. Transaction: ${txSig}`);
        return txSig;
      } catch (orderError) {
        const errorMessage = orderError instanceof Error ? orderError.message : String(orderError);
        
        // Log full stack trace for debugging
        if (orderError instanceof Error && orderError.stack) {
          logger.debug(`Order error stack trace:\n${orderError.stack}`);
        }
        
        // Check if "already processed" - this usually means the tx succeeded on a retry
        if (errorMessage.includes('already been processed')) {
          logger.warn('Transaction already processed - verifying position state...');
          
          // Wait a moment and check if position was actually opened
          await new Promise(resolve => setTimeout(resolve, 2000));
          const positionAfter = await this.getPosition(symbol);
          
          if (positionAfter) {
            logger.info(`✅ Position confirmed opened (transaction was processed on retry): ${positionAfter.direction}`);
            return 'already-processed';
          } else {
            logger.error('Position not found after "already processed" error - may need to retry');
            throw orderError;
          }
        }
        
        throw orderError;
      }
    } finally {
      this.tradingLock = false;
    }
  }

  async closePosition(symbol: string): Promise<string | null> {
    // Prevent concurrent trading operations
    if (this.tradingLock) {
      logger.warn('Trading operation already in progress, skipping close');
      throw new Error('Trading operation already in progress');
    }
    
    this.tradingLock = true;
    try {
      const client = this.ensureInitialized();
      const marketIndex = getMarketIndex(symbol);
      
      const position = await this.getPosition(symbol);
      if (!position) {
        logger.warn(`No open position found for ${symbol}`);
        return null;
      }

      const orderParams = {
        orderType: OrderType.MARKET,
        marketType: MarketType.PERP,
        marketIndex,
        direction: position.direction === 'long' ? PositionDirection.SHORT : PositionDirection.LONG,
        baseAssetAmount: position.baseAssetAmount.abs(),
        reduceOnly: true,
      };

      logger.info(`Closing position on ${symbol}`, {
        direction: position.direction,
        baseAssetAmount: position.baseAssetAmount.toString(),
      });

      // Pre-flight check: Ensure oracle data is valid before placing close order
      const preflightOracle = client.getOracleDataForPerpMarket(marketIndex);
      if (!preflightOracle || !preflightOracle.price) {
        throw new Error(`Oracle data unavailable for close order. Please retry.`);
      }

      try {
        const txSig = await client.placePerpOrder(orderParams);
        logger.info(`Position closed. Transaction: ${txSig}`);
        return txSig;
      } catch (orderError) {
        const errorMessage = orderError instanceof Error ? orderError.message : String(orderError);
        
        // Check if "already processed" - this usually means the tx succeeded on a retry
        if (errorMessage.includes('already been processed')) {
          logger.warn('Transaction already processed - verifying position state...');
          
          // Wait a moment and check if position is actually closed
          await new Promise(resolve => setTimeout(resolve, 2000));
          const positionAfter = await this.getPosition(symbol);
          
          if (!positionAfter) {
            logger.info('✅ Position confirmed closed (transaction was processed on retry)');
            return 'already-processed';
          } else {
            logger.error('Position still open after "already processed" error - may need manual intervention');
            throw orderError;
          }
        }
        
        throw orderError;
      }
    } finally {
      this.tradingLock = false;
    }
  }

  async placeTakeProfitStopLoss(
    symbol: string,
    takeProfitPrice: number,
    stopLossPrice: number
  ): Promise<{ takeProfitTx: string; stopLossTx: string }> {
    const client = this.ensureInitialized();
    const marketIndex = getMarketIndex(symbol);
    
    const position = await this.getPosition(symbol);
    if (!position) {
      throw new Error(`No open position found for ${symbol}`);
    }

    const tpPrice = new BN(takeProfitPrice * PRICE_PRECISION.toNumber());
    const slPrice = new BN(stopLossPrice * PRICE_PRECISION.toNumber());
    const baseAmount = position.baseAssetAmount.abs();

    // Take profit order
    const tpOrderParams = {
      orderType: OrderType.LIMIT,
      marketType: MarketType.PERP,
      marketIndex,
      direction: position.direction === 'long' ? PositionDirection.SHORT : PositionDirection.LONG,
      baseAssetAmount: baseAmount,
      price: tpPrice,
      reduceOnly: true,
      triggerPrice: tpPrice,
      triggerCondition: position.direction === 'long' ? 'above' : 'below',
    };

    // Stop loss order
    const slOrderParams = {
      orderType: OrderType.MARKET,
      marketType: MarketType.PERP,
      marketIndex,
      direction: position.direction === 'long' ? PositionDirection.SHORT : PositionDirection.LONG,
      baseAssetAmount: baseAmount,
      reduceOnly: true,
      triggerPrice: slPrice,
      triggerCondition: position.direction === 'long' ? 'below' : 'above',
    };

    const takeProfitTx = await client.placePerpOrder(tpOrderParams as any);
    const stopLossTx = await client.placePerpOrder(slOrderParams as any);

    logger.info(`TP/SL orders placed. TP: ${takeProfitTx}, SL: ${stopLossTx}`);

    return { takeProfitTx, stopLossTx };
  }

  async cancelAllOrders(symbol?: string): Promise<string> {
    const client = this.ensureInitialized();
    
    if (symbol) {
      const marketIndex = getMarketIndex(symbol);
      const txSig = await client.cancelOrders(MarketType.PERP, marketIndex);
      logger.info(`Cancelled all orders for ${symbol}. Transaction: ${txSig}`);
      return txSig;
    }
    
    const txSig = await client.cancelOrders();
    logger.info(`Cancelled all orders. Transaction: ${txSig}`);
    return txSig;
  }

  async getOpenOrders(symbol?: string) {
    const client = this.ensureInitialized();
    const user = client.getUser();
    
    let orders = user.getOpenOrders();
    
    if (symbol) {
      const marketIndex = getMarketIndex(symbol);
      orders = orders.filter(o => o.marketIndex === marketIndex);
    }
    
    return orders;
  }

  getWalletPublicKey(): string {
    return getPublicKeyString(this.wallet);
  }

  /**
   * Get real-time oracle price for a symbol
   * This is the actual current market price from Drift's oracle
   */
  getOraclePrice(symbol: string): number {
    const client = this.ensureInitialized();
    const marketIndex = getMarketIndex(symbol);
    
    const oracleData = client.getOracleDataForPerpMarket(marketIndex);
    if (!oracleData || !oracleData.price) {
      throw new Error(`Oracle data not available for ${symbol}. RPC connection may have timed out.`);
    }
    
    return oracleData.price.toNumber() / PRICE_PRECISION.toNumber();
  }

  /**
   * Check if the client has valid market data (useful for health checks)
   */
  isHealthy(symbol: string): boolean {
    try {
      const client = this.ensureInitialized();
      const marketIndex = getMarketIndex(symbol);
      const oracleData = client.getOracleDataForPerpMarket(marketIndex);
      return !!(oracleData && oracleData.price);
    } catch {
      return false;
    }
  }

  /**
   * Force refresh market data subscriptions
   */
  async refreshSubscriptions(): Promise<void> {
    if (this.driftClient) {
      logger.info('Refreshing Drift client subscriptions...');
      await this.driftClient.unsubscribe();
      await this.driftClient.subscribe();
      
      // Re-add user account after resubscribing (it gets lost during unsubscribe)
      try {
        await this.driftClient.addUser(0);
        logger.debug('User account re-added after refresh');
      } catch (addUserError) {
        // User might already be added, that's ok
        logger.debug(`addUser after refresh: ${addUserError instanceof Error ? addUserError.message : addUserError}`);
      }
      
      // Wait for oracle data to become available (up to 10 seconds)
      const symbol = this.tradingConfig.symbol;
      const maxWaitMs = 10000;
      const checkIntervalMs = 500;
      let waited = 0;
      
      while (waited < maxWaitMs) {
        await new Promise(resolve => setTimeout(resolve, checkIntervalMs));
        waited += checkIntervalMs;
        
        if (this.isHealthy(symbol)) {
          logger.info(`Subscriptions refreshed (oracle data available after ${waited}ms)`);
          return;
        }
      }
      
      logger.warn(`Subscriptions refreshed but oracle data still unavailable after ${maxWaitMs}ms`);
    }
  }

  /**
   * Wait for healthy oracle data (with timeout)
   */
  async waitForHealthy(symbol: string, timeoutMs: number = 5000): Promise<boolean> {
    const checkIntervalMs = 250;
    let waited = 0;
    
    while (waited < timeoutMs) {
      if (this.isHealthy(symbol)) {
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, checkIntervalMs));
      waited += checkIntervalMs;
    }
    
    return false;
  }

  async disconnect(): Promise<void> {
    if (this.driftClient) {
      await this.driftClient.unsubscribe();
      this.initialized = false;
      logger.info('Drift client disconnected');
    }
  }
}

