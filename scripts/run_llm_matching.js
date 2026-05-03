#!/usr/bin/env node
/**
 * Run LLM-assisted matching across all overlapping Polymarket/Kalshi markets.
 *
 * 1. Fetch all markets from both exchanges
 * 2. Pre-filter candidates using keyword overlap (inverted index)
 * 3. Send candidates to Claude Haiku for semantic matching
 * 4. Cache results in data/llm_match_cache.json
 * 5. Report matched pairs and arb opportunities
 *
 * Usage: node scripts/run_llm_matching.js
 */

import 'dotenv/config';
import { writeFileSync } from 'fs';
import pmxt from 'pmxtjs';
import { LLMMatcher, loadOAuthToken } from '../src/llm_matcher.js';
import { calcNetEdge } from '../src/fee_model.js';

const STOPWORDS = new Set([
    'will', 'the', 'a', 'an', 'be', 'in', 'on', 'at', 'to', 'of', 'by', 'for', 'is', 'it', 'or', 'and',
    'this', 'that', 'with', 'any', 'before', 'after', 'win', 'year', 'end', 'march', 'june', 'may',
    // Exclude date/year tokens that create false matches
    '2024', '2025', '2026', '2027', '2028', '2029', '2030', '2035',
    // Exclude common prediction market words
    'happen', 'first', 'next', 'new', 'out', 'into', 'over', 'under', 'more', 'than', 'most',
]);
const MIN_SHARED_TOKENS = 2; // Must share at least 2 meaningful tokens

function extractKeyTokens(title) {
    return title
        .toLowerCase()
        .replace(/[?!.,;:'"()\-\/]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

function parseMarket(market, platform) {
    if (!market.outcomes || market.outcomes.length < 2) return null;
    const yes = market.outcomes.find(o => o.label?.toLowerCase().includes('yes') || o.side === 'yes');
    const no = market.outcomes.find(o => o.label?.toLowerCase().includes('no') || o.side === 'no');

    // Fallback: use first two outcomes if no explicit YES/NO
    const yesOut = yes || market.outcomes[0];
    const noOut = no || market.outcomes[1];

    const yesPrice = Number(((yesOut.price || 0) * 100).toFixed(2));
    const noPrice = Number(((noOut.price || 0) * 100).toFixed(2));

    return {
        title: market.title || yesOut.label,
        marketId: market.id,
        yesId: yesOut.id,
        noId: noOut.id,
        yesPrice,
        noPrice,
        platform,
        volume: market.volume || 0,
        endDate: market.endDate || market.close_time || null,
    };
}

async function main() {
    console.log('=== LLM-Assisted Cross-Exchange Market Matching ===\n');

    // Initialize LLM matcher
    const apiKey = process.env.ANTHROPIC_API_KEY || null;
    const oauthToken = apiKey ? null : loadOAuthToken();

    if (!apiKey && !oauthToken) {
        console.error('No Anthropic API key or OAuth token found.');
        console.error('Set ANTHROPIC_API_KEY in .env or ensure ~/.claude/.credentials.json exists.');
        process.exit(1);
    }

    console.log(`Auth: ${apiKey ? 'API key' : 'OAuth token'}`);
    const matcher = new LLMMatcher({ apiKey, oauthToken });

    // Fetch markets
    console.log('\n[1/4] Fetching markets from both exchanges...');
    const polymarket = new pmxt.polymarket();
    const kalshi = new pmxt.kalshi();

    const [polyRaw, kalshiRaw] = await Promise.all([
        polymarket.fetchMarkets({ limit: 10000 }),
        kalshi.fetchMarkets({ limit: 10000 })
    ]);

    const polyAll = polyRaw.map(m => parseMarket(m, 'polymarket')).filter(Boolean);
    const kalshiAll = kalshiRaw.map(m => parseMarket(m, 'kalshi')).filter(Boolean);

    // Use ALL markets for title matching (not just priced ones)
    // Many markets exist on both exchanges but have thin pricing
    const polyMarkets = polyAll;
    const kalshiMarkets = kalshiAll;

    // Also track which have live prices for arb calculation
    const polyPriced = polyAll.filter(m => m.yesPrice > 0 && m.noPrice > 0);
    const kalshiPriced = kalshiAll.filter(m => m.yesPrice > 0 && m.noPrice > 0);

    console.log(`  Polymarket: ${polyMarkets.length} markets (${polyPriced.length} with prices)`);
    console.log(`  Kalshi:     ${kalshiMarkets.length} markets (${kalshiPriced.length} with prices)`);

    // Build inverted index on Kalshi
    console.log('\n[2/4] Building candidate pairs (keyword pre-filter)...');
    const kalshiIndex = new Map();
    for (let i = 0; i < kalshiMarkets.length; i++) {
        for (const token of extractKeyTokens(kalshiMarkets[i].title)) {
            if (!kalshiIndex.has(token)) kalshiIndex.set(token, new Set());
            kalshiIndex.get(token).add(i);
        }
    }

    // Find candidate pairs
    const candidatePairs = [];
    const seen = new Set();

    for (const pm of polyMarkets) {
        const tokens = extractKeyTokens(pm.title);
        const candidateCounts = new Map();

        for (const token of tokens) {
            const indices = kalshiIndex.get(token);
            if (!indices) continue;
            for (const idx of indices) {
                candidateCounts.set(idx, (candidateCounts.get(idx) || 0) + 1);
            }
        }

        for (const [idx, count] of candidateCounts) {
            if (count < MIN_SHARED_TOKENS) continue;
            const km = kalshiMarkets[idx];
            const key = `${pm.marketId}:::${km.marketId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            candidatePairs.push({ polyMarket: pm, kalshiMarket: km, sharedTokens: count });
        }
    }

    console.log(`  ${candidatePairs.length} candidate pairs (from ${polyMarkets.length * kalshiMarkets.length} possible)`);

    if (candidatePairs.length === 0) {
        console.log('\nNo candidate pairs found. Try lowering MIN_SHARED_TOKENS.');
        process.exit(0);
    }

    // Sort by shared tokens (most likely matches first) and cap at 500 to limit API costs
    candidatePairs.sort((a, b) => b.sharedTokens - a.sharedTokens);
    const maxPairs = 2000;
    const toCheck = candidatePairs.slice(0, maxPairs);
    const estimatedCost = (toCheck.length - matcher.getStats().cacheSize) * 0.001;

    console.log(`  Checking top ${toCheck.length} pairs (est. cost: ~$${estimatedCost.toFixed(2)} for uncached)`);

    // Run LLM matching
    console.log('\n[3/4] Running LLM matching (Claude Haiku)...');
    const llmPairs = toCheck.map(c => ({
        polyTitle: c.polyMarket.title,
        kalshiTitle: c.kalshiMarket.title,
    }));

    const results = await matcher.checkPairs(llmPairs, {
        onProgress: (i, total, result) => {
            if (i % 25 === 0 || result.match) {
                const status = result.match ? 'MATCH' : result.close ? 'CLOSE' : 'NO';
                const cache = result.fromCache ? '(cached)' : '';
                console.log(`  [${i}/${total}] ${status} ${cache} "${llmPairs[i-1].polyTitle.slice(0, 50)}..." <-> "${llmPairs[i-1].kalshiTitle.slice(0, 50)}..."`);
            }
        }
    });

    // Collect matches
    const matches = [];
    const closeMatches = [];

    for (let i = 0; i < results.length; i++) {
        const r = results[i];
        const c = toCheck[i];
        if (r.match) {
            matches.push({ ...c, reason: r.reason });
        } else if (r.close) {
            closeMatches.push({ ...c, reason: r.reason });
        }
    }

    // Report results
    console.log('\n[4/4] Results\n');
    const stats = matcher.getStats();
    console.log(`LLM stats: ${stats.apiCalls} API calls, ${stats.cacheHits} cache hits, ${stats.matches} matches, ${stats.close} close, ${stats.errors} errors\n`);

    console.log(`=== ${matches.length} CONFIRMED MATCHES ===\n`);
    for (const m of matches) {
        const pm = m.polyMarket;
        const km = m.kalshiMarket;

        // Calculate arb
        const raw1 = 100 - (pm.yesPrice + km.noPrice);
        const raw2 = 100 - (km.yesPrice + pm.noPrice);
        const fees1 = calcNetEdge(pm.yesPrice, km.noPrice, raw1);
        const fees2 = calcNetEdge(pm.noPrice, km.yesPrice, raw2);
        const bestNet = Math.max(fees1.netEdgeCents, fees2.netEdgeCents);
        const bestRaw = Math.max(raw1, raw2);
        const strategy = fees1.netEdgeCents >= fees2.netEdgeCents
            ? `Buy YES Poly (${pm.yesPrice}c) + Buy NO Kalshi (${km.noPrice}c)`
            : `Buy YES Kalshi (${km.yesPrice}c) + Buy NO Poly (${pm.noPrice}c)`;

        console.log(`"${pm.title}" <-> "${km.title}"`);
        console.log(`  Poly: YES ${pm.yesPrice}c / NO ${pm.noPrice}c | Kalshi: YES ${km.yesPrice}c / NO ${km.noPrice}c`);
        console.log(`  Raw arb: ${bestRaw.toFixed(2)}c | Net edge: ${bestNet.toFixed(2)}c | ${strategy}`);
        console.log(`  Reason: ${m.reason}`);
        console.log();
    }

    if (closeMatches.length > 0) {
        console.log(`=== ${closeMatches.length} CLOSE MATCHES (need manual review) ===\n`);
        for (const m of closeMatches.slice(0, 20)) {
            console.log(`"${m.polyMarket.title.slice(0, 70)}" <-> "${m.kalshiMarket.title.slice(0, 70)}"`);
            console.log(`  Reason: ${m.reason}`);
        }
    }

    // Save confirmed matches to a separate file for the bot to use
    const confirmedPairs = matches.map(m => ({
        polyMarketId: m.polyMarket.marketId,
        kalshiMarketId: m.kalshiMarket.marketId,
        polyTitle: m.polyMarket.title,
        kalshiTitle: m.kalshiMarket.title,
        reason: m.reason,
        confirmedAt: new Date().toISOString(),
    }));

    const confirmedPath = './data/confirmed_pairs.json';
    writeFileSync(confirmedPath, JSON.stringify(confirmedPairs, null, 2));
    console.log(`\nSaved ${confirmedPairs.length} confirmed pairs to ${confirmedPath}`);

    // Summary
    console.log('\n=== SUMMARY ===');
    console.log(`Markets: ${polyMarkets.length} Poly + ${kalshiMarkets.length} Kalshi`);
    console.log(`Candidates: ${candidatePairs.length} (checked ${toCheck.length})`);
    console.log(`Matches: ${matches.length} confirmed, ${closeMatches.length} close`);
    console.log(`Arb edges: ${matches.filter(m => {
        const pm = m.polyMarket, km = m.kalshiMarket;
        const r1 = 100 - (pm.yesPrice + km.noPrice);
        const r2 = 100 - (km.yesPrice + pm.noPrice);
        return Math.max(calcNetEdge(pm.yesPrice, km.noPrice, r1).netEdgeCents, calcNetEdge(pm.noPrice, km.yesPrice, r2).netEdgeCents) > 0;
    }).length} with positive net edge`);
}

main().catch(e => {
    console.error('Fatal:', e);
    process.exit(1);
});
