#!/usr/bin/env tsx
/**
 * RPC Round-Robin Reverse Proxy
 * 
 * A load-balancing proxy server for Solana RPC endpoints that:
 * - Discovers top N fastest RPC endpoints from the Solana cluster
 * - Round-robins requests across healthy endpoints
 * - Monitors endpoint health and removes failing nodes
 * - Periodically refreshes the endpoint list
 * 
 * Usage:
 *   npm run rpc-proxy                    # Start proxy on port 8899
 *   npm run rpc-proxy -- --port 3000     # Custom port
 *   npm run rpc-proxy -- --full          # Only use nodes with gPA support
 */

import express, { Request, Response } from 'express';

// Configuration
const CONFIG = {
  port: parseInt(process.env.RPC_PROXY_PORT || '8899'),
  nodeCount: parseInt(process.env.RPC_PROXY_NODE_COUNT || '10'),
  refreshIntervalMs: parseInt(process.env.RPC_PROXY_REFRESH_INTERVAL || '300000'), // 5 minutes
  healthCheckIntervalMs: parseInt(process.env.RPC_PROXY_HEALTH_CHECK_INTERVAL || '30000'), // 30 seconds
  testTimeoutMs: parseInt(process.env.RPC_PROXY_TEST_TIMEOUT || '500'),
  requestTimeoutMs: parseInt(process.env.RPC_PROXY_REQUEST_TIMEOUT || '30000'),
  maxConsecutiveFailures: parseInt(process.env.RPC_PROXY_MAX_FAILURES || '3'),
  requireGpa: process.argv.includes('--full'),
};

// Parse CLI args
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] === '--port' && process.argv[i + 1]) {
    CONFIG.port = parseInt(process.argv[i + 1]);
  }
  if (process.argv[i] === '--nodes' && process.argv[i + 1]) {
    CONFIG.nodeCount = parseInt(process.argv[i + 1]);
  }
}

interface RpcEndpoint {
  url: string;
  latency: number;
  consecutiveFailures: number;
  totalRequests: number;
  totalErrors: number;
  lastError?: string;
  lastChecked: number;
  healthy: boolean;
}

interface ClusterNode {
  pubkey: string;
  gossip: string | null;
  tpu: string | null;
  rpc: string | null;
  version: string | null;
  featureSet: number | null;
  shredVersion: number;
}

// State
let endpoints: RpcEndpoint[] = [];
let currentIndex = 0;
let isRefreshing = false;
let stats = {
  totalRequests: 0,
  totalProxied: 0,
  totalErrors: 0,
  startTime: Date.now(),
};

/**
 * Test an RPC endpoint for connectivity and optionally gPA support
 */
async function testEndpoint(rpcHost: string, requireGpa: boolean): Promise<{ latency: number } | null> {
  const url = rpcHost.startsWith('http') ? rpcHost : `http://${rpcHost}`;
  const start = Date.now();
  
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CONFIG.testTimeoutMs);
  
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
    
    // If gPA required, test getProgramAccounts support
    if (requireGpa) {
      const controller2 = new AbortController();
      const timeout2 = setTimeout(() => controller2.abort(), CONFIG.testTimeoutMs * 2);
      
      try {
        const testResponse = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getProgramAccounts',
            params: [
              'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              { dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: 165 }] }
            ],
          }),
          signal: controller2.signal,
        });
        
        clearTimeout(timeout2);
        
        const data = await testResponse.json() as { error?: { message?: string } };
        
        if (data.error?.message?.includes('Method not found')) {
          return null;
        }
      } catch {
        clearTimeout(timeout2);
        return null;
      }
    }
    
    return { latency };
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

/**
 * Discover RPC endpoints from the Solana cluster
 */
async function discoverEndpoints(): Promise<RpcEndpoint[]> {
  console.log('🔍 Discovering RPC endpoints from cluster...');
  
  try {
    const response = await fetch('https://api.mainnet-beta.solana.com', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getClusterNodes',
      }),
    });

    const data = await response.json() as { result: ClusterNode[] };
    
    const rpcHosts = data.result
      .map(node => node.rpc)
      .filter((rpc): rpc is string => rpc !== null);

    console.log(`📡 Found ${rpcHosts.length} RPC endpoints, testing connectivity...`);

    // Test endpoints in parallel batches
    const BATCH_SIZE = 50;
    const tested: Array<{ url: string; latency: number }> = [];
    
    for (let i = 0; i < rpcHosts.length; i += BATCH_SIZE) {
      const batch = rpcHosts.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map(async (host) => {
          const result = await testEndpoint(host, CONFIG.requireGpa);
          if (result) {
            return { url: `http://${host}`, latency: result.latency };
          }
          return null;
        })
      );
      
      tested.push(...results.filter((r): r is { url: string; latency: number } => r !== null));
      process.stdout.write(`\r   Tested ${Math.min(i + BATCH_SIZE, rpcHosts.length)}/${rpcHosts.length} - Found ${tested.length} healthy`);
    }
    
    console.log('');
    
    // Sort by latency and take top N
    tested.sort((a, b) => a.latency - b.latency);
    const topEndpoints = tested.slice(0, CONFIG.nodeCount);
    
    console.log(`✅ Selected top ${topEndpoints.length} endpoints by latency:`);
    topEndpoints.forEach((ep, i) => {
      console.log(`   ${i + 1}. ${ep.url} (${ep.latency}ms)`);
    });
    
    return topEndpoints.map(ep => ({
      url: ep.url,
      latency: ep.latency,
      consecutiveFailures: 0,
      totalRequests: 0,
      totalErrors: 0,
      lastChecked: Date.now(),
      healthy: true,
    }));
  } catch (error) {
    console.error('❌ Failed to discover endpoints:', error);
    return [];
  }
}

/**
 * Refresh endpoint list (called periodically)
 */
async function refreshEndpoints(): Promise<void> {
  if (isRefreshing) {
    console.log('⏳ Refresh already in progress, skipping...');
    return;
  }
  
  isRefreshing = true;
  console.log('\n🔄 Refreshing endpoint list...');
  
  try {
    const newEndpoints = await discoverEndpoints();
    
    if (newEndpoints.length > 0) {
      // Preserve stats for endpoints that are still in the list
      const oldStats = new Map(endpoints.map(ep => [ep.url, ep]));
      
      endpoints = newEndpoints.map(ep => {
        const old = oldStats.get(ep.url);
        if (old) {
          return {
            ...ep,
            totalRequests: old.totalRequests,
            totalErrors: old.totalErrors,
          };
        }
        return ep;
      });
      
      currentIndex = 0;
      console.log(`✅ Endpoint list refreshed: ${endpoints.length} endpoints active\n`);
    } else {
      console.log('⚠️ No new endpoints found, keeping existing list\n');
    }
  } catch (error) {
    console.error('❌ Error refreshing endpoints:', error);
  } finally {
    isRefreshing = false;
  }
}

/**
 * Health check endpoints (called periodically)
 */
async function healthCheckEndpoints(): Promise<void> {
  const unhealthyEndpoints = endpoints.filter(ep => !ep.healthy);
  
  if (unhealthyEndpoints.length === 0) {
    return;
  }
  
  console.log(`🏥 Health checking ${unhealthyEndpoints.length} unhealthy endpoint(s)...`);
  
  for (const endpoint of unhealthyEndpoints) {
    const result = await testEndpoint(endpoint.url, CONFIG.requireGpa);
    
    if (result) {
      endpoint.healthy = true;
      endpoint.consecutiveFailures = 0;
      endpoint.latency = result.latency;
      endpoint.lastChecked = Date.now();
      console.log(`   ✅ ${endpoint.url} is back online (${result.latency}ms)`);
    } else {
      endpoint.lastChecked = Date.now();
    }
  }
}

/**
 * Get the next healthy endpoint (round-robin)
 */
function getNextEndpoint(): RpcEndpoint | null {
  const healthyEndpoints = endpoints.filter(ep => ep.healthy);
  
  if (healthyEndpoints.length === 0) {
    return null;
  }
  
  // Round-robin through healthy endpoints
  const startIndex = currentIndex;
  do {
    currentIndex = (currentIndex + 1) % endpoints.length;
    if (endpoints[currentIndex].healthy) {
      return endpoints[currentIndex];
    }
  } while (currentIndex !== startIndex);
  
  return healthyEndpoints[0];
}

/**
 * Mark an endpoint as failed
 */
function markEndpointFailed(endpoint: RpcEndpoint, error: string): void {
  endpoint.consecutiveFailures++;
  endpoint.totalErrors++;
  endpoint.lastError = error;
  
  if (endpoint.consecutiveFailures >= CONFIG.maxConsecutiveFailures) {
    endpoint.healthy = false;
    console.log(`❌ Endpoint ${endpoint.url} marked unhealthy after ${endpoint.consecutiveFailures} failures: ${error}`);
  }
}

/**
 * Mark an endpoint as successful
 */
function markEndpointSuccess(endpoint: RpcEndpoint, latency: number): void {
  endpoint.consecutiveFailures = 0;
  endpoint.totalRequests++;
  endpoint.latency = (endpoint.latency + latency) / 2; // Running average
}

/**
 * Proxy a request to an RPC endpoint
 */
async function proxyRequest(req: Request, res: Response): Promise<void> {
  stats.totalRequests++;
  
  const endpoint = getNextEndpoint();
  
  if (!endpoint) {
    stats.totalErrors++;
    res.status(503).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'No healthy RPC endpoints available' },
      id: null,
    });
    return;
  }
  
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
  
  try {
    const response = await fetch(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(req.body),
      signal: controller.signal,
    });
    
    clearTimeout(timeout);
    
    const latency = Date.now() - start;
    markEndpointSuccess(endpoint, latency);
    stats.totalProxied++;
    
    const data = await response.text();
    
    res.status(response.status);
    for (const [key, value] of response.headers.entries()) {
      if (key.toLowerCase() !== 'content-encoding' && key.toLowerCase() !== 'transfer-encoding') {
        res.setHeader(key, value);
      }
    }
    res.send(data);
  } catch (error) {
    clearTimeout(timeout);
    
    const errorMessage = error instanceof Error ? error.message : String(error);
    markEndpointFailed(endpoint, errorMessage);
    stats.totalErrors++;
    
    // Try next endpoint on failure
    const nextEndpoint = getNextEndpoint();
    if (nextEndpoint && nextEndpoint !== endpoint) {
      try {
        const response = await fetch(nextEndpoint.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body),
        });
        
        markEndpointSuccess(nextEndpoint, Date.now() - start);
        stats.totalProxied++;
        
        const data = await response.text();
        res.status(response.status).send(data);
        return;
      } catch {
        markEndpointFailed(nextEndpoint, 'Fallback failed');
      }
    }
    
    res.status(502).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: `Proxy error: ${errorMessage}` },
      id: null,
    });
  }
}

/**
 * Start the proxy server
 */
async function startServer(): Promise<void> {
  console.log('🚀 Starting RPC Round-Robin Proxy\n');
  console.log('Configuration:');
  console.log(`   Port: ${CONFIG.port}`);
  console.log(`   Node count: ${CONFIG.nodeCount}`);
  console.log(`   Refresh interval: ${CONFIG.refreshIntervalMs / 1000}s`);
  console.log(`   Health check interval: ${CONFIG.healthCheckIntervalMs / 1000}s`);
  console.log(`   Require gPA support: ${CONFIG.requireGpa}`);
  console.log('');
  
  // Initial endpoint discovery
  endpoints = await discoverEndpoints();
  
  if (endpoints.length === 0) {
    console.error('❌ No endpoints discovered, exiting');
    process.exit(1);
  }
  
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  
  // Main RPC endpoint
  app.post('/', proxyRequest as any);
  
  // Health/status endpoint
  app.get('/health', ((_req: Request, res: Response) => {
    const healthyCount = endpoints.filter(ep => ep.healthy).length;
    const uptime = Math.floor((Date.now() - stats.startTime) / 1000);
    
    res.json({
      status: healthyCount > 0 ? 'healthy' : 'degraded',
      uptime: `${uptime}s`,
      stats: {
        totalRequests: stats.totalRequests,
        totalProxied: stats.totalProxied,
        totalErrors: stats.totalErrors,
        errorRate: stats.totalRequests > 0 
          ? ((stats.totalErrors / stats.totalRequests) * 100).toFixed(2) + '%'
          : '0%',
      },
      endpoints: {
        total: endpoints.length,
        healthy: healthyCount,
        unhealthy: endpoints.length - healthyCount,
      },
    });
  }) as any);
  
  // Detailed stats endpoint
  app.get('/stats', ((_req: Request, res: Response) => {
    res.json({
      stats,
      endpoints: endpoints.map(ep => ({
        url: ep.url,
        healthy: ep.healthy,
        latency: `${ep.latency}ms`,
        totalRequests: ep.totalRequests,
        totalErrors: ep.totalErrors,
        consecutiveFailures: ep.consecutiveFailures,
        lastError: ep.lastError,
      })),
    });
  }) as any);
  
  // Manual refresh endpoint
  app.post('/refresh', (async (_req: Request, res: Response) => {
    await refreshEndpoints();
    res.json({ message: 'Refresh complete', endpoints: endpoints.length });
  }) as any);
  
  // Schedule periodic tasks
  setInterval(refreshEndpoints, CONFIG.refreshIntervalMs);
  setInterval(healthCheckEndpoints, CONFIG.healthCheckIntervalMs);
  
  app.listen(CONFIG.port, () => {
    console.log(`\n🌐 RPC Proxy listening on http://localhost:${CONFIG.port}`);
    console.log(`   Use http://localhost:${CONFIG.port} as your RPC_URL`);
    console.log(`   GET /health - Service health status`);
    console.log(`   GET /stats  - Detailed endpoint stats`);
    console.log(`   POST /refresh - Force endpoint refresh`);
    console.log('\n📊 Proxy ready to receive requests\n');
  });
}

// Handle shutdown gracefully
process.on('SIGINT', () => {
  console.log('\n\n👋 Shutting down RPC proxy...');
  console.log(`   Total requests: ${stats.totalRequests}`);
  console.log(`   Total proxied: ${stats.totalProxied}`);
  console.log(`   Total errors: ${stats.totalErrors}`);
  process.exit(0);
});

startServer().catch(console.error);

