#!/usr/bin/env node
/**
 * Verify top arb edges with actual bid/ask data.
 */
import { readFileSync } from 'fs';
import pmxt from 'pmxtjs';

const pairs = JSON.parse(readFileSync('data/confirmed_pairs.json', 'utf8'));

console.log('=== EDGE VERIFICATION WITH ACTUAL BID/ASK ===\n');

for (const p of pairs.filter(x => x.bestNetEdge > 0)) {
    console.log(`--- ${p.polyTitle.slice(0, 80)} ---`);
    console.log(`Claimed: Raw ${p.bestRawEdge.toFixed(1)}c | Net ${p.bestNetEdge.toFixed(1)}c`);
    console.log(`Stored prices: Poly YES:${p.polyYes}c NO:${p.polyNo}c | Kalshi YES:${p.kalshiYes}c NO:${p.kalshiNo}c`);
    console.log();

    // Fetch Kalshi actual bid/ask
    try {
        const resp = await fetch(`https://api.elections.kalshi.com/trade-api/v2/markets/${p.kalshiMarketId}`);
        const data = await resp.json();
        const m = data.market;
        if (m) {
            console.log('  KALSHI LIVE:');
            console.log(`    Title: ${m.title}`);
            console.log(`    Outcome: ${m.yes_sub_title}`);
            console.log(`    Last price: ${m.last_price}c`);
            console.log(`    YES bid: ${m.yes_bid}c | YES ask: ${m.yes_ask}c`);
            console.log(`    NO bid: ${(100 - m.yes_ask)}c | NO ask: ${(100 - m.yes_bid)}c`);
            console.log(`    Spread: ${m.yes_ask - m.yes_bid}c`);
            console.log(`    Volume: ${m.volume} | OI: ${m.open_interest}`);
            console.log(`    Status: ${m.status}`);

            // Real executable prices
            const kalshiNoBuyPrice = 100 - m.yes_bid; // To buy NO, you sell YES at bid
            const kalshiYesBuyPrice = m.yes_ask;       // To buy YES, you buy at ask
            console.log(`    Executable NO price (buy): ${kalshiNoBuyPrice}c`);
            console.log(`    Executable YES price (buy): ${kalshiYesBuyPrice}c`);
        } else {
            console.log('  KALSHI: Market not found');
        }
    } catch (e) {
        console.log(`  KALSHI error: ${e.message}`);
    }

    // Fetch Polymarket orderbook
    try {
        const poly = new pmxt.polymarket();
        // Try to get orderbook for this market
        const ob = await poly.fetchOrderBook(p.polyMarketId);
        if (ob) {
            console.log('  POLYMARKET ORDERBOOK:');
            console.log(`    Bids: ${JSON.stringify(ob.bids?.slice(0, 3))}`);
            console.log(`    Asks: ${JSON.stringify(ob.asks?.slice(0, 3))}`);
        }
    } catch (e) {
        console.log(`  POLY orderbook: ${e.message?.slice(0, 80)}`);
    }

    console.log();
}
