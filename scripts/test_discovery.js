#!/usr/bin/env node
/**
 * Standalone test: fetch markets from both exchanges, match them, find arb opportunities.
 * No auth required — uses public market data endpoints only.
 *
 * Usage: node scripts/test_discovery.js
 */

import pmxt from 'pmxtjs';
import { matchOutcomes, loadMatchCache, saveMatchCache } from '../src/matcher.js';
import { findArbitrageOpportunities } from '../src/arbitrage.js';

const THRESHOLD = 0.85;

async function main() {
    console.log('=== Polymarket-Kalshi Market Discovery Test ===\n');

    // Initialize clients without auth (public data only)
    const polymarket = new pmxt.polymarket();
    const kalshi = new pmxt.kalshi();

    // Step 1: Fetch markets
    console.log('[1/4] Fetching markets from both exchanges...');
    const startFetch = Date.now();

    let polyMarkets, kalshiMarkets;
    try {
        [polyMarkets, kalshiMarkets] = await Promise.all([
            polymarket.fetchMarkets({ limit: 5000 }),
            kalshi.fetchMarkets({ limit: 5000 })
        ]);
    } catch (error) {
        console.error('Fetch failed:', error.message);
        console.error('\nTrying smaller batch...');
        try {
            [polyMarkets, kalshiMarkets] = await Promise.all([
                polymarket.fetchMarkets({ limit: 500 }),
                kalshi.fetchMarkets({ limit: 500 })
            ]);
        } catch (e2) {
            console.error('Still failing:', e2.message);
            process.exit(1);
        }
    }

    const fetchMs = Date.now() - startFetch;
    console.log(`  Polymarket: ${polyMarkets.length} markets`);
    console.log(`  Kalshi:     ${kalshiMarkets.length} markets`);
    console.log(`  Fetch time: ${fetchMs}ms\n`);

    // Step 2: Parse outcomes
    console.log('[2/4] Parsing outcomes...');
    const polyOutcomes = parseOutcomes(polyMarkets, 'polymarket');
    const kalshiOutcomes = parseOutcomes(kalshiMarkets, 'kalshi');
    console.log(`  Polymarket: ${polyOutcomes.length} binary markets with prices`);
    console.log(`  Kalshi:     ${kalshiOutcomes.length} binary markets with prices\n`);

    // Show sample titles for debugging
    console.log('  Sample Polymarket titles:');
    polyOutcomes.slice(0, 5).forEach(o => console.log(`    - "${o.title}" (YES: ${o.yesPrice}c, NO: ${o.noPrice}c)`));
    console.log('  Sample Kalshi titles:');
    kalshiOutcomes.slice(0, 5).forEach(o => console.log(`    - "${o.title}" (YES: ${o.yesPrice}c, NO: ${o.noPrice}c)`));
    console.log();

    // Step 3: Match outcomes
    console.log(`[3/4] Matching outcomes (threshold: ${THRESHOLD})...`);
    loadMatchCache('./data/matched_markets.json');
    const startMatch = Date.now();
    const matches = matchOutcomes(polyOutcomes, kalshiOutcomes, THRESHOLD);
    const matchMs = Date.now() - startMatch;
    console.log(`  Found ${matches.length} matched pairs (${matchMs}ms)\n`);

    if (matches.length > 0) {
        console.log('  Matched pairs:');
        matches.forEach((m, i) => {
            console.log(`  ${i + 1}. "${m.polymarket.title}" <-> "${m.kalshi.title}" (${(m.similarity * 100).toFixed(1)}%)`);
            console.log(`     Poly: YES ${m.polymarket.yesPrice}c / NO ${m.polymarket.noPrice}c  |  Kalshi: YES ${m.kalshi.yesPrice}c / NO ${m.kalshi.noPrice}c`);
        });
        console.log();
        saveMatchCache();
    }

    // Step 4: Find arbitrage opportunities
    console.log('[4/4] Scanning for arbitrage opportunities...');
    const opportunities = findArbitrageOpportunities(matches, 0);

    if (opportunities.length === 0) {
        console.log('  No opportunities found (this is normal — real arb edges are rare)\n');
    } else {
        console.log(`  Found ${opportunities.length} opportunities:\n`);
        opportunities.slice(0, 20).forEach((opp, i) => {
            console.log(`  ${i + 1}. ${opp.outcome}`);
            console.log(`     ${opp.description}`);
            console.log(`     Raw profit: ${opp.profit.toFixed(2)}c | Net edge: ${opp.netEdgeCents.toFixed(2)}c | Fees: ${opp.totalFeeCents.toFixed(2)}c`);
            console.log(`     Match confidence: ${(opp.similarity * 100).toFixed(1)}%`);
            console.log();
        });
    }

    // Summary
    console.log('=== Summary ===');
    console.log(`Markets:       ${polyMarkets.length} Poly + ${kalshiMarkets.length} Kalshi`);
    console.log(`Binary:        ${polyOutcomes.length} Poly + ${kalshiOutcomes.length} Kalshi`);
    console.log(`Matched pairs: ${matches.length}`);
    console.log(`Opportunities: ${opportunities.length} (${opportunities.filter(o => o.netEdgeCents > 1.5).length} with net edge > 1.5c)`);
    console.log(`Fetch time:    ${fetchMs}ms`);
    console.log(`Match time:    ${matchMs}ms`);
}

function parseOutcomes(markets, platform) {
    if (!Array.isArray(markets)) return [];
    return markets
        .filter(m => m.outcomes && m.outcomes.length >= 2)
        .map(market => {
            const yesOutcome = market.outcomes.find(o => o.label?.toLowerCase().includes('yes') || o.side === 'yes');
            const noOutcome = market.outcomes.find(o => o.label?.toLowerCase().includes('no') || o.side === 'no');

            const title = market.title || (yesOutcome ? yesOutcome.label : market.outcomes[0].label);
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
        })
        .filter(o => o.yesPrice > 0 && o.noPrice > 0); // skip markets with no pricing
}

main().catch(e => {
    console.error('Fatal:', e);
    process.exit(1);
});
