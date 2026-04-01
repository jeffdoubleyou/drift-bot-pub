#!/usr/bin/env tsx
/**
 * Utility to convert a Solana private key between formats
 * 
 * Usage:
 *   # From int array to base58
 *   npx tsx scripts/convert-key.ts '[1,2,3,...]'
 *   
 *   # From a JSON file
 *   npx tsx scripts/convert-key.ts ./path/to/keypair.json
 *   
 *   # From the generated wallet file
 *   npx tsx scripts/convert-key.ts ./data/wallet.json
 */

import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import fs from 'fs';

function convertKey(input: string): void {
  let secretKey: Uint8Array;
  
  // Check if input is a file path
  if (fs.existsSync(input)) {
    console.log(`Reading from file: ${input}\n`);
    const fileContent = fs.readFileSync(input, 'utf-8');
    const keyArray = JSON.parse(fileContent);
    secretKey = Uint8Array.from(keyArray);
  } else if (input.startsWith('[')) {
    // Input is a JSON array string
    const keyArray = JSON.parse(input);
    secretKey = Uint8Array.from(keyArray);
  } else {
    // Input is already base58, convert to array
    console.log('Input appears to be base58, converting to array...\n');
    secretKey = bs58.decode(input);
    
    const keypair = Keypair.fromSecretKey(secretKey);
    console.log('Public Key:', keypair.publicKey.toBase58());
    console.log('\nInt Array Format:');
    console.log(JSON.stringify(Array.from(secretKey)));
    return;
  }
  
  // Convert to base58
  const base58Key = bs58.encode(secretKey);
  const keypair = Keypair.fromSecretKey(secretKey);
  
  console.log('Public Key:', keypair.publicKey.toBase58());
  console.log('\nBase58 Format (for PRIVATE_KEY env var):');
  console.log(base58Key);
  console.log('\nInt Array Format:');
  console.log(JSON.stringify(Array.from(secretKey)));
}

// Get input from command line
const input = process.argv[2];

if (!input) {
  console.log(`
Solana Private Key Converter

Usage:
  npx tsx scripts/convert-key.ts <input>

Examples:
  # Convert int array to base58
  npx tsx scripts/convert-key.ts '[1,2,3,4,...]'
  
  # Convert from JSON file
  npx tsx scripts/convert-key.ts ./data/wallet.json
  
  # Convert base58 to int array
  npx tsx scripts/convert-key.ts 'base58string...'
`);
  process.exit(1);
}

try {
  convertKey(input);
} catch (error) {
  console.error('Error:', error instanceof Error ? error.message : error);
  process.exit(1);
}

