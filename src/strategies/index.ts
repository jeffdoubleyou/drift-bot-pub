import { Strategy } from '../types/index.js';
import { SMAStrategy } from './sma.js';
import { WaveTrendColorFlipStrategy } from './waveTrendColorFlip.js';
import { WaveTrendZeroCrossStrategy } from './waveTrendZeroCross.js';
import { RSIMeanReversionStrategy } from './rsiMeanReversion.js';
import { EMACrossoverStrategy } from './emaCrossover.js';
import { MACDCrossoverStrategy } from './macdCrossover.js';
import { BollingerBounceStrategy } from './bollingerBounce.js';
import { ATRBreakoutStrategy } from './atrBreakout.js';
import { EMARsiConfluenceStrategy } from './emaRsiConfluence.js';
import { logger } from '../utils/logger.js';

// Registry of available strategies
const strategyRegistry: Map<string, Strategy> = new Map();

// Register built-in strategies
function registerBuiltInStrategies(): void {
  registerStrategy(new SMAStrategy());
  registerStrategy(new WaveTrendColorFlipStrategy());
  registerStrategy(new WaveTrendZeroCrossStrategy());
  registerStrategy(new RSIMeanReversionStrategy());
  registerStrategy(new EMACrossoverStrategy());
  registerStrategy(new MACDCrossoverStrategy());
  registerStrategy(new BollingerBounceStrategy());
  registerStrategy(new ATRBreakoutStrategy());
  registerStrategy(new EMARsiConfluenceStrategy());
}

/**
 * Register a new strategy
 */
export function registerStrategy(strategy: Strategy): void {
  strategyRegistry.set(strategy.name.toLowerCase(), strategy);
  logger.debug(`Registered strategy: ${strategy.name}`);
}

/**
 * Get a strategy by name
 */
export function getStrategy(name: string): Strategy | undefined {
  return strategyRegistry.get(name.toLowerCase());
}

/**
 * Get multiple strategies by name
 */
export function getStrategies(names: string[]): Strategy[] {
  const strategies: Strategy[] = [];
  
  for (const name of names) {
    const strategy = getStrategy(name);
    if (strategy) {
      strategies.push(strategy);
    } else {
      logger.warn(`Strategy not found: ${name}`);
    }
  }
  
  return strategies;
}

/**
 * Get all available strategy names
 */
export function getAvailableStrategies(): string[] {
  return Array.from(strategyRegistry.keys());
}

/**
 * List all strategies with their descriptions
 */
export function listStrategies(): Array<{ name: string; description: string }> {
  return Array.from(strategyRegistry.values()).map(s => ({
    name: s.name,
    description: s.description,
  }));
}

// Initialize built-in strategies
registerBuiltInStrategies();

// Export strategy classes for direct use
export { SMAStrategy } from './sma.js';
export { WaveTrendColorFlipStrategy } from './waveTrendColorFlip.js';
export { WaveTrendZeroCrossStrategy } from './waveTrendZeroCross.js';
export { RSIMeanReversionStrategy } from './rsiMeanReversion.js';
export { EMACrossoverStrategy } from './emaCrossover.js';
export { MACDCrossoverStrategy } from './macdCrossover.js';
export { BollingerBounceStrategy } from './bollingerBounce.js';
export { ATRBreakoutStrategy } from './atrBreakout.js';
export { EMARsiConfluenceStrategy } from './emaRsiConfluence.js';
export { BaseStrategy } from './base.js';

