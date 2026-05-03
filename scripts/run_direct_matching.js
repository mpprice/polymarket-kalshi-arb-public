#!/usr/bin/env node
/**
 * Direct API matching - bypass pmxt for Kalshi to get proper outcome labels.
 * Uses Kalshi's yes_sub_title field (not subtitle which is often "::").
 * Fetches Polymarket via pmxt (works fine there).
 * Then runs outcome-level LLM matching.
 */

import 'dotenv/config';
import { writeFileSync } from 'fs';
import pmxt from 'pmxtjs';
import { LLMMatcher } from '../src/llm_matcher.js';
import { calcNetEdge } from '../src/fee_model.js';

/**
 * Fetch all Kalshi markets directly from their API with proper labels.
 */
async function fetchKalshiDirect() {
    const markets = [];
    let cursor = null;
    let page = 0;

    while (true) {
        const url = new URL('https://api.elections.kalshi.com/trade-api/v2/markets');
        url.searchParams.set('limit', '1000');
        url.searchParams.set('status', 'open');
        if (cursor) url.searchParams.set('cursor', cursor);

        const resp = await fetch(url.toString());
        if (!resp.ok) {
            console.error(`Kalshi API error: ${resp.status}`);
            break;
        }

        const data = await resp.json();
        if (!data.markets || data.markets.length === 0) break;

        for (const m of data.markets) {
            // Skip combo/multivariate markets
            if (m.ticker?.includes('KXMVE')) continue;

            const yesLabel = m.yes_sub_title || m.subtitle || '';
            const noLabel = m.no_sub_title || '';
            const yesPrice = m.last_price || 0;
            const noPrice = 100 - yesPrice;

            markets.push({
                id: m.ticker,
                title: m.title,
                yesSubTitle: yesLabel,
                effectiveTitle: yesLabel && yesLabel !== '::' && !['yes', 'no'].includes(yesLabel.toLowerCase())
                    ? `${m.title} - ${yesLabel}`
                    : m.title,
                yesPrice,
                noPrice,
                yesBid: m.yes_bid || 0,
                yesAsk: m.yes_ask || 0,
                volume: m.volume || 0,
                eventTicker: m.event_ticker,
                closeTime: m.close_time,
            });
        }

        cursor = data.cursor;
        page++;
        console.log(`  Kalshi page ${page}: ${data.markets.length} markets (total: ${markets.length})`);

        if (!cursor || data.markets.length < 1000) break;
    }

    return markets;
}

/**
 * Fetch Polymarket via pmxt and parse.
 */
async function fetchPolymarket() {
    const poly = new pmxt.polymarket();
    const raw = await poly.fetchMarkets({ limit: 100000 });
    return raw.map(m => {
        if (!m.outcomes || m.outcomes.length < 2) return null;
        const yes = m.outcomes.find(o => o.label?.toLowerCase() === 'yes' || o.side === 'yes') || m.outcomes[0];
        const no = m.outcomes.find(o => o.label?.toLowerCase() === 'no' || o.side === 'no') || m.outcomes[1];
        return {
            id: m.id,
            title: m.title,
            effectiveTitle: m.title,
            yesPrice: Number(((yes.price || 0) * 100).toFixed(2)),
            noPrice: Number(((no.price || 0) * 100).toFixed(2)),
            volume: m.volume || 0,
            endDate: m.endDate || m.close_time || null,
        };
    }).filter(Boolean);
}

const STOPWORDS = new Set([
    'will', 'the', 'a', 'an', 'be', 'in', 'on', 'at', 'to', 'of', 'by', 'for', 'is', 'it', 'or', 'and',
    'this', 'that', 'with', 'any', 'before', 'after', 'win', 'year', 'end',
    'happen', 'first', 'next', 'new', 'out', 'into', 'over', 'under', 'more', 'than', 'most',
    'who', 'what', 'how', 'many', 'much', 'not',
    '2024', '2025', '2026', '2027', '2028', '2029', '2030', '2035',
]);

function extractTokens(text) {
    return text
        .toLowerCase()
        .replace(/[?!.,;:'"()\-\/]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

async function main() {
    console.log('=== Direct API Outcome-Level Matching ===\n');

    const matcher = new LLMMatcher({ apiKey: process.env.ANTHROPIC_API_KEY });

    // Fetch markets
    console.log('Fetching Kalshi markets (direct API)...');
    const kalshiMarkets = await fetchKalshiDirect();
    console.log(`Kalshi: ${kalshiMarkets.length} markets\n`);

    console.log('Fetching Polymarket markets...');
    const polyMarkets = await fetchPolymarket();
    console.log(`Polymarket: ${polyMarkets.length} markets\n`);

    // Show examples of improved labels
    const improvedLabels = kalshiMarkets.filter(m => m.effectiveTitle !== m.title);
    console.log(`Kalshi markets with outcome labels: ${improvedLabels.length}`);
    for (const m of improvedLabels.slice(0, 5)) {
        console.log(`  "${m.effectiveTitle.slice(0, 100)}"`);
    }
    console.log();

    // Build inverted index on Kalshi
    console.log('Building inverted index...');
    const kalshiIndex = new Map();
    for (let i = 0; i < kalshiMarkets.length; i++) {
        for (const token of extractTokens(kalshiMarkets[i].effectiveTitle)) {
            if (!kalshiIndex.has(token)) kalshiIndex.set(token, new Set());
            kalshiIndex.get(token).add(i);
        }
    }

    // Find candidates (2+ shared tokens)
    const candidates = [];
    const seen = new Set();
    for (const pm of polyMarkets) {
        const tokens = extractTokens(pm.effectiveTitle);
        const counts = new Map();
        for (const token of tokens) {
            const indices = kalshiIndex.get(token);
            if (!indices) continue;
            for (const idx of indices) {
                counts.set(idx, (counts.get(idx) || 0) + 1);
            }
        }
        for (const [idx, count] of counts) {
            if (count < 2) continue;
            const km = kalshiMarkets[idx];
            const key = `${pm.id}:::${km.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            candidates.push({ polyMarket: pm, kalshiMarket: km, sharedTokens: count });
        }
    }
    candidates.sort((a, b) => b.sharedTokens - a.sharedTokens);

    console.log(`${candidates.length} candidate pairs\n`);
    console.log('Top 15 candidates:');
    for (const c of candidates.slice(0, 15)) {
        console.log(`  [${c.sharedTokens}] "${c.polyMarket.effectiveTitle.slice(0, 55)}" <-> "${c.kalshiMarket.effectiveTitle.slice(0, 55)}"`);
    }
    console.log();

    // Check up to 5000 pairs
    const maxPairs = 5000;
    const toCheck = candidates.slice(0, maxPairs);
    console.log(`Checking ${toCheck.length} pairs via Claude Haiku...\n`);

    const results = await matcher.checkPairs(
        toCheck.map(c => ({
            polyTitle: c.polyMarket.effectiveTitle,
            kalshiTitle: c.kalshiMarket.effectiveTitle,
        })),
        {
            onProgress: (i, total, result) => {
                if (result.match) {
                    console.log(`  MATCH [${i}/${total}]: "${toCheck[i-1].polyMarket.effectiveTitle.slice(0,55)}" <-> "${toCheck[i-1].kalshiMarket.effectiveTitle.slice(0,55)}"`);
                } else if (result.close && !result.fromCache) {
                    console.log(`  CLOSE [${i}/${total}]: "${toCheck[i-1].polyMarket.effectiveTitle.slice(0,55)}" <-> "${toCheck[i-1].kalshiMarket.effectiveTitle.slice(0,55)}"`);
                }
                if (i % 200 === 0) {
                    const stats = matcher.getStats();
                    console.log(`  --- ${i}/${total} | API: ${stats.apiCalls} | Cache: ${stats.cacheHits} | Matches: ${stats.matches} ---`);
                }
            }
        }
    );

    // Collect results
    const allMatches = [];
    const allClose = [];
    for (let i = 0; i < results.length; i++) {
        if (results[i].match) allMatches.push({ ...toCheck[i], reason: results[i].reason });
        else if (results[i].close) allClose.push({ ...toCheck[i], reason: results[i].reason });
    }

    // Report
    console.log('\n========================================');
    console.log(`TOTAL: ${toCheck.length} checked | ${allMatches.length} MATCHES | ${allClose.length} CLOSE`);
    console.log('========================================\n');

    // Deduplicate matches by unique poly market
    const uniqueByPoly = new Map();
    for (const m of allMatches) {
        const key = `${m.polyMarket.id}:::${m.kalshiMarket.id}`;
        if (!uniqueByPoly.has(key)) uniqueByPoly.set(key, m);
    }

    console.log(`=== ${uniqueByPoly.size} UNIQUE CONFIRMED MATCHES ===\n`);

    const matchList = [...uniqueByPoly.values()].map(m => {
        const pm = m.polyMarket, km = m.kalshiMarket;
        const raw1 = 100 - (pm.yesPrice + km.noPrice);
        const raw2 = 100 - (km.yesPrice + pm.noPrice);
        const fees1 = calcNetEdge(pm.yesPrice, km.noPrice, raw1);
        const fees2 = calcNetEdge(pm.noPrice, km.yesPrice, raw2);
        const bestNet = Math.max(fees1.netEdgeCents, fees2.netEdgeCents);
        const bestRaw = Math.max(raw1, raw2);
        return { ...m, bestRaw, bestNet };
    }).sort((a, b) => b.bestNet - a.bestNet);

    for (const m of matchList) {
        const pm = m.polyMarket, km = m.kalshiMarket;
        const tag = m.bestNet > 0 ? '*** TRADEABLE ***' : '';
        console.log(`${tag} Raw:${m.bestRaw.toFixed(1)}c Net:${m.bestNet.toFixed(1)}c`);
        console.log(`  P: "${pm.effectiveTitle.slice(0, 90)}" → YES:${pm.yesPrice}c NO:${pm.noPrice}c`);
        console.log(`  K: "${km.effectiveTitle.slice(0, 90)}" → YES:${km.yesPrice}c NO:${km.noPrice}c`);
        console.log(`  ${m.reason}`);
        console.log();
    }

    console.log(`=== CLOSE MATCHES (first 30) ===\n`);
    for (const m of allClose.slice(0, 30)) {
        console.log(`"${m.polyMarket.effectiveTitle.slice(0, 65)}" <-> "${m.kalshiMarket.effectiveTitle.slice(0, 65)}"`);
        console.log(`  ${m.reason}\n`);
    }

    // Save
    const stats = matcher.getStats();
    console.log(`\nAPI: ${stats.apiCalls} | Cache: ${stats.cacheHits} | Total: ${stats.cacheSize}`);

    const output = matchList.map(m => ({
        polyMarketId: m.polyMarket.id,
        kalshiMarketId: m.kalshiMarket.id,
        polyTitle: m.polyMarket.effectiveTitle,
        kalshiTitle: m.kalshiMarket.effectiveTitle,
        polyYes: m.polyMarket.yesPrice,
        polyNo: m.polyMarket.noPrice,
        kalshiYes: m.kalshiMarket.yesPrice,
        kalshiNo: m.kalshiMarket.noPrice,
        bestRawEdge: m.bestRaw,
        bestNetEdge: m.bestNet,
        reason: m.reason,
        confirmedAt: new Date().toISOString(),
    }));

    writeFileSync('./data/confirmed_pairs.json', JSON.stringify(output, null, 2));
    console.log(`Saved ${output.length} confirmed pairs to data/confirmed_pairs.json`);

    // Summary
    const tradeable = matchList.filter(m => m.bestNet > 0);
    console.log(`\n=== SUMMARY ===`);
    console.log(`Markets: ${polyMarkets.length} Poly + ${kalshiMarkets.length} Kalshi`);
    console.log(`Candidates: ${candidates.length} (checked ${toCheck.length})`);
    console.log(`Matches: ${uniqueByPoly.size} unique pairs`);
    console.log(`Tradeable (net > 0): ${tradeable.length}`);
    if (tradeable.length > 0) {
        console.log(`Best net edge: ${tradeable[0].bestNet.toFixed(1)}c on "${tradeable[0].polyMarket.effectiveTitle.slice(0, 60)}"`);
    }
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
