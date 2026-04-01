# Drift Trading Bot

An automated trading bot for [Drift Protocol](https://drift.trade/) on the Solana blockchain. This bot monitors market data, stores OHLC candles, and executes trades based on configurable strategies.

## Features

- 📊 **Real-time Data Collection**: Fetches and stores 1-minute OHLC candles from Drift's Data API
- 🤖 **Automated Trading**: Executes trades based on strategy signals
- 📈 **Strategy Plugin System**: Easily add custom trading strategies
- 💾 **Local Database**: SQLite storage for historical candle data
- ⚙️ **Configurable**: Full control over trading parameters
- 🔒 **Secure**: Private key management with auto-generation

## Included Strategies

The bot includes 9 built-in strategies. See **[Strategies Documentation](docs/STRATEGIES.md)** for full details, parameters, and CLI options.

| Strategy | Description |
|----------|-------------|
| `sma` | Price crosses SMA line |
| `wavetrend-colorflip` | Wave Trend color flips at overbought/oversold |
| `wavetrend-zerocross` | Wave Trend crosses zero line |
| `rsi-meanreversion` | RSI oversold bounce / overbought rejection |
| `ema-crossover` | Fast EMA crosses slow EMA |
| `macd-crossover` | MACD crosses signal line |
| `bollinger-bounce` | Price bounces off Bollinger bands |
| `atr-breakout` | Breakout beyond N-period high/low |
| `ema-rsi-confluence` | Price vs EMA + RSI crosses mid |

## Quick Start

### Prerequisites

- Node.js 18+
- Solana wallet with SOL (for transaction fees) and USDC (for collateral)

### Installation

```bash
# Clone/navigate to the project
cd drift-bot

# Install dependencies
npm install

# Create environment file
cp .env.example .env
```

### Configuration

Edit `.env` with your settings:

```env
# Solana RPC endpoint
RPC_URL=https://api.devnet.solana.com

# Private key (leave empty to auto-generate)
PRIVATE_KEY=

# Trading Configuration
SYMBOL=BTC-PERP
TIMEFRAME=1
TRADE_SIZE_USDC=25
LEVERAGE=10
TAKE_PROFIT_PERCENT=5
STOP_LOSS_PERCENT=2

# Strategies
ENABLED_STRATEGIES=sma
SMA_PERIOD=20

# Network: mainnet or devnet
NETWORK=devnet
```

### Running the Bot

```bash
# Development mode
npm run dev

# Production build
npm run build
npm start
```

## Configuration Options

| Variable | Description | Default |
|----------|-------------|---------|
| `RPC_URL` | Solana RPC endpoint | `https://api.devnet.solana.com` |
| `PRIVATE_KEY` | Wallet private key (base58 or JSON array) | Auto-generate |
| `SYMBOL` | Trading pair | `BTC-PERP` |
| `TIMEFRAME` | Candle timeframe in minutes | `1` |
| `TRADE_SIZE_USDC` | Position size in USDC | `25` |
| `LEVERAGE` | Leverage multiplier (1-101) | `10` |
| `TAKE_PROFIT_PERCENT` | Take profit percentage | `5` |
| `STOP_LOSS_PERCENT` | Stop loss percentage | `2` |
| `ENABLED_STRATEGIES` | Comma-separated strategy names | `sma` |
| `SMA_PERIOD` | SMA calculation period | `20` |
| `NETWORK` | `mainnet` or `devnet` | `devnet` |

## Available Markets

```
SOL-PERP, BTC-PERP, ETH-PERP, APT-PERP, MATIC-PERP, ARB-PERP,
DOGE-PERP, BNB-PERP, SUI-PERP, PEPE-PERP, OP-PERP, RENDER-PERP,
XRP-PERP, HNT-PERP, INJ-PERP, LINK-PERP, PYTH-PERP, TIA-PERP,
JTO-PERP, SEI-PERP, AVAX-PERP, WIF-PERP, JUP-PERP, and more...
```

## Docker

### Quick Start with Docker

```bash
# Build and run with default settings (devnet)
docker compose up -d

# View logs
docker compose logs -f drift-bot
```

### Override Settings

All configuration can be passed via environment variables:

```bash
# Run with custom settings
NETWORK=mainnet \
RPC_URL=https://your-rpc-endpoint.com \
PRIVATE_KEY=your-base58-key \
SYMBOL=SOL-PERP \
TRADE_SIZE_USDC=100 \
docker compose up -d
```

Or create a `.env` file and Docker Compose will use it automatically:

```bash
# Copy sample and edit
cp env.sample .env
nano .env

# Run (automatically loads .env)
docker compose up -d
```

### Available Docker Services

| Service | Description | Command |
|---------|-------------|---------|
| `drift-bot` | Main trading bot | `docker compose up -d` |
| `chart` | Web chart server (port 3000) | `docker compose --profile chart up -d` |

### Common Docker Commands

```bash
# Stop the bot
docker compose down

# Rebuild after code changes
docker compose build --no-cache

# View real-time logs
docker compose logs -f drift-bot

# Access container shell
docker compose exec drift-bot sh

# Reset data (database, wallet)
docker volume rm drift-bot-data
```

### Data Persistence

Data is stored in a Docker volume (`drift-bot-data`) that persists across container restarts. This includes:
- SQLite database with candle history
- Auto-generated wallet (if no `PRIVATE_KEY` provided)

## Testing

```bash
# Run unit tests (API, strategies, database)
npm test

# Run tests in watch mode
npm run test:watch

# Run real trading tests on devnet (requires funded wallet)
npm run test:trade
```

> ⚠️ **Warning**: `test:trade` executes real trades on the blockchain. Only run on devnet with test funds.

## Backtesting

The bot includes a comprehensive backtesting system for testing strategies against historical data.

```bash
# Sync historical data first (for longer backtests)
npm run sync -- --symbol BTC-PERP --days 90

# Run a backtest
npm run backtest -- --strategy wavetrend-colorflip --days 30

# Optimize parameters
npm run optimize -- --strategy wavetrend-colorflip --sl-range "1:25:1"

# Find best strategy + settings (multi-stage funnel)
npm run find-best -- --symbol BTC-PERP
```

📖 **See [Backtesting Documentation](docs/BACKTESTING.md)** for the complete guide and **[Strategies Documentation](docs/STRATEGIES.md)** for all strategies and CLI arguments.

## Creating Custom Strategies

Create a new strategy by extending `BaseStrategy`:

```typescript
// src/strategies/myStrategy.ts
import { BaseStrategy } from './base.js';
import { StrategyResult, StrategyConfig, OHLCCandle } from '../types/index.js';

export class MyStrategy extends BaseStrategy {
  name = 'mystrategy';
  description = 'My custom trading strategy';
  
  execute(candles: OHLCCandle[], config: StrategyConfig): StrategyResult {
    // Your logic here
    const closes = candles.map(c => c.close);
    
    // Example: Check RSI
    const rsi = this.calculateRSI(closes);
    const lastRSI = rsi[rsi.length - 2];
    
    if (lastRSI < 30) {
      return {
        shouldTrade: true,
        signal: {
          direction: 'long',
          reason: `RSI oversold at ${lastRSI.toFixed(2)}`,
          confidence: 0.8,
        },
        strategyName: this.name,
      };
    }
    
    if (lastRSI > 70) {
      return {
        shouldTrade: true,
        signal: {
          direction: 'short',
          reason: `RSI overbought at ${lastRSI.toFixed(2)}`,
          confidence: 0.8,
        },
        strategyName: this.name,
      };
    }
    
    return { shouldTrade: false, strategyName: this.name };
  }
}
```

Register your strategy in `src/strategies/index.ts`:

```typescript
import { MyStrategy } from './myStrategy.js';

// In registerBuiltInStrategies()
registerStrategy(new MyStrategy());
```

Enable it in `.env`:

```env
ENABLED_STRATEGIES=sma,mystrategy
```

## Project Structure

```
drift-bot/
├── src/
│   ├── api/           # Drift Data API client
│   ├── config/        # Configuration management
│   ├── core/          # Main bot logic
│   ├── database/      # SQLite storage
│   ├── strategies/    # Trading strategies
│   ├── trading/       # Drift SDK client
│   ├── types/         # TypeScript types
│   ├── utils/         # Logging and utilities
│   └── index.ts       # Entry point
├── tests/             # Test files
├── data/              # Database and wallet files
└── logs/              # Log files
```

## API Reference

### Drift Data API

The bot uses Drift's public data API:
- **Base URL**: `https://data.api.drift.trade`
- **Candles**: `GET /market/{symbol}/candles/{resolution}`
- **Playground**: [data.api.drift.trade/playground](https://data.api.drift.trade/playground)

### Drift SDK

Trading functionality uses the official [@drift-labs/sdk](https://www.npmjs.com/package/@drift-labs/sdk):
- [SDK Documentation](https://drift-labs.github.io/protocol-v2/sdk/)
- [Drift Docs](https://docs.drift.trade/sdk-documentation)

## Wallet Setup

### Auto-Generation
If no `PRIVATE_KEY` is set, the bot auto-generates a wallet and saves it to `data/wallet.json`.

### Using Existing Wallet
Set `PRIVATE_KEY` in `.env` with either:
- Base58 encoded private key
- JSON array of bytes: `[1,2,3,...]`

### Funding (Devnet)
```bash
# Get devnet SOL
solana airdrop 2 YOUR_PUBLIC_KEY --url devnet

# For USDC, use devnet faucets or Drift's testnet UI
```

## Security

- Never commit `.env` or wallet files
- Use environment variables in production
- Keep private keys secure
- Test on devnet before mainnet

## Troubleshooting

### "Insufficient collateral"
- Ensure wallet has USDC deposited on Drift
- Reduce `TRADE_SIZE_USDC` or `LEVERAGE`

### "Transaction failed"
- Check SOL balance for fees
- Verify RPC URL is working
- Check market is active

### "No candle data"
- Verify market symbol is correct
- Check API connectivity

## License

MIT

## Disclaimer

**⚠️ USE AT YOUR OWN RISK**

This software is for educational purposes. Trading cryptocurrencies involves significant risk. Never trade with funds you cannot afford to lose. The authors are not responsible for any financial losses.

