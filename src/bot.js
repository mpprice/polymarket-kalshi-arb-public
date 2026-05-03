import pmxt from 'pmxtjs';
import { matchOutcomes, loadMatchCache } from './matcher.js';
import { findArbitrageOpportunities, getBestOpportunity } from './arbitrage.js';
import { RiskManager } from './risk_manager.js';
import { PositionTracker } from './position_tracker.js';
import { Rebalancer } from './rebalancer.js';
import { createLogger } from './logger.js';

export class ArbitrageBot {
    constructor(config) {
        this.config = config;
        this.polymarket = new pmxt.polymarket({ privateKey: config.polymarketPrivateKey });
        this.kalshi = new pmxt.kalshi({ apiKey: config.kalshiApiKey, apiSecret: config.kalshiApiSecret });

        this.logger = createLogger(config.logLevel || 'info', config.dataDir || './data');
        this.riskManager = new RiskManager(config);
        this.positionTracker = new PositionTracker(config.dataDir || './data');
        this.rebalancer = new Rebalancer(config, this.logger);

        // Load match cache
        loadMatchCache(config.matchedMarketsPath);

        // State shared with dashboard
        this.lastScanResult = null;
        this.scanCount = 0;
        this.startTime = null;

        // Reconstruct exposure from open positions
        for (const pos of this.positionTracker.getOpenPositions()) {
            this.riskManager.addPosition(pos.quantityUsd / 2, pos.quantityUsd / 2);
        }
    }

    extractMarketId(url, platform) {
        if (platform === 'polymarket') {
            const match = url.match(/event\/([^/?]+)/);
            return match ? match[1] : null;
        } else {
            const parts = url.split('/');
            return parts[parts.length - 1].toUpperCase();
        }
    }

    async fetchMarkets() {
        if (this.config.autoDiscover) {
            return this.fetchAllMarkets();
        }
        return this.fetchSinglePair();
    }

    async fetchSinglePair() {
        const polymarketId = this.extractMarketId(this.config.polymarketUrl, 'polymarket');
        const kalshiId = this.extractMarketId(this.config.kalshiUrl, 'kalshi');

        const [polymarketMarkets, kalshiMarkets] = await Promise.all([
            this.polymarket.getMarketsBySlug(polymarketId),
            this.kalshi.getMarketsBySlug(kalshiId)
        ]);

        return { polymarketMarkets, kalshiMarkets };
    }

    async fetchAllMarkets() {
        // pmxt uses fetchMarkets() for bulk discovery (public, no auth needed)
        try {
            const [polymarketMarkets, kalshiMarkets] = await Promise.all([
                this.polymarket.fetchMarkets({ limit: 5000 }),
                this.kalshi.fetchMarkets({ limit: 5000 })
            ]);
            return {
                polymarketMarkets: Array.isArray(polymarketMarkets) ? polymarketMarkets : [],
                kalshiMarkets: Array.isArray(kalshiMarkets) ? kalshiMarkets : [],
            };
        } catch (error) {
            this.logger.warn(`[DISCOVERY] Multi-market fetch failed: ${error.message}. Falling back to single pair.`);
            return this.fetchSinglePair();
        }
    }

    parseOutcomes(markets, platform) {
        if (!Array.isArray(markets)) return [];
        return markets
            .filter(m => m.outcomes && m.outcomes.length >= 2)
            .map(market => {
                const yesOutcome = market.outcomes.find(o => o.label?.toLowerCase().includes('yes') || o.side === 'yes');
                const noOutcome = market.outcomes.find(o => o.label?.toLowerCase().includes('no') || o.side === 'no');

                const title = yesOutcome ? yesOutcome.label : market.outcomes[0].label;
                const yesId = yesOutcome ? yesOutcome.id : market.outcomes[0].id;
                const noId = noOutcome ? noOutcome.id : market.outcomes[1].id;

                const yesPrice = yesOutcome
                    ? Number((yesOutcome.price * 100).toFixed(2))
                    : Number((market.outcomes[0].price * 100).toFixed(2));

                const noPrice = noOutcome
                    ? Number((noOutcome.price * 100).toFixed(2))
                    : Number((market.outcomes[1].price * 100).toFixed(2));

                return {
                    title,
                    marketId: market.id,
                    yesId,
                    noId,
                    yesPrice,
                    noPrice,
                    platform,
                    volume: market.volume || 0,
                    endDate: market.endDate || market.close_time || null,
                };
            });
    }

    async executeTrade(platform, marketId, outcomeId, side, contracts) {
        if (this.config.dryRun) {
            this.logger.info(`[DRY RUN] ${platform} ${side.toUpperCase()} ${contracts} contracts on ${marketId} (Outcome: ${outcomeId})`);
            return { success: true, orderId: 'dry-run-' + Date.now(), fillPrice: null };
        }

        const client = platform === 'polymarket' ? this.polymarket : this.kalshi;
        try {
            const order = await client.createOrder({
                marketId,
                outcomeId,
                side: side.toLowerCase(),
                amount: contracts,
                type: 'market'
            });
            return { success: true, orderId: order.id, fillPrice: order.avgPrice || null };
        } catch (error) {
            this.logger.error(`[EXEC ERROR] ${platform}: ${error.message}`);
            return { success: false, error: error.message };
        }
    }

    async executeArbitrage(opportunity) {
        const polyPrice = opportunity.polymarketSide === 'YES' ? opportunity.polymarketOutcome.yesPrice : opportunity.polymarketOutcome.noPrice;
        const kalshiPrice = opportunity.kalshiSide === 'YES' ? opportunity.kalshiOutcome.yesPrice : opportunity.kalshiOutcome.noPrice;

        // Check with risk manager
        const riskCheck = this.riskManager.checkNewPosition(opportunity.netEdgeCents, polyPrice, kalshiPrice);
        if (!riskCheck.allowed) {
            this.logger.info(`[RISK BLOCKED] ${opportunity.outcome}: ${riskCheck.reason}`);
            return false;
        }

        // Check for duplicate positions
        if (this.positionTracker.hasOpenPair(
            opportunity.polymarketOutcome.marketId,
            opportunity.kalshiOutcome.marketId
        )) {
            this.logger.info(`[SKIP] Already have open position on ${opportunity.outcome}`);
            return false;
        }

        // Check days to resolution
        if (this.config.maxDaysToResolution) {
            const endDate = opportunity.polymarketOutcome.endDate || opportunity.kalshiOutcome.endDate;
            if (endDate) {
                const daysToRes = (new Date(endDate) - new Date()) / (1000 * 60 * 60 * 24);
                if (daysToRes > this.config.maxDaysToResolution) {
                    this.logger.info(`[SKIP] ${opportunity.outcome}: ${daysToRes.toFixed(0)}d to resolution > max ${this.config.maxDaysToResolution}d`);
                    return false;
                }
            }
        }

        const sizeUsd = riskCheck.sizeUsd;
        this.logger.info(`[EXECUTE] ${opportunity.outcome}: ${opportunity.description} | Net edge: ${opportunity.netEdgeCents.toFixed(2)}c | Size: $${sizeUsd.toFixed(2)}`);

        // Calculate contracts
        const polyContracts = Math.floor((sizeUsd * 100) / (polyPrice || 1));
        const kalshiContracts = Math.floor((sizeUsd * 100) / (kalshiPrice || 1));
        const contracts = Math.min(polyContracts, kalshiContracts); // match quantities

        if (contracts < 1) {
            this.logger.info(`[SKIP] Contract count < 1 at this size`);
            return false;
        }

        const polyOutcomeId = opportunity.polymarketSide === 'YES' ? opportunity.polymarketOutcome.yesId : opportunity.polymarketOutcome.noId;
        const kalshiOutcomeId = opportunity.kalshiSide === 'YES' ? opportunity.kalshiOutcome.yesId : opportunity.kalshiOutcome.noId;

        // Execute less-liquid exchange first (Kalshi), abort if no fill
        const kalshiTrade = await this.executeTrade('kalshi', opportunity.kalshiOutcome.marketId, kalshiOutcomeId, 'buy', contracts);

        if (!kalshiTrade.success) {
            this.logger.error(`[ABORT] Kalshi leg failed, not opening Polymarket leg`);
            return false;
        }

        const polyTrade = await this.executeTrade('polymarket', opportunity.polymarketOutcome.marketId, polyOutcomeId, 'buy', contracts);

        if (!polyTrade.success) {
            // Leg 1 filled but leg 2 failed — attempt to unwind Kalshi
            this.logger.error(`[UNWIND] Polymarket leg failed, selling Kalshi position`);
            await this.executeTrade('kalshi', opportunity.kalshiOutcome.marketId, kalshiOutcomeId, 'sell', contracts);
            return false;
        }

        // Both legs filled — record position
        const polyUsd = (contracts * polyPrice) / 100;
        const kalshiUsd = (contracts * kalshiPrice) / 100;

        const posId = this.positionTracker.openPosition({
            polyToken: opportunity.polymarketOutcome.marketId,
            kalshiTicker: opportunity.kalshiOutcome.marketId,
            outcome: opportunity.outcome,
            polySide: opportunity.polymarketSide,
            kalshiSide: opportunity.kalshiSide,
            polyFillPrice: polyPrice,
            kalshiFillPrice: kalshiPrice,
            quantityUsd: polyUsd + kalshiUsd,
            netCostCents: opportunity.totalCost,
            netEdgeCents: opportunity.netEdgeCents,
        });

        // Log both legs to journal
        this.positionTracker.logJournal('BUY', posId, 'kalshi', opportunity.kalshiSide, kalshiPrice, kalshiTrade.fillPrice || kalshiPrice, contracts, kalshiTrade.orderId);
        this.positionTracker.logJournal('BUY', posId, 'polymarket', opportunity.polymarketSide, polyPrice, polyTrade.fillPrice || polyPrice, contracts, polyTrade.orderId);

        this.riskManager.addPosition(polyUsd, kalshiUsd);
        this.rebalancer.updateAfterTrade('polymarket', polyUsd);
        this.rebalancer.updateAfterTrade('kalshi', kalshiUsd);

        this.logger.info(`[FILLED] Position #${posId}: ${contracts} contracts, cost $${(polyUsd + kalshiUsd).toFixed(2)}`);
        return true;
    }

    async poll() {
        try {
            this.scanCount++;
            const scanStart = Date.now();

            const { polymarketMarkets, kalshiMarkets } = await this.fetchMarkets();
            const polymarketOutcomes = this.parseOutcomes(polymarketMarkets, 'polymarket');
            const kalshiOutcomes = this.parseOutcomes(kalshiMarkets, 'kalshi');

            this.logger.info(`[SCAN #${this.scanCount}] Poly: ${polymarketOutcomes.length} markets | Kalshi: ${kalshiOutcomes.length} markets`);

            const matches = matchOutcomes(polymarketOutcomes, kalshiOutcomes, this.config.matchingThreshold);
            const allOpportunities = findArbitrageOpportunities(matches, this.config.minProfitCents)
                .filter(opp => {
                    const polyYes = opp.polymarketOutcome.yesPrice;
                    const polyNo = opp.polymarketOutcome.noPrice;
                    const kalshiYes = opp.kalshiOutcome.yesPrice;
                    const kalshiNo = opp.kalshiOutcome.noPrice;
                    return polyYes > this.config.minPriceThreshold &&
                        polyNo > this.config.minPriceThreshold &&
                        kalshiYes > this.config.minPriceThreshold &&
                        kalshiNo > this.config.minPriceThreshold;
                })
                .map(opp => ({
                    ...opp,
                    totalVolume: (opp.polymarketOutcome.volume || 0) + (opp.kalshiOutcome.volume || 0)
                }))
                .sort((a, b) => b.netEdgeCents - a.netEdgeCents);

            const topOpportunities = allOpportunities.slice(0, this.config.topNOpportunities);

            // Store scan result for dashboard
            this.lastScanResult = {
                timestamp: new Date().toISOString(),
                scanDurationMs: Date.now() - scanStart,
                matchedPairs: matches.length,
                opportunities: topOpportunities,
                exposure: this.riskManager.getExposure(),
                openPositions: this.positionTracker.getOpenPositions(),
                summary: this.positionTracker.getSummary(),
                capitalStatus: this.rebalancer.getStatus(),
            };

            // Console output
            const exposure = this.riskManager.getExposure();
            this.logger.info(`[MATCHED] ${matches.length} pairs | [OPPS] ${allOpportunities.length} with positive net edge | [EXPOSURE] $${exposure.total.toFixed(0)}/${this.config.maxTotalExposure}`);

            if (topOpportunities.length > 0) {
                this.logger.info(`[TOP OPPORTUNITIES]`);
                topOpportunities.forEach((opp, i) => {
                    console.log(`  ${i + 1}. ${opp.outcome}: ${opp.description} | Net: ${opp.netEdgeCents.toFixed(2)}c (raw ${opp.profit.toFixed(2)}c - fees ${opp.totalFeeCents.toFixed(2)}c) | Vol: $${(opp.totalVolume || 0).toLocaleString()}`);
                });
            }

            // Execute best opportunity if available
            if (topOpportunities.length > 0) {
                const best = topOpportunities[0];
                if (best.netEdgeCents >= this.config.minNetEdgeCents) {
                    await this.executeArbitrage(best);
                }
            }

            // Check rebalancer alerts
            this.rebalancer.checkAlerts();

        } catch (error) {
            this.logger.error(`[POLL ERROR] ${error.message}`);
            this.logger.error(error.stack);
        }
    }

    async start() {
        this.startTime = new Date();
        this.logger.info(`[BOT STARTED] Poll: ${this.config.pollIntervalSeconds}s | Min net edge: ${this.config.minNetEdgeCents}c | Mode: ${this.config.tradingMode} | Dry run: ${this.config.dryRun ? 'YES' : 'NO'} | Auto-discover: ${this.config.autoDiscover ? 'YES' : 'NO'}`);

        const summary = this.positionTracker.getSummary();
        if (summary.openCount > 0) {
            this.logger.info(`[RESUME] ${summary.openCount} open positions, $${summary.openExposureUsd.toFixed(2)} exposure`);
        }

        await this.poll();
        this.pollInterval = setInterval(async () => {
            await this.poll();
        }, this.config.pollIntervalSeconds * 1000);
    }

    stop() {
        if (this.pollInterval) clearInterval(this.pollInterval);
        this.logger.info('[BOT STOPPED]');
    }

    // Expose state for dashboard
    getState() {
        return {
            running: !!this.pollInterval,
            startTime: this.startTime,
            scanCount: this.scanCount,
            config: {
                dryRun: this.config.dryRun,
                tradingMode: this.config.tradingMode,
                autoDiscover: this.config.autoDiscover,
                pollIntervalSeconds: this.config.pollIntervalSeconds,
                minNetEdgeCents: this.config.minNetEdgeCents,
                maxTotalExposure: this.config.maxTotalExposure,
                maxPairExposure: this.config.maxPairExposure,
            },
            lastScan: this.lastScanResult,
        };
    }
}
