#!/usr/bin/env node
/**
 * Scan the most liquid markets on both exchanges for live mispricings.
 * Focus on high-volume contracts where temporary edges arise during bidding.
 * Uses actual bid/ask (not last_price) for realistic edge calculation.
 */

import 'dotenv/config';
import { writeFileSync } from 'fs';
import pmxt from 'pmxtjs';
import { LLMMatcher } from '../src/llm_matcher.js';

// Fetch top Kalshi markets by volume with full bid/ask
async function fetchKalshiLiquid(limit = 2000) {
    const markets = [];
    let cursor = null;

    while (markets.length < limit) {
        const url = new URL('https://api.elections.kalshi.com/trade-api/v2/markets');
        url.searchParams.set('limit', '1000');
        url.searchParams.set('status', 'open');
        if (cursor) url.searchParams.set('cursor', cursor);

        const resp = await fetch(url.toString());
        if (!resp.ok) break;
        const data = await resp.json();
        if (!data.markets || data.markets.length === 0) break;

        for (const m of data.markets) {
            if (m.ticker?.includes('KXMVE')) continue; // skip combos
            if (m.volume < 100) continue; // skip dead markets

            const yesLabel = m.yes_sub_title || m.subtitle || '';
            markets.push({
                id: m.ticker,
                title: m.title,
                yesSubTitle: yesLabel,
                effectiveTitle: yesLabel && yesLabel !== '::' && !['yes', 'no'].includes(yesLabel.toLowerCase())
                    ? `${m.title} - ${yesLabel}`
                    : m.title,
                lastPrice: m.last_price || 0,
                yesBid: m.yes_bid || 0,
                yesAsk: m.yes_ask || 0,
                noBid: 100 - (m.yes_ask || 0),
                noAsk: 100 - (m.yes_bid || 0),
                volume: m.volume || 0,
                openInterest: m.open_interest || 0,
                platform: 'kalshi',
            });
        }

        cursor = data.cursor;
        if (!cursor || data.markets.length < 1000) break;
    }

    return markets.sort((a, b) => b.volume - a.volume);
}

// Fetch top Polymarket markets by volume
async function fetchPolyLiquid() {
    const poly = new pmxt.polymarket();
    const raw = await poly.fetchMarkets({ limit: 100000 });

    return raw
        .map(m => {
            if (!m.outcomes || m.outcomes.length < 2) return null;
            const yes = m.outcomes.find(o => o.label?.toLowerCase() === 'yes' || o.side === 'yes') || m.outcomes[0];
            const no = m.outcomes.find(o => o.label?.toLowerCase() === 'no' || o.side === 'no') || m.outcomes[1];
            const yesPrice = Number(((yes.price || 0) * 100).toFixed(2));
            const noPrice = Number(((no.price || 0) * 100).toFixed(2));
            if (yesPrice === 0 && noPrice === 0) return null;
            return {
                id: m.id,
                title: m.title,
                effectiveTitle: m.title,
                yesPrice,
                noPrice,
                volume: m.volume || 0,
                platform: 'polymarket',
            };
        })
        .filter(Boolean)
        .filter(m => m.volume > 0)
        .sort((a, b) => b.volume - a.volume);
}

const STOPWORDS = new Set([
    'will', 'the', 'a', 'an', 'be', 'in', 'on', 'at', 'to', 'of', 'by', 'for', 'is', 'it', 'or', 'and',
    'this', 'that', 'with', 'any', 'before', 'after', 'win', 'year', 'end',
    'happen', 'first', 'next', 'new', 'out', 'into', 'over', 'under', 'more', 'than', 'most',
    'who', 'what', 'how', 'many', 'much', 'not',
    '2024', '2025', '2026', '2027', '2028', '2029', '2030', '2035',
]);

function extractTokens(text) {
    return text.toLowerCase().replace(/[?!.,;:'"()\-\/]/g, ' ').split(/\s+/)
        .filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

async function main() {
    console.log('=== LIQUID MARKET CROSS-EXCHANGE SCAN ===\n');

    // Fetch
    console.log('Fetching liquid Kalshi markets (direct API with bid/ask)...');
    const kalshi = await fetchKalshiLiquid(5000);
    console.log(`Kalshi: ${kalshi.length} liquid markets (vol > 100)\n`);

    console.log('Top 10 Kalshi by volume:');
    for (const m of kalshi.slice(0, 10)) {
        console.log(`  Vol:${m.volume} OI:${m.openInterest} | bid:${m.yesBid} ask:${m.yesAsk} spread:${m.yesAsk - m.yesBid}c | "${m.effectiveTitle.slice(0, 70)}"`);
    }

    console.log('\nFetching Polymarket markets...');
    const poly = await fetchPolyLiquid();
    console.log(`Polymarket: ${poly.length} markets with volume\n`);

    console.log('Top 10 Poly by volume:');
    for (const m of poly.slice(0, 10)) {
        console.log(`  Vol:${m.volume.toFixed(0)} | YES:${m.yesPrice}c NO:${m.noPrice}c | "${m.effectiveTitle.slice(0, 70)}"`);
    }

    // Build inverted index on Kalshi
    console.log('\nBuilding inverted index...');
    const kalshiIndex = new Map();
    for (let i = 0; i < kalshi.length; i++) {
        for (const token of extractTokens(kalshi[i].effectiveTitle)) {
            if (!kalshiIndex.has(token)) kalshiIndex.set(token, new Set());
            kalshiIndex.get(token).add(i);
        }
    }

    // Find candidates
    const candidates = [];
    const seen = new Set();
    for (const pm of poly) {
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
            const km = kalshi[idx];
            const key = `${pm.id}:::${km.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            // Score by combined volume + token overlap
            const volScore = Math.log10(pm.volume + 1) + Math.log10(km.volume + 1);
            candidates.push({ polyMarket: pm, kalshiMarket: km, sharedTokens: count, volScore });
        }
    }

    // Sort by volume (liquid pairs first)
    candidates.sort((a, b) => b.volScore - a.volScore);
    console.log(`${candidates.length} candidate pairs (liquid markets only)\n`);

    console.log('Top 20 candidates by volume:');
    for (const c of candidates.slice(0, 20)) {
        console.log(`  [${c.sharedTokens}tok] PVol:${c.polyMarket.volume.toFixed(0)} KVol:${c.kalshiMarket.volume}`);
        console.log(`    P: "${c.polyMarket.effectiveTitle.slice(0, 70)}"`);
        console.log(`    K: "${c.kalshiMarket.effectiveTitle.slice(0, 70)}"`);
    }

    // LLM match top 1500 by volume
    const toCheck = candidates.slice(0, 1500);
    console.log(`\nLLM matching ${toCheck.length} liquid pairs...\n`);

    const matcher = new LLMMatcher({ apiKey: process.env.ANTHROPIC_API_KEY });
    const results = await matcher.checkPairs(
        toCheck.map(c => ({
            polyTitle: c.polyMarket.effectiveTitle,
            kalshiTitle: c.kalshiMarket.effectiveTitle,
        })),
        {
            onProgress: (i, total, result) => {
                if (result.match) {
                    console.log(`  MATCH [${i}/${total}]: "${toCheck[i-1].polyMarket.effectiveTitle.slice(0, 50)}" <-> "${toCheck[i-1].kalshiMarket.effectiveTitle.slice(0, 50)}"`);
                }
                if (i % 200 === 0) {
                    const s = matcher.getStats();
                    console.log(`  --- ${i}/${total} | API: ${s.apiCalls} | Cache: ${s.cacheHits} | Matches: ${s.matches} ---`);
                }
            }
        }
    );

    // Collect matches and compute REAL edges using bid/ask
    const matches = [];
    for (let i = 0; i < results.length; i++) {
        if (!results[i].match) continue;
        const c = toCheck[i];
        const pm = c.polyMarket;
        const km = c.kalshiMarket;

        // Strategy 1: Buy YES Poly + Buy NO Kalshi
        // Poly YES cost = pm.yesPrice (mid, conservative)
        // Kalshi NO cost = km.noAsk (actual ask to buy NO = 100 - km.yesBid)
        const kalshiNoCost = km.noAsk; // = 100 - yesBid
        const strat1Cost = pm.yesPrice + kalshiNoCost;
        const strat1Raw = 100 - strat1Cost;

        // Strategy 2: Buy YES Kalshi + Buy NO Poly
        const kalshiYesCost = km.yesAsk;
        const strat2Cost = kalshiYesCost + pm.noPrice;
        const strat2Raw = 100 - strat2Cost;

        // Fees (conservative)
        // Kalshi fee based on executable price
        const kalshiFee1 = kalshiFeePerContract(kalshiNoCost);
        const kalshiFee2 = kalshiFeePerContract(kalshiYesCost);
        const polyFee = 2.0; // conservative: 1c gas + 1c spread

        const strat1Net = strat1Raw - kalshiFee1 - polyFee;
        const strat2Net = strat2Raw - kalshiFee2 - polyFee;
        const bestNet = Math.max(strat1Net, strat2Net);
        const bestRaw = Math.max(strat1Raw, strat2Raw);
        const bestStrat = strat1Net >= strat2Net ? 1 : 2;

        matches.push({
            polyTitle: pm.effectiveTitle,
            kalshiTitle: km.effectiveTitle,
            polyId: pm.id,
            kalshiId: km.id,
            polyVol: pm.volume,
            kalshiVol: km.volume,
            kalshiOI: km.openInterest,
            // Prices
            polyYes: pm.yesPrice,
            polyNo: pm.noPrice,
            kalshiYesBid: km.yesBid,
            kalshiYesAsk: km.yesAsk,
            kalshiSpread: km.yesAsk - km.yesBid,
            // Edge
            bestRaw,
            bestNet,
            bestStrat,
            strat1: { cost: strat1Cost, raw: strat1Raw, net: strat1Net },
            strat2: { cost: strat2Cost, raw: strat2Raw, net: strat2Net },
            reason: results[i].reason,
        });
    }

    matches.sort((a, b) => b.bestNet - a.bestNet);

    // Report
    console.log('\n========================================');
    console.log(`LIQUID MATCHES: ${matches.length} pairs with REAL bid/ask edges`);
    console.log('========================================\n');

    for (const m of matches) {
        const tag = m.bestNet > 0 ? '*** LIVE EDGE ***' : '';
        console.log(`${tag} Net: ${m.bestNet.toFixed(1)}c | Raw: ${m.bestRaw.toFixed(1)}c | KSpread: ${m.kalshiSpread}c`);
        console.log(`  P: "${m.polyTitle.slice(0, 85)}" [vol:${m.polyVol.toFixed(0)}]`);
        console.log(`  K: "${m.kalshiTitle.slice(0, 85)}" [vol:${m.kalshiVol} OI:${m.kalshiOI}]`);
        console.log(`  Poly YES:${m.polyYes}c NO:${m.polyNo}c | Kalshi bid:${m.kalshiYesBid}c ask:${m.kalshiYesAsk}c`);
        if (m.bestStrat === 1) {
            console.log(`  Strategy: Buy YES Poly @${m.polyYes}c + Buy NO Kalshi @${(100 - m.kalshiYesBid)}c = ${m.strat1.cost.toFixed(1)}c cost`);
        } else {
            console.log(`  Strategy: Buy YES Kalshi @${m.kalshiYesAsk}c + Buy NO Poly @${m.polyNo}c = ${m.strat2.cost.toFixed(1)}c cost`);
        }
        console.log(`  ${m.reason}`);
        console.log();
    }

    // Save
    writeFileSync('./data/liquid_matches.json', JSON.stringify(matches, null, 2));
    console.log(`Saved ${matches.length} liquid matches to data/liquid_matches.json`);

    const stats = matcher.getStats();
    console.log(`API: ${stats.apiCalls} | Cache: ${stats.cacheHits}`);
}

function kalshiFeePerContract(priceCents) {
    const p = Math.round(priceCents);
    if (p <= 1 || p >= 99) return 0;
    if (p <= 5 || p >= 95) return 1.5;
    if (p <= 10 || p >= 90) return 2.0;
    if (p <= 25 || p >= 75) return 2.5;
    if (p <= 49 || p >= 51) return 3.0;
    return 3.5;
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
