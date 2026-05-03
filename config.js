// Configuration for the arbitrage bot
export const config = {
  // Market discovery
  autoDiscover: true,           // Scan all overlapping markets (not just one pair)
  matchingThreshold: 0.85,      // Fuzzy match threshold (higher = stricter, less false positives)

  // Legacy single-pair config (used when autoDiscover: false)
  polymarketUrl: 'https://polymarket.com/event/who-will-trump-nominate-as-fed-chair',
  kalshiUrl: 'https://kalshi.com/markets/kxfedchairnom/fed-chair-nominee/kxfedchairnom-29',

  // Risk limits
  maxPairExposure: 50,          // $50 max per arb pair
  maxTotalExposure: 1000,       // $1000 across all pairs
  maxPerExchange: 600,          // Don't over-concentrate on one exchange
  minNetEdgeCents: 1.5,         // Minimum net edge after fees (cents)
  maxDaysToResolution: 14,      // Avoid long capital lock-up

  // Execution
  pollIntervalSeconds: 30,
  tradingMode: 'SIZED',         // 'SIZED' (Kelly), 'YOLO' (all-in), 'CONSERVATIVE' (fixed)
  tradeAmountCents: 100,        // For CONSERVATIVE mode
  dryRun: true,

  // Fee model
  polySpreadEstimateCents: 0.5,
  polyGasCents: 1.0,

  // Minimum profit margin in cents (raw, before fees — used for initial filtering)
  minProfitCents: 0.001,

  // Minimum price threshold — skip extreme markets
  minPriceThreshold: 2,

  // Number of top opportunities to show in console
  topNOpportunities: 10,

  // Rebalancer
  rebalanceAlertThreshold: 0.3, // Alert when exchange drops below 30% of capital

  // Matched market cache
  matchedMarketsPath: './data/matched_markets.json',

  // API credentials (set via environment variables)
  polymarketPrivateKey: process.env.POLYMARKET_PRIVATE_KEY,
  kalshiApiKey: process.env.KALSHI_API_KEY,
  kalshiApiSecret: process.env.KALSHI_API_SECRET,

  // Dashboard
  dashboardPort: 8060,

  // Logging
  logLevel: 'info',
  dataDir: './data',
};
