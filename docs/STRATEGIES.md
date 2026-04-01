# Drift Bot Strategies

This document describes all available trading strategies, their parameters, and the command-line arguments for backtesting and optimization.

## Table of Contents

- [Strategy Overview](#strategy-overview)
- [Strategy Details](#strategy-details)
- [Backtest CLI Arguments](#backtest-cli-arguments)
- [Optimizer CLI Arguments](#optimizer-cli-arguments)
- [Environment Variables](#environment-variables)

---

## Quick Strategy Discovery

Use the **find-best** script to quickly discover the best strategy + settings through a multi-stage funnel:

```bash
npm run find-best -- --symbol BTC-PERP
```

**Stages:**
1. **Quick screen** – All strategies, 7 days, 1m timeframe, default settings
2. **Expand timeframes** – Top strategies × 1m, 5m, 15m
3. **Longer period** – Top combos on 30 days
4. **Refine filters** – HTF, ATR, extension, TP/SL variants on best combos
5. **Final validation** – Best config on 90 days

**Options:**
| Argument | Description | Default |
|----------|-------------|---------|
| `--symbol` | Trading pair | BTC-PERP |
| `--days` | Periods per stage: `7,30,90` | 7, 30, 90 |
| `--top-each` | Top N to advance per stage | 3 |
| `--skip-stage` | Skip stages: `1,2,3,4,5` | none |

**Examples:**
```bash
# Full run
npm run find-best -- --symbol ETH-PERP

# Custom periods
npm run find-best -- --symbol BTC-PERP --days 14,45,120

# Skip filter refinement (faster)
npm run find-best -- --skip-stage 4

# Top 5 per stage
npm run find-best -- --top-each 5
```

Ensure sufficient data: `npm run sync -- --symbol BTC-PERP --days 90` before running.

---

## Strategy Overview

| Strategy | Name (CLI) | Type | Description |
|----------|------------|------|-------------|
| SMA | `sma` | Crossover | Price crosses SMA line |
| Wave Trend Color Flip | `wavetrend-colorflip` | Oscillator | Color flips at overbought/oversold |
| Wave Trend Zero Cross | `wavetrend-zerocross` | Trend | WT1 crosses zero line |
| RSI Mean Reversion | `rsi-meanreversion` | Mean Reversion | RSI oversold bounce / overbought rejection |
| EMA Crossover | `ema-crossover` | Trend | Fast EMA crosses slow EMA |
| MACD Crossover | `macd-crossover` | Momentum | MACD crosses signal line |
| Bollinger Bounce | `bollinger-bounce` | Mean Reversion | Price bounces off bands |
| ATR Breakout | `atr-breakout` | Breakout | Close beyond N-period high/low |
| EMA + RSI Confluence | `ema-rsi-confluence` | Confluence | Price vs EMA + RSI crosses mid |

---

## Strategy Details

### SMA (sma)
**Simple Moving Average crossover.** Generates signals when price crosses the SMA line.

- **Long**: Price crosses above SMA
- **Short**: Price crosses below SMA

| Parameter | Env Variable | Default | Description |
|-----------|--------------|---------|-------------|
| Period | `SMA_PERIOD` | 20 | SMA lookback period |

---

### Wave Trend Color Flip (wavetrend-colorflip)
**Oscillator strategy** using color changes at overbought/oversold levels.

- **Long**: In oversold zone + color flips red → green
- **Short**: In overbought zone + color flips green → red

| Parameter | Config Key | Default | Description |
|-----------|------------|---------|-------------|
| Channel length | `wtChannelLength` | 10 | Wave Trend channel length |
| Average length | `wtAverageLength` | 21 | Wave Trend smoothing period |
| Oversold level | `wtOversoldLevel` | -60 | Level below which is oversold |
| Overbought level | `wtOverboughtLevel` | 60 | Level above which is overbought |

*Note: Wave Trend params use strategy defaults; set via `strategyConfig` if extending the bot.*

---

### Wave Trend Zero Cross (wavetrend-zerocross)
**Trend-following** on Wave Trend zero-line crossings.

- **Long**: WT1 crosses above zero
- **Short**: WT1 crosses below zero

| Parameter | Config Key | Default | Description |
|-----------|------------|---------|-------------|
| Channel length | `wtChannelLength` | 10 | Wave Trend channel length |
| Average length | `wtAverageLength` | 21 | Wave Trend smoothing period |
| Zero line | `wtZeroLine` | 0 | Crossing level |
| Color confirmation | `wtRequireColorConfirmation` | false | Require WT1 &gt; WT2 for long, WT1 &lt; WT2 for short |

---

### RSI Mean Reversion (rsi-meanreversion)
**Mean reversion** on RSI oversold/overbought zones.

- **Long**: RSI &lt; oversold and bouncing (RSI rising or bullish candle)
- **Short**: RSI &gt; overbought and rejecting (RSI falling or bearish candle)

| Parameter | Env Variable | Default | Description |
|-----------|--------------|---------|-------------|
| Period | `RSI_PERIOD` | 14 | RSI lookback period |
| Oversold | `RSI_OVERSOLD` | 30 | Oversold threshold |
| Overbought | `RSI_OVERBOUGHT` | 70 | Overbought threshold |

---

### EMA Crossover (ema-crossover)
**Trend-following** on fast/slow EMA crossovers.

- **Long**: Fast EMA crosses above slow EMA
- **Short**: Fast EMA crosses below slow EMA

| Parameter | Env Variable | Default | Description |
|-----------|--------------|---------|-------------|
| Fast period | `EMA_FAST_PERIOD` | 9 | Fast EMA period |
| Slow period | `EMA_SLOW_PERIOD` | 21 | Slow EMA period |

---

### MACD Crossover (macd-crossover)
**Momentum** strategy using MACD and signal line crossovers.

- **Long**: MACD line crosses above signal line
- **Short**: MACD line crosses below signal line

| Parameter | Env Variable | Default | Description |
|-----------|--------------|---------|-------------|
| Fast | `MACD_FAST` | 12 | Fast EMA period for MACD |
| Slow | `MACD_SLOW` | 26 | Slow EMA period for MACD |
| Signal | `MACD_SIGNAL` | 9 | Signal line period |

---

### Bollinger Bounce (bollinger-bounce)
**Mean reversion** at Bollinger Band extremes.

- **Long**: Price touches lower band and bounces back inside
- **Short**: Price touches upper band and rejects back inside

| Parameter | Env Variable | Default | Description |
|-----------|--------------|---------|-------------|
| Period | `BB_PERIOD` | 20 | Bollinger Band SMA period |
| Std dev | `BB_STD_DEV` | 2 | Standard deviation multiplier |

---

### ATR Breakout (atr-breakout)
**Breakout** strategy with ATR volatility filter.

- **Long**: Close above N-period high and ATR above minimum
- **Short**: Close below N-period low and ATR above minimum

| Parameter | Env Variable | Default | Description |
|-----------|--------------|---------|-------------|
| Lookback | `BREAKOUT_LOOKBACK` | 20 | Period for high/low calculation |
| ATR period | `ATR_BREAKOUT_PERIOD` | 14 | ATR period |
| Min ATR % | `ATR_BREAKOUT_MIN_PERCENT` | 0.3 | Skip if ATR &lt; this % of price (dead market filter) |

---

### EMA + RSI Confluence (ema-rsi-confluence)
**Trend + momentum** confluence.

- **Long**: Price above EMA and RSI crosses above 50
- **Short**: Price below EMA and RSI crosses below 50

| Parameter | Env Variable | Default | Description |
|-----------|--------------|---------|-------------|
| EMA period | `EMA_RSI_EMA_PERIOD` | 20 | EMA period |
| RSI period | `EMA_RSI_RSI_PERIOD` | 14 | RSI period |
| RSI mid | `EMA_RSI_RSI_MID` | 50 | RSI crossing level |

---

## Shared Options (All Strategies)

All strategies support these optional filters:

### Higher Time Frame (HTF) Filter
When enabled, only takes trades aligned with the HTF trend:
- **Long**: Price above HTF SMA
- **Short**: Price below HTF SMA

### Entry Filters
- **ATR filter**: Skip when ATR % of price is outside range (too high or too low)
- **Extension filter**: Skip when price is too far from SMA (avoids chasing)
- **Volume filter**: Skip when recent average volume is below threshold

---

## Backtest CLI Arguments

Run backtests with:

```bash
npm run backtest [options]
```

### Strategy & Data

| Argument | Description | Default |
|----------|-------------|---------|
| `--strategy` | Strategy name(s), comma-separated | From `.env` |
| `--symbol` | Trading pair (e.g. BTC-PERP) | From `.env` |
| `--timeframe` | Candle timeframe in minutes | From `.env` |
| `--days` | Number of days to backtest | 30 |

### Position & Risk

| Argument | Description | Default |
|----------|-------------|---------|
| `--capital` | Initial capital in USDC | 1000 |
| `--size` | Position size (notional) in USDC | From `.env` |
| `--leverage` | Leverage multiplier | From `.env` |
| `--tp` | Take profit % of collateral | From `.env` |
| `--sl` | Stop loss % of collateral | From `.env` |
| `--trail-activation` | Trailing stop activation % | From `.env` |
| `--trail-distance` | Trailing stop distance % below peak | From `.env` |
| `--profit-protection-trigger` | Trigger PnL % (0 = disabled) | From `.env` |
| `--profit-protection-floor` | Floor PnL % after trigger | From `.env` |

### HTF Filter

| Argument | Description | Default |
|----------|-------------|---------|
| `--htf` | Enable HTF filter | From `.env` |
| `--htf-tf` | HTF timeframe in minutes | 60 |
| `--htf-period` | HTF SMA period | 20 |
| `--htf-filter-on-close` | Apply HTF filter when closing | true |

### Entry Filters

| Argument | Description | Default |
|----------|-------------|---------|
| `--filter-atr-enabled` | Enable ATR volatility filter | false |
| `--filter-atr-period` | ATR period | 14 |
| `--filter-atr-max-percent` | Skip if ATR &gt; this % of price | 3 |
| `--filter-atr-min-percent` | Skip if ATR &lt; this % (0 = disabled) | 0 |
| `--filter-extension-enabled` | Enable extension/chase filter | false |
| `--filter-extension-sma-period` | SMA period for extension | 20 |
| `--filter-extension-max-percent` | Skip if price beyond SMA by this % | 2 |
| `--filter-volume-enabled` | Enable volume filter | false |
| `--filter-volume-min-avg` | Min average volume | 0 |
| `--filter-volume-lookback` | Candles for volume average | 5 |

### Fees & Output

| Argument | Description | Default |
|----------|-------------|---------|
| `--taker-fee` | Taker fee as decimal | 0.0005 |
| `--maker-fee` | Maker fee as decimal | 0.0002 |
| `--trades` | Show trade list | false |
| `--all-trades` | Show all trades | false |
| `--limit` | Max trades to show | 20 |
| `--verbose` | Show strategy logs | false |

### Examples

```bash
# Basic backtest
npm run backtest -- --strategy wavetrend-colorflip --days 30

# With HTF and entry filters
npm run backtest -- --strategy ema-crossover --htf --filter-atr-enabled true --days 60

# Custom risk parameters
npm run backtest -- --strategy rsi-meanreversion --tp 25 --sl 5 --trail-activation 5
```

---

## Optimizer CLI Arguments

Run parameter optimization with:

```bash
npm run optimize [options]
```

### Basic Options

| Argument | Description | Default |
|----------|-------------|---------|
| `--strategy` | Strategy to optimize | From `.env` |
| `--symbol` | Trading pair | From `.env` |
| `--days` | Backtest period in days | 30 |
| `--capital` | Initial capital | 1000 |
| `--metric` | Sort metric: `netPnlPercent`, `sharpeRatio`, `profitFactor`, `winRate`, `totalTrades` | netPnlPercent |
| `--sort` | `asc` or `desc` | desc |
| `--top` | Number of top results to show | 20 |

### Parameter Ranges

Use `--param-range` with format `start:end:step` or `val1,val2,val3`:

| Argument | Description | Example |
|----------|-------------|---------|
| `--timeframe-range` | Timeframe values | `1:60:1` |
| `--sl-range` | Stop loss % | `1:25:1` |
| `--tp-range` | Take profit % | `5:50:5` |
| `--leverage-range` | Leverage values | `10,20,50` |
| `--size-range` | Position size values | `25,50,100` |
| `--trail-activation-range` | Trailing activation % | `1:10:1` |
| `--trail-distance-range` | Trailing distance % | `0.5,1,1.5,2` |
| `--htf-tf-range` | HTF timeframe values | `60:480:60` |
| `--htf-period-range` | HTF SMA period | `10,20,50` |
| `--htf-range` | Test HTF on/off | (no value, tests true/false) |
| `--htf-filter-on-close-range` | HTF filter on close | (no value, tests true/false) |

### Entry Filter Ranges

| Argument | Description |
|----------|-------------|
| `--filter-atr-enabled-range` | Test ATR filter on/off |
| `--filter-atr-max-percent-range` | ATR max % range |
| `--filter-atr-min-percent-range` | ATR min % range |
| `--filter-atr-period-range` | ATR period range |
| `--filter-extension-enabled-range` | Test extension filter on/off |
| `--filter-extension-max-percent-range` | Extension max % range |
| `--filter-extension-sma-period-range` | Extension SMA period range |
| `--filter-volume-enabled-range` | Test volume filter on/off |
| `--filter-volume-min-avg-range` | Volume min avg range |
| `--filter-volume-lookback-range` | Volume lookback range |

### Fixed Parameters (Optimizer)

When a param is not in a range, you can fix it with single-value args:

| Argument | Example |
|----------|---------|
| `--timeframe 1` | Fix timeframe at 1 |
| `--sl 5` | Fix stop loss at 5% |
| `--tp 25` | Fix take profit at 25% |
| `--htf-tf 960` | Fix HTF at 960 min |
| `--htf true` | Enable HTF |
| `--filter-atr-enabled true` | Enable ATR filter |

### Examples

```bash
# Optimize stop loss and take profit
npm run optimize -- --strategy wavetrend-colorflip \
  --sl-range "1:25:1" --tp-range "5:50:5" --days 30

# Optimize HTF settings
npm run optimize -- --strategy sma \
  --htf-tf-range "60:480:60" --htf-period-range "10,20,50" \
  --htf-range --days 60

# Optimize entry filters
npm run optimize -- --strategy ema-crossover \
  --filter-atr-enabled-range \
  --filter-atr-max-percent-range "1:5:0.5" \
  --filter-extension-enabled-range
```

---

## Environment Variables

Strategy parameters are loaded from `.env` when not overridden by CLI. Key variables:

### Trading

| Variable | Description | Default |
|----------|-------------|---------|
| `SYMBOL` | Trading pair | BTC-PERP |
| `TIMEFRAME` | Candle timeframe (min) | 1 |
| `ENABLED_STRATEGIES` | Comma-separated strategy names | sma |
| `TRADE_SIZE_USDC` | Position size | 25 |
| `LEVERAGE` | Leverage | 10 |
| `TAKE_PROFIT_PERCENT` | TP % of collateral | 5 |
| `STOP_LOSS_PERCENT` | SL % of collateral | 2 |
| `TRAILING_STOP_ACTIVATION` | Trailing activation % | 3 |
| `TRAILING_STOP_DISTANCE` | Trailing distance % | 1 |
| `PROFIT_PROTECTION_TRIGGER` | Profit protection trigger (0 = off) | 0 |
| `PROFIT_PROTECTION_FLOOR` | Profit protection floor % | 0 |

### HTF Filter

| Variable | Description | Default |
|----------|-------------|---------|
| `HTF_ENABLED` | Enable HTF filter | false |
| `HTF_TIMEFRAME` | HTF timeframe (min) | 60 |
| `HTF_SMA_PERIOD` | HTF SMA period | 20 |
| `HTF_FILTER_ON_CLOSE` | Apply HTF when closing | true |

### Entry Filters

| Variable | Description | Default |
|----------|-------------|---------|
| `FILTER_ATR_ENABLED` | Enable ATR filter | false |
| `FILTER_ATR_PERIOD` | ATR period | 14 |
| `FILTER_ATR_MAX_PERCENT` | Skip if ATR &gt; this % | 3 |
| `FILTER_ATR_MIN_PERCENT` | Skip if ATR &lt; this % (0 = off) | 0 |
| `FILTER_EXTENSION_ENABLED` | Enable extension filter | false |
| `FILTER_EXTENSION_SMA_PERIOD` | Extension SMA period | 20 |
| `FILTER_EXTENSION_MAX_PERCENT` | Skip if price beyond SMA by this % | 2 |
| `FILTER_VOLUME_ENABLED` | Enable volume filter | false |
| `FILTER_VOLUME_MIN_AVG` | Min average volume | 0 |
| `FILTER_VOLUME_LOOKBACK` | Volume lookback candles | 5 |

### Strategy-Specific (per strategy)

| Variable | Strategy | Default |
|----------|----------|---------|
| `SMA_PERIOD` | sma | 20 |
| `RSI_PERIOD` | rsi-meanreversion | 14 |
| `RSI_OVERSOLD` | rsi-meanreversion | 30 |
| `RSI_OVERBOUGHT` | rsi-meanreversion | 70 |
| `EMA_FAST_PERIOD` | ema-crossover | 9 |
| `EMA_SLOW_PERIOD` | ema-crossover | 21 |
| `MACD_FAST` | macd-crossover | 12 |
| `MACD_SLOW` | macd-crossover | 26 |
| `MACD_SIGNAL` | macd-crossover | 9 |
| `BB_PERIOD` | bollinger-bounce | 20 |
| `BB_STD_DEV` | bollinger-bounce | 2 |
| `BREAKOUT_LOOKBACK` | atr-breakout | 20 |
| `ATR_BREAKOUT_PERIOD` | atr-breakout | 14 |
| `ATR_BREAKOUT_MIN_PERCENT` | atr-breakout | 0.3 |
| `EMA_RSI_EMA_PERIOD` | ema-rsi-confluence | 20 |
| `EMA_RSI_RSI_PERIOD` | ema-rsi-confluence | 14 |
| `EMA_RSI_RSI_MID` | ema-rsi-confluence | 50 |
