import { BN } from '@drift-labs/sdk';

export interface OHLCCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface DBCandle {
  id?: number;
  symbol: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type TradeDirection = 'long' | 'short';

export interface TradeSignal {
  direction: TradeDirection;
  reason: string;
  confidence: number; // 0-1
}

export interface StrategyResult {
  shouldTrade: boolean;
  signal?: TradeSignal;
  strategyName: string;
}

export interface Strategy {
  name: string;
  description: string;
  execute(candles: OHLCCandle[], config: StrategyConfig, context?: StrategyContext): StrategyResult;
}

export interface StrategyConfig {
  smaPeriod?: number;
  // Higher Time Frame (HTF) filter settings
  htfEnabled?: boolean;        // Enable/disable HTF filter
  htfTimeframe?: number;       // HTF timeframe in minutes (e.g., 60 for 1 hour)
  htfSmaPeriod?: number;       // SMA period for HTF
  // Wave Trend settings
  wtChannelLength?: number;    // Wave Trend channel length (default: 10)
  wtAverageLength?: number;    // Wave Trend average length (default: 21)
  wtOversoldLevel?: number;    // Oversold threshold (default: -60)
  wtOverboughtLevel?: number;  // Overbought threshold (default: 60)
  wtZeroLine?: number;         // Zero line level for crossing (default: 0)
  wtRequireColorConfirmation?: boolean;  // Require color confirmation for zero cross
  htfFilterOnClose?: boolean;  // Apply HTF filter when closing positions (default: true)
  // Entry filters (avoid opening at "bad" times)
  filterATREnabled?: boolean;       // Skip when ATR % is outside range (choppy or dead)
  filterATRPeriod?: number;         // ATR period (default: 14)
  filterATRMaxPercent?: number;     // Skip long/short if ATR(close) > this % (default: 3)
  filterATRMinPercent?: number;     // Skip if ATR < this % (optional, 0 = disabled)
  filterExtensionEnabled?: boolean; // Skip when price too far from SMA (chasing)
  filterExtensionSmaPeriod?: number; // SMA period (default: 20)
  filterExtensionMaxPercent?: number; // Skip long if close > SMA + this %, short if close < SMA - this % (default: 2)
  filterVolumeEnabled?: boolean;    // Skip when volume too low
  filterVolumeMinAvg?: number;      // Min average volume over lookback (optional)
  filterVolumeLookback?: number;    // Candles for volume avg (default: 5)
  [key: string]: unknown;
}

export interface StrategyContext {
  htfCandles?: OHLCCandle[];   // Higher time frame candles for multi-timeframe strategies
  currentPosition?: {           // Current position info (if any)
    direction: TradeDirection;
  };
}

export interface TradingConfig {
  symbol: string;
  timeframe: number;
  tpSlTimeframe: number; // TP/SL check interval in minutes (defaults to timeframe)
  tradeSizeUsdc: number;
  leverage: number;
  takeProfitPercent: number;
  stopLossPercent: number;
  /** Trailing stop activation threshold (% profit to start trailing, default 3) */
  trailingStopActivation: number;
  /** Trailing stop distance (% below peak profit, default 1) */
  trailingStopDistance: number;
  /** Profit protection: trigger when PnL reaches this % (0 = disabled) */
  profitProtectionTrigger: number;
  /** Profit protection: close if PnL drops to this % after trigger (lock-in floor) */
  profitProtectionFloor: number;
  /** Max recent move filter - skip trades if price moved more than this % in last N candles (0 = disabled) */
  maxRecentMovePercent: number;
  /** Number of candles to look back for the max move filter (default 3) */
  maxRecentMoveLookback: number;
  enabledStrategies: string[];
  strategyConfig: StrategyConfig;
}

export interface WalletConfig {
  rpcUrl: string;
  /** Optional separate RPC for heavy queries like getProgramAccounts */
  fullNodeRpcUrl?: string;
  /** Optional WebSocket URL for real-time subscriptions (if different from RPC URL) */
  wsUrl?: string;
  privateKey?: string;
  network: 'mainnet' | 'devnet';
  /** Polling interval for Drift SDK account updates in ms (default: 5000) */
  pollingIntervalMs: number;
}

export interface AppConfig {
  trading: TradingConfig;
  wallet: WalletConfig;
}

export interface Position {
  marketIndex: number;
  baseAssetAmount: BN;
  quoteAssetAmount: BN;
  direction: TradeDirection;
  entryPrice: number;
  unrealizedPnl: number;
}

export interface OrderParams {
  marketIndex: number;
  direction: TradeDirection;
  baseAssetAmount: BN;
  price?: BN;
  reduceOnly?: boolean;
  takeProfitPrice?: BN;
  stopLossPrice?: BN;
}

