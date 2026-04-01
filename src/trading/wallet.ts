import { Keypair } from '@solana/web3.js';
import fs from 'fs';
import { WALLET_PATH } from '../config/index.js';
import { logger } from '../utils/logger.js';
import bs58 from 'bs58';

/**
 * Load or generate a Solana keypair
 */
export function loadOrCreateWallet(privateKey?: string): Keypair {
  // If private key is provided, use it
  if (privateKey) {
    logger.info('Loading wallet from provided private key');
    try {
      // Try base58 format first
      const decoded = bs58.decode(privateKey);
      return Keypair.fromSecretKey(decoded);
    } catch {
      // Try JSON array format
      try {
        const secretKey = JSON.parse(privateKey);
        return Keypair.fromSecretKey(Uint8Array.from(secretKey));
      } catch {
        throw new Error('Invalid private key format. Use base58 string or JSON array.');
      }
    }
  }
  
  // Try to load from file
  if (fs.existsSync(WALLET_PATH)) {
    logger.info(`Loading wallet from ${WALLET_PATH}`);
    const walletData = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf-8'));
    return Keypair.fromSecretKey(Uint8Array.from(walletData));
  }
  
  // Generate new wallet
  logger.info('Generating new wallet...');
  const keypair = Keypair.generate();
  
  // Save to file
  fs.writeFileSync(
    WALLET_PATH,
    JSON.stringify(Array.from(keypair.secretKey)),
    { mode: 0o600 } // Secure file permissions
  );
  
  logger.info(`New wallet generated and saved to ${WALLET_PATH}`);
  logger.info(`Public Key: ${keypair.publicKey.toBase58()}`);
  logger.warn('IMPORTANT: Fund this wallet with SOL and USDC before trading!');
  
  return keypair;
}

/**
 * Get wallet public key string
 */
export function getPublicKeyString(keypair: Keypair): string {
  return keypair.publicKey.toBase58();
}

