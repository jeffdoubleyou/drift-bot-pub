#!/usr/bin/env tsx
/**
 * Fetches all RPC node endpoints from Solana cluster and tests connectivity
 * 
 * Usage: 
 *   npx tsx scripts/get-rpc-nodes.ts          # Test with 250ms timeout
 *   npx tsx scripts/get-rpc-nodes.ts --all    # List all without testing
 */

interface ClusterNode {
  pubkey: string;
  gossip: string | null;
  tpu: string | null;
  rpc: string | null;
  version: string | null;
  featureSet: number | null;
  shredVersion: number;
}

interface RpcResponse {
  jsonrpc: string;
  result: ClusterNode[];
  id: number;
}

const TIMEOUT_MS = 250;
const CONCURRENCY = 50; // Test this many at once

async function testRpcEndpoint(rpcHost: string, fullTest: boolean): Promise<{ url: string; latency: number } | null> {
  const url = `http://${rpcHost}`;
  const start = Date.now();
  
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  
  try {
    // Basic health check
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getHealth',
      }),
      signal: controller.signal,
    });
    
    clearTimeout(timeout);
    
    if (!response.ok) {
      return null;
    }
    
    const latency = Date.now() - start;
    
    // If full test, also check getProgramAccounts support (required by Drift SDK)
    if (fullTest) {
      const controller2 = new AbortController();
      const timeout2 = setTimeout(() => controller2.abort(), 500);
      
      try {
        const testResponse = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getProgramAccounts',
            params: [
              'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', // Token program
              { dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: 165 }] }
            ],
          }),
          signal: controller2.signal,
        });
        
        clearTimeout(timeout2);
        
        const data = await testResponse.json();
        
        // Check if method is supported (not an error)
        if (data.error?.message?.includes('Method not found')) {
          return null;
        }
      } catch {
        clearTimeout(timeout2);
        return null;
      }
    }
    
    return { url, latency };
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

async function testBatch(endpoints: string[], fullTest: boolean): Promise<Array<{ url: string; latency: number }>> {
  const results = await Promise.all(endpoints.map(ep => testRpcEndpoint(ep, fullTest)));
  return results.filter((r): r is { url: string; latency: number } => r !== null);
}

async function getRpcNodes(): Promise<void> {
  const skipTest = process.argv.includes('--all');
  const fullTest = process.argv.includes('--full');
  
  console.error('Fetching cluster nodes...');
  
  const response = await fetch('https://api.mainnet-beta.solana.com', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getClusterNodes',
    }),
  });

  const data = await response.json() as RpcResponse;
  
  // Extract all non-null RPC endpoints
  const rpcEndpoints = data.result
    .map(node => node.rpc)
    .filter((rpc): rpc is string => rpc !== null)
    .sort();

  console.error(`Found ${rpcEndpoints.length} RPC endpoints\n`);

  if (skipTest) {
    // Just list all without testing
    for (const rpc of rpcEndpoints) {
      console.log(`http://${rpc}`);
    }
    return;
  }

  // Test connectivity with timeout
  if (fullTest) {
    console.error(`Testing connectivity + getProgramAccounts support (for Drift SDK)...\n`);
  } else {
    console.error(`Testing connectivity (${TIMEOUT_MS}ms timeout)...`);
    console.error(`Tip: Use --full to also test getProgramAccounts (required for Drift)\n`);
  }
  
  const reachable: Array<{ url: string; latency: number }> = [];
  let tested = 0;
  
  // Process in batches for concurrency
  for (let i = 0; i < rpcEndpoints.length; i += CONCURRENCY) {
    const batch = rpcEndpoints.slice(i, i + CONCURRENCY);
    const results = await testBatch(batch, fullTest);
    reachable.push(...results);
    tested += batch.length;
    process.stderr.write(`\rTested ${tested}/${rpcEndpoints.length} - Found ${reachable.length} reachable`);
  }
  
  console.error('\n');
  
  // Sort by latency
  reachable.sort((a, b) => a.latency - b.latency);
  
  console.error(`✅ ${reachable.length} reachable endpoints (sorted by latency):\n`);
  
  for (const { url, latency } of reachable) {
    console.log(`${latency.toString().padStart(3)}ms  ${url}`);
  }
}

getRpcNodes().catch(console.error);

