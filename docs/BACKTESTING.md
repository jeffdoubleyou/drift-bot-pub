# Backtesting Documentation

The drift-bot includes a comprehensive backtesting system that allows you to test trading strategies against historical data stored in your database.

## Table of Contents

- [Quick Start](#quick-start)
- [Backtest Runner](#backtest-runner)
- [Parameter Optimization](#parameter-optimization)
- [Strategies Reference](#strategies-reference)
- [Configuration Options](#configuration-options)
- [Understanding Results](#understanding-results)
- [Best Practices](#best-practices)

---

## Quick Start

### Prerequisites

Before running backtests, you need historical candle data in your database. You can:

1. **Sync historical data** (recommended for backtesting):
   ```bash
   # Sync 30 days (default) for default symbol/timeframe from .env
   npm run sync

   # Sync 90 days for BTC-PERP
   npm run sync -- --symbol BTC-PERP --days 90

   # Sync 60 days of 5-minute candles for ETH-PERP
   npm run sync -- --symbol ETH-PERP --timeframe 5 --days 60
   ```
   Use the same `--timeframe` you plan to backtest with (e.g. `--timeframe 1` for 1m candles).

2. **Run the bot** – it collects data while running, but only a few days (enough for live trading).

### Basic Backtest

```bash
# Run a simple backtest with default settings
npm run backtest

# Test a specific strategy
npm run backtest -- --strategy wavetrend-colorflip --days 30

# Show all trades
npm run backtest -- --strategy sma --days 60 --all-trades
```

### Quick Strategy Discovery

To quickly find the best strategy and settings, use the **find-best** funnel:

```bash
npm run sync -- --symbol BTC-PERP --days 90   # Ensure data first
npm run find-best -- --symbol BTC-PERP
```

This runs 5 stages: quick screen (all strategies, short period) → expand timeframes → longer period → refine filters (HTF, ATR, TP/SL) → final validation. See [STRATEGIES.md](STRATEGIES.md#quick-strategy-discovery) for options.

---

## Backtest Runner

The backtest runner (`npm run backtest`) simulates trading with historical data and provides detailed performance metrics.

### Basic Usage

```bash
npm run backtest [options]
```

### Command Line Options

#### Strategy Options

| Option | Description | Default |
|--------|-------------|---------|
| `--strategy` | Strategy name(s), comma-separated | From `.env` |
| `--symbol` | Trading pair (e.g., BTC-PERP) | From `.env` |
| `--days` | Number of days to backtest | 30 |
| `--timeframe` | Candle timeframe in minutes | From `.env` |

#### Position & Risk Options

| Option | Description | Default |
|--------|-------------|---------|
| `--capital` | Initial capital in USDC | 1000 |
| `--size` | Position size (notional) in USDC | From `.env` |
| `--leverage` | Leverage multiplier | From `.env` |
| `--tp` | Take profit % (of collateral) | From `.env` |
| `--sl` | Stop loss % (of collateral) | From `.env` |
| `--trail-activation` | Trailing stop activation % | From `.env` |
| `--trail-distance` | Trailing stop distance % | From `.env` |
| `--profit-protection-trigger` | Profit protection: trigger when PnL hits this % (0 = disabled) | From `.env` |
| `--profit-protection-floor` | Profit protection: close if PnL drops to this % after trigger | From `.env` |

#### HTF Filter Options

| Option | Description | Default |
|--------|-------------|---------|
| `--htf` | Enable HTF filter | From `.env` |
| `--htf-tf` | HTF timeframe in minutes | 60 |
| `--htf-period` | HTF SMA period | 20 |
| `--htf-filter-on-close` | Apply HTF filter when closing | true |

Entry filters (avoid opening at “bad” times) can be set via `.env` or CLI (e.g. `--filter-atr-enabled true`); see **Entry filters** under Configuration Options.

#### Entry Filter Options

| Option | Description | Default |
|--------|-------------|---------|
| `--filter-atr-enabled` | Enable ATR volatility filter | From `.env` / false |
| `--filter-atr-max-percent` | Skip entry if ATR &gt; this % of price | 3 |
| `--filter-extension-enabled` | Enable extension/chase filter | From `.env` / false |
| `--filter-extension-max-percent` | Skip long/short if price beyond SMA by this % | 2 |

#### Fee Options

| Option | Description | Default |
|--------|-------------|---------|
| `--taker-fee` | Taker fee as decimal (e.g., 0.00033) | 0.0005 |
| `--maker-fee` | Maker fee as decimal (e.g., 0.0002) | 0.0002 |

#### Output Options

| Option | Description | Default |
|--------|-------------|---------|
| `--trades` | Show trade list | false |
| `--all-trades` | Show all trades (equivalent to `--trades --limit 0`) | false |
| `--limit` | Max trades to show | 20 |
| `--verbose` | Show strategy logs during backtest | false |

### Examples

#### Example 1: Basic Backtest

```bash
npm run backtest -- --strategy sma --days 30
```

#### Example 2: Test with Custom Risk Parameters

```bash
npm run backtest -- \
  --strategy wavetrend-colorflip \
  --days 60 \
  --capital 5000 \
  --size 2000 \
  --leverage 20 \
  --tp 25 \
  --sl 5 \
  --taker-fee 0.00033
```

#### Example 3: Test with HTF Filter

```bash
npm run backtest -- \
  --strategy wavetrend-colorflip \
  --htf \
  --htf-tf 60 \
  --htf-period 20 \
  --htf-filter-on-close false
```

#### Example 4: View All Trades

```bash
npm run backtest -- \
  --strategy sma \
  --days 30 \
  --all-trades
```

---

## Parameter Optimization

The optimization script (`npm run optimize`) runs multiple backtests with different parameter combinations to find optimal settings.

### Basic Usage

```bash
npm run optimize [options]
```

### Parameter Range Format

Parameters can be specified in two formats:

#### Range Format: `start:end:step`

Tests all values from `start` to `end` in increments of `step`.

```bash
# Test stop loss from 1% to 25% in steps of 1
--sl-range "1:25:1"

# Test HTF timeframe from 60 to 480 in steps of 60
--htf-tf-range "60:480:60"
```

#### List Format: `value1,value2,value3`

Tests only the specified values.

```bash
# Test only specific timeframes
--timeframe-range "1,5,15,60"
```

### Available Parameters

| Parameter | Range Arg | Description |
|-----------|-----------|-------------|
| Timeframe | `--timeframe-range` | Candle timeframe (minutes) |
| Stop Loss | `--sl-range` | Stop loss % (of collateral) |
| Take Profit | `--tp-range` | Take profit % (of collateral) |
| HTF Timeframe | `--htf-tf-range` | HTF timeframe (minutes) |
| HTF Period | `--htf-period-range` | HTF SMA period |
| Leverage | `--leverage-range` | Leverage multiplier |
| Position Size | `--size-range` | Trade size in USDC (notional) |
| HTF Enabled | `--htf-range` | Tests both true/false |
| Trailing Stop Activation | `--trail-activation-range` | Activation threshold % (e.g., 3% to start trailing) |
| Trailing Stop Distance | `--trail-distance-range` | Trail distance % (e.g., 1% below peak) |
| ATR filter on/off | `--filter-atr-enabled-range` | Tests true/false |
| ATR max % | `--filter-atr-max-percent-range` | Skip if ATR &gt; this % of price (e.g. "1:5:0.5") |
| ATR min % | `--filter-atr-min-percent-range` | Skip if ATR &lt; this % (0 = disabled) |
| ATR period | `--filter-atr-period-range` | ATR lookback period |
| Extension filter on/off | `--filter-extension-enabled-range` | Tests true/false |
| Extension max % | `--filter-extension-max-percent-range` | Skip if price beyond SMA by this % |
| Extension SMA period | `--filter-extension-sma-period-range` | SMA period for extension |
| Volume filter on/off | `--filter-volume-enabled-range` | Tests true/false |
| Volume min avg | `--filter-volume-min-avg-range` | Min average volume |
| Volume lookback | `--filter-volume-lookback-range` | Candles for volume average |

### Optimization Options

| Option | Description | Default |
|--------|-------------|---------|
| `--metric` | Sort by: `netPnlPercent`, `sharpeRatio`, `profitFactor`, `winRate`, `totalTrades` | `netPnlPercent` |
| `--sort` | Sort order: `desc` or `asc` | `desc` |
| `--top` | Show top N results | 20 |
| `--days` | Days to backtest | 30 |
| `--capital` | Initial capital | 1000 |

### Examples

#### Example 1: Optimize Stop Loss

```bash
npm run optimize -- \
  --strategy wavetrend-colorflip \
  --days 30 \
  --sl-range "1:25:1" \
  --top 10
```

This tests stop loss values from 1% to 25% and shows the top 10 configurations.

#### Example 2: Multi-Parameter Optimization

```bash
npm run optimize -- \
  --strategy wavetrend-colorflip \
  --days 60 \
  --timeframe-range "1,5,15,60" \
  --sl-range "1:25:1" \
  --tp-range "10:50:5" \
  --htf-tf-range "60:480:60" \
  --metric sharpeRatio \
  --top 20
```

This tests:
- 4 timeframes (1, 5, 15, 60 min)
- 25 stop loss values (1% to 25%)
- 9 take profit values (10% to 50% in steps of 5)
- 8 HTF timeframes (60 to 480 in steps of 60)
- **Total: 4 × 25 × 9 × 8 = 7,200 combinations**

#### Example 3: Find Best HTF Settings

```bash
npm run optimize -- \
  --strategy wavetrend-colorflip \
  --days 30 \
  --htf-range \
  --htf-tf-range "60:480:60" \
  --htf-period-range "10,20,30,50" \
  --metric profitFactor
```

#### Example 4: Optimize Trailing Stop Settings

```bash
npm run optimize -- \
  --strategy wavetrend-colorflip \
  --days 60 \
  --trail-activation-range "1:10:1" \
  --trail-distance-range "0.5:3:0.5" \
  --metric sharpeRatio \
  --top 10
```

This tests:
- Trailing stop activation from 1% to 10% in steps of 1%
- Trailing stop distance from 0.5% to 3% in steps of 0.5%
- **Total: 10 × 6 = 60 combinations**

#### Example 5: Optimize by Sharpe Ratio

```bash
npm run optimize -- \
  --strategy sma \
  --days 90 \
  --sl-range "1:10:1" \
  --tp-range "5:30:5" \
  --metric sharpeRatio \
  --top 5
```

#### Example 6: Comprehensive Optimization with Trailing Stops

```bash
npm run optimize -- \
  --strategy wavetrend-colorflip \
  --days 60 \
  --sl-range "1:10:1" \
  --tp-range "10:30:5" \
  --trail-activation-range "2,3,5" \
  --trail-distance-range "0.5,1,1.5,2" \
  --metric netPnlPercent \
  --top 20
```

This tests:
- 10 stop loss values (1% to 10%)
- 5 take profit values (10% to 30% in steps of 5)
- 3 trailing stop activation values (2%, 3%, 5%)
- 4 trailing stop distance values (0.5%, 1%, 1.5%, 2%)
- **Total: 10 × 5 × 3 × 4 = 600 combinations**

#### Example 7: Optimize Entry Filters

```bash
npm run optimize -- \
  --strategy wavetrend-colorflip \
  --days 30 \
  --size 1000 \
  --filter-atr-enabled-range \
  --filter-atr-max-percent-range "1.5:4:0.5" \
  --filter-extension-enabled-range \
  --filter-extension-max-percent-range "0.5:2.5:0.5" \
  --metric netPnlPercent \
  --top 10
```

This tests ATR filter on/off × 6 ATR max % values × extension filter on/off × 5 extension max % values (e.g. 2 × 6 × 2 × 5 = 120 combinations). You can fix one filter and optimize the other, e.g. `--filter-atr-enabled true --filter-atr-max-percent-range "1:5:0.5"`.

### Performance Considerations

⚠️ **Warning**: Large parameter spaces can take a very long time!

- **Small optimization** (100 combinations): ~1-5 minutes
- **Medium optimization** (1,000 combinations): ~10-30 minutes
- **Large optimization** (10,000+ combinations): Hours

**Tips:**
1. Start with small ranges to test
2. Use list format for parameters you know work well
3. Run optimizations overnight for large parameter spaces
4. Focus on 2-3 parameters at a time

---

## Configuration Options

### Environment Variables

You can set default values in your `.env` file:

```bash
# Strategy
ENABLED_STRATEGIES=wavetrend-colorflip

# Trading
SYMBOL=BTC-PERP
TIMEFRAME=1
TRADE_SIZE_USDC=1000
LEVERAGE=20
TAKE_PROFIT_PERCENT=25
STOP_LOSS_PERCENT=5

# HTF Filter
HTF_ENABLED=true
HTF_TIMEFRAME=60
HTF_SMA_PERIOD=20
HTF_FILTER_ON_CLOSE=false

# Profit protection (optional; 0 = disabled)
# Trigger when PnL hits X%, then close if it drops to Y% (prevents profit from turning into loss)
PROFIT_PROTECTION_TRIGGER=0
PROFIT_PROTECTION_FLOOR=0

# Entry filters (optional; all default off)
FILTER_ATR_ENABLED=false
FILTER_ATR_PERIOD=14
FILTER_ATR_MAX_PERCENT=3
FILTER_ATR_MIN_PERCENT=0
FILTER_EXTENSION_ENABLED=false
FILTER_EXTENSION_SMA_PERIOD=20
FILTER_EXTENSION_MAX_PERCENT=2
FILTER_VOLUME_ENABLED=false
FILTER_VOLUME_MIN_AVG=0
FILTER_VOLUME_LOOKBACK=5

# Trailing Stop
TRAILING_STOP_ACTIVATION=3
TRAILING_STOP_DISTANCE=1
```

### Strategy-Specific Config

Some strategies have additional configuration options:

#### Wave Trend Strategies

```bash
WT_CHANNEL_LENGTH=10
WT_AVERAGE_LENGTH=21
WT_OVERSOLD_LEVEL=-60
WT_OVERBOUGHT_LEVEL=60
```

#### Entry filters

Optional filters to avoid opening positions at “bad” times (only applied when opening, not when closing):

| Env var | Description | Default |
|--------|-------------|---------|
| `FILTER_ATR_ENABLED` | Skip when ATR % of price is outside range (high chop or dead market) | false |
| `FILTER_ATR_PERIOD` | ATR period | 14 |
| `FILTER_ATR_MAX_PERCENT` | Skip if ATR(close) &gt; this % | 3 |
| `FILTER_ATR_MIN_PERCENT` | Skip if ATR &lt; this % (0 = disabled) | 0 |
| `FILTER_EXTENSION_ENABLED` | Skip when price too far from SMA (avoid chasing) | false |
| `FILTER_EXTENSION_SMA_PERIOD` | SMA period for extension | 20 |
| `FILTER_EXTENSION_MAX_PERCENT` | Skip long if close &gt; SMA+this %, short if close &lt; SMA−this % | 2 |
| `FILTER_VOLUME_ENABLED` | Skip when recent avg volume too low | false |
| `FILTER_VOLUME_MIN_AVG` | Min average volume over lookback (0 = disabled) | 0 |
| `FILTER_VOLUME_LOOKBACK` | Candles for volume average | 5 |

### Strategies Reference

For a full list of all strategies, their parameters, CLI arguments, and environment variables, see **[STRATEGIES.md](STRATEGIES.md)**.

---

## Understanding Results

### Performance Summary

The backtest report includes:

#### Trade Statistics
- **Total Trades**: Number of completed trades
- **Winning Trades**: Number of profitable trades
- **Losing Trades**: Number of losing trades
- **Win Rate**: Percentage of winning trades

#### PnL Metrics
- **Gross PnL**: Total profit/loss before fees
- **Total Fees**: Total fees paid (entry + exit)
- **Net PnL**: Gross PnL minus fees
- **Final Equity**: Ending capital

#### Risk Metrics
- **Max Drawdown**: Largest peak-to-trough decline
- **Profit Factor**: Gross wins / Gross losses
- **Sharpe Ratio**: Risk-adjusted return measure

#### Trade Statistics
- **Avg Win/Loss**: Average profit/loss per trade
- **Largest Win/Loss**: Best and worst trades
- **Avg Duration**: Average trade duration in minutes
- **Avg Notional**: Average position size

### Interpreting Metrics

#### Net PnL Percent
- **Positive**: Strategy is profitable
- **Negative**: Strategy loses money
- Consider fees when evaluating

#### Sharpe Ratio
- **> 1**: Good risk-adjusted returns
- **> 2**: Excellent risk-adjusted returns
- **< 1**: Poor risk-adjusted returns

#### Profit Factor
- **> 1.5**: Good (wins are 1.5x larger than losses)
- **> 2.0**: Excellent
- **< 1.0**: Losing strategy

#### Win Rate
- **> 50%**: More wins than losses
- **< 50%**: Can still be profitable if avg win > avg loss
- Consider with profit factor

### Exit Reasons

Trades can exit for several reasons:
- **TP**: Take Profit hit
- **SL**: Stop Loss hit (or trailing stop)
- **SIGNAL**: Strategy signal reversal
- **END**: Position still open at end of backtest period

---

## Best Practices

### 1. Data Quality

- Ensure you have enough historical data (at least 100 candles minimum)
- Use data from the same exchange/market you'll trade on
- Consider data gaps and market conditions

### 2. Realistic Parameters

- Use realistic fees (your actual trading fees)
- Don't over-optimize (curve fitting)
- Test with different time periods (walk-forward analysis)

### 3. Risk Management

- Start with conservative position sizes
- Test different stop loss levels
- Consider maximum drawdown

### 4. Validation

- Test on out-of-sample data
- Run multiple time periods
- Compare different market conditions

### 5. Optimization Tips

- Start with 1-2 parameters
- Use reasonable ranges
- Focus on risk-adjusted metrics (Sharpe, not just PnL)
- Avoid overfitting to historical data

### 6. Common Pitfalls

❌ **Over-optimization**: Too many parameters = curve fitting
❌ **Ignoring fees**: Fees can turn profitable strategies unprofitable
❌ **Short time periods**: Need enough data for statistical significance
❌ **Survivorship bias**: Test on different market conditions
❌ **Ignoring drawdown**: High returns with huge drawdowns = risky

---

## Troubleshooting

### "No candle data found"

**Solution**: Run the bot first to collect data, or sync historical data.

```bash
# The bot automatically collects data when running
npm start
```

### "Not enough candle data"

**Solution**: Reduce the `--days` parameter or collect more historical data.

### Backtest shows unrealistic results

**Check:**
- Fees are set correctly (`--taker-fee`)
- Position sizing is realistic
- Leverage is reasonable
- Stop loss/take profit levels make sense

### Optimization taking too long

**Solutions:**
- Reduce parameter ranges
- Use list format for known good values
- Test fewer parameters at once
- Reduce `--days` for faster iterations

---

## Advanced Usage

### Custom Strategy Testing

You can test any registered strategy:

```bash
# List available strategies
npm run backtest -- --help

# Test multiple strategies
npm run backtest -- --strategy "sma,wavetrend-colorflip"
```

### Exporting Results

Currently, results are displayed in the console. For further analysis, you can:

1. Redirect output to a file:
```bash
npm run backtest -- --strategy sma --all-trades > results.txt
```

2. Use the optimization script to find best parameters, then run detailed backtest:
```bash
# Find best config
npm run optimize -- --strategy sma --sl-range "1:10:1" --top 1

# Run detailed backtest with best config
npm run backtest -- --strategy sma --sl 5 --all-trades
```

---

## Examples

### Complete Workflow

```bash
# 1. Collect data (run bot for a while)
npm start

# 2. Quick test
npm run backtest -- --strategy wavetrend-colorflip --days 7

# 3. Optimize parameters
npm run optimize -- \
  --strategy wavetrend-colorflip \
  --days 30 \
  --sl-range "1:10:1" \
  --tp-range "10:30:5" \
  --top 10

# 4. Detailed backtest with best config
npm run backtest -- \
  --strategy wavetrend-colorflip \
  --days 60 \
  --sl 5 \
  --tp 20 \
  --all-trades
```

---

## Support

For issues or questions:
1. Check this documentation
2. Review the code comments
3. Test with smaller parameter ranges first
4. Verify your data is correct

Happy backtesting! 📊

