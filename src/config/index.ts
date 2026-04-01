import { config as dotenvConfig } from 'dotenv';
import { AppConfig, TradingConfig, WalletConfig, StrategyConfig } from '../types/index.js';
import fs from 'fs';
import path from 'path';

dotenvConfig();

function getEnvOrDefault(key: string, defaultValue: string): string {
  return process.env[key] || defaultValue;
}

function getEnvNumber(key: string, defaultValue: number): number {
  const value = process.env[key];
  if (!value) return defaultValue;
  const parsed = parseFloat(value);
  return isNaN(parsed) ? defaultValue : parsed;
}

function getEnvArray(key: string, defaultValue: string[]): string[] {
  const value = process.env[key];
  if (!value) return defaultValue;
  return value.split(',').map(s => s.trim()).filter(s => s.length > 0);
}

function getEnvBoolean(key: string, defaultValue: boolean): boolean {
  const value = process.env[key];
  if (!value) return defaultValue;
  return value.toLowerCase() === 'true' || value === '1';
}

export function loadStrategyConfig(): StrategyConfig {
  return {
    smaPeriod: getEnvNumber('SMA_PERIOD', 20),
    // Higher Time Frame (HTF) filter settings
    htfEnabled: getEnvBoolean('HTF_ENABLED', false),
    htfTimeframe: getEnvNumber('HTF_TIMEFRAME', 60),
    htfSmaPeriod: getEnvNumber('HTF_SMA_PERIOD', 20),
    htfFilterOnClose: getEnvBoolean('HTF_FILTER_ON_CLOSE', true), // Default: true (apply filter on close)
    // Entry filters (avoid opening at bad times)
    filterATREnabled: getEnvBoolean('FILTER_ATR_ENABLED', false),
    filterATRPeriod: getEnvNumber('FILTER_ATR_PERIOD', 14),
    filterATRMaxPercent: getEnvNumber('FILTER_ATR_MAX_PERCENT', 3),
    filterATRMinPercent: getEnvNumber('FILTER_ATR_MIN_PERCENT', 0), // 0 = disabled
    filterExtensionEnabled: getEnvBoolean('FILTER_EXTENSION_ENABLED', false),
    filterExtensionSmaPeriod: getEnvNumber('FILTER_EXTENSION_SMA_PERIOD', 20),
    filterExtensionMaxPercent: getEnvNumber('FILTER_EXTENSION_MAX_PERCENT', 2),
    filterVolumeEnabled: getEnvBoolean('FILTER_VOLUME_ENABLED', false),
    filterVolumeMinAvg: getEnvNumber('FILTER_VOLUME_MIN_AVG', 0), // 0 = disabled
    filterVolumeLookback: getEnvNumber('FILTER_VOLUME_LOOKBACK', 5),
    // RSI Mean Reversion
    rsiPeriod: getEnvNumber('RSI_PERIOD', 14),
    rsiOversold: getEnvNumber('RSI_OVERSOLD', 30),
    rsiOverbought: getEnvNumber('RSI_OVERBOUGHT', 70),
    // EMA Crossover
    emaFastPeriod: getEnvNumber('EMA_FAST_PERIOD', 9),
    emaSlowPeriod: getEnvNumber('EMA_SLOW_PERIOD', 21),
    // MACD
    macdFast: getEnvNumber('MACD_FAST', 12),
    macdSlow: getEnvNumber('MACD_SLOW', 26),
    macdSignal: getEnvNumber('MACD_SIGNAL', 9),
    // Bollinger Bands
    bbPeriod: getEnvNumber('BB_PERIOD', 20),
    bbStdDev: getEnvNumber('BB_STD_DEV', 2),
    // ATR Breakout
    breakoutLookback: getEnvNumber('BREAKOUT_LOOKBACK', 20),
    atrBreakoutPeriod: getEnvNumber('ATR_BREAKOUT_PERIOD', 14),
    atrBreakoutMinPercent: getEnvNumber('ATR_BREAKOUT_MIN_PERCENT', 0.3),
    // EMA + RSI Confluence
    emaRsiEmaPeriod: getEnvNumber('EMA_RSI_EMA_PERIOD', 20),
    emaRsiRsiPeriod: getEnvNumber('EMA_RSI_RSI_PERIOD', 14),
    emaRsiRsiMid: getEnvNumber('EMA_RSI_RSI_MID', 50),
  };
}

export function loadTradingConfig(): TradingConfig {
  const timeframe = getEnvNumber('TIMEFRAME', 1);
  return {
    symbol: getEnvOrDefault('SYMBOL', 'BTC-PERP'),
    timeframe,
    tpSlTimeframe: getEnvNumber('TPSL_TIMEFRAME', timeframe), // defaults to main timeframe
    tradeSizeUsdc: getEnvNumber('TRADE_SIZE_USDC', 25),
    leverage: Math.min(101, Math.max(1, getEnvNumber('LEVERAGE', 10))),
    takeProfitPercent: getEnvNumber('TAKE_PROFIT_PERCENT', 5),
    stopLossPercent: getEnvNumber('STOP_LOSS_PERCENT', 2),
    trailingStopActivation: getEnvNumber('TRAILING_STOP_ACTIVATION', 3), // Start trailing at 3% profit
    trailingStopDistance: getEnvNumber('TRAILING_STOP_DISTANCE', 1), // Trail 1% below peak
    profitProtectionTrigger: getEnvNumber('PROFIT_PROTECTION_TRIGGER', 0), // 0 = disabled
    profitProtectionFloor: getEnvNumber('PROFIT_PROTECTION_FLOOR', 0), // Close if PnL drops to this % after trigger
    maxRecentMovePercent: getEnvNumber('MAX_RECENT_MOVE_PERCENT', 0), // 0 = disabled
    maxRecentMoveLookback: getEnvNumber('MAX_RECENT_MOVE_LOOKBACK', 3), // Look back 3 candles
    enabledStrategies: getEnvArray('ENABLED_STRATEGIES', ['sma']),
    strategyConfig: loadStrategyConfig(),
  };
}

export function loadWalletConfig(): WalletConfig {
  const privateKey = process.env.PRIVATE_KEY || undefined;
  const fullNodeRpcUrl = process.env.FULL_NODE_RPC_URL || undefined;
  const wsUrl = process.env.WS_URL || undefined;
  
  return {
    rpcUrl: getEnvOrDefault('RPC_URL', 'https://api.devnet.solana.com'),
    fullNodeRpcUrl, // Optional: for heavy queries like getProgramAccounts
    wsUrl, // Optional: custom WebSocket URL if different from RPC
    privateKey,
    network: (getEnvOrDefault('NETWORK', 'devnet') as 'mainnet' | 'devnet'),
    pollingIntervalMs: getEnvNumber('POLLING_INTERVAL_MS', 5000), // Default 5 seconds
  };
}

export function loadConfig(): AppConfig {
  return {
    trading: loadTradingConfig(),
    wallet: loadWalletConfig(),
  };
}

// Market index mapping for Drift perpetuals
export const PERP_MARKET_INDEX: Record<string, number> = {
  'SOL-PERP': 0,
  'BTC-PERP': 1,
  'ETH-PERP': 2,
  'APT-PERP': 3,
  'MATIC-PERP': 4,
  'ARB-PERP': 5,
  'DOGE-PERP': 6,
  'BNB-PERP': 7,
  'SUI-PERP': 8,
  'PEPE-PERP': 9,
  '1MPEPE-PERP': 9,
  'OP-PERP': 10,
  'RENDER-PERP': 11,
  'XRP-PERP': 12,
  'HNT-PERP': 13,
  'INJ-PERP': 14,
  'LINK-PERP': 15,
  'RLB-PERP': 16,
  'PYTH-PERP': 17,
  'TIA-PERP': 18,
  'JTO-PERP': 19,
  'SEI-PERP': 20,
  'AVAX-PERP': 21,
  'WIF-PERP': 22,
  'JUP-PERP': 23,
  'DYM-PERP': 24,
  'TAO-PERP': 25,
  'W-PERP': 26,
  'KMNO-PERP': 27,
  'TNSR-PERP': 28,
};

export function getMarketIndex(symbol: string): number {
  const index = PERP_MARKET_INDEX[symbol.toUpperCase()];
  if (index === undefined) {
    throw new Error(`Unknown market symbol: ${symbol}. Available: ${Object.keys(PERP_MARKET_INDEX).join(', ')}`);
  }
  return index;
}

export const DATA_DIR = path.join(process.cwd(), 'data');
export const DB_PATH = path.join(DATA_DIR, 'candles.db');
export const WALLET_PATH = path.join(DATA_DIR, 'wallet.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

