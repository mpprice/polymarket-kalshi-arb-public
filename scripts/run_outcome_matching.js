#!/usr/bin/env node
/**
 * Outcome-level LLM matching.
 *
 * KEY INSIGHT: Kalshi multi-outcome markets have a generic title ("Who will the next Pope be?")
 * but specific candidate in outcomes[0].label ("Matteo Zuppi"). Polymarket puts the candidate
 * in the title itself ("Will Matteo Zuppi be the next Pope?").
 *
 * This script constructs an "effective title" for each contract:
 *   Kalshi:     "{title} - {outcome_label}" if outcome isn't just "Yes"/"No"
 *   Polymarket: title as-is (already includes candidate name)
 *
 * Then does keyword pre-filter + LLM matching on these effective titles.
 */

import 'dotenv/config';
import { writeFileSync } from 'fs';
import pmxt from 'pmxtjs';
import { LLMMatcher } from '../src/llm_matcher.js';
import { calcNetEdge } from '../src/fee_model.js';

function isGenericLabel(label) {
    if (!label) return true;
    const l = label.toLowerCase().trim();
    return l === 'yes' || l === 'no' || l.startsWith('not ') || l.startsWith('no ');
}

function effectiveTitle(market) {
    const outcomeLabel = market.outcomes?.[0]?.label || '';
    if (isGenericLabel(outcomeLabel)) {
        return market.title;
    }
    // Append outcome label to give LLM the full context
    return `${market.title} - ${outcomeLabel}`;
}

function parseMarket(market, platform) {
    if (!market.outcomes || market.outcomes.length < 2) return null;
    const yes = market.outcomes.find(o => o.label?.toLowerCase() === 'yes' || o.side === 'yes') || market.outcomes[0];
    const no = market.outcomes.find(o => o.label?.toLowerCase() === 'no' || o.side === 'no') || market.outcomes[1];
    return {
        title: market.title || yes.label,
        effectiveTitle: effectiveTitle(market),
        marketId: market.id,
        yesId: yes.id,
        noId: no.id,
        yesPrice: Number(((yes.price || 0) * 100).toFixed(2)),
        noPrice: Number(((no.price || 0) * 100).toFixed(2)),
        platform,
        volume: market.volume || 0,
        endDate: market.endDate || market.close_time || null,
        outcomeLabel: market.outcomes[0]?.label || '',
    };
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
    console.log('=== Outcome-Level LLM Matching ===\n');

    const matcher = new LLMMatcher({ apiKey: process.env.ANTHROPIC_API_KEY });

    // Fetch all markets
    console.log('Fetching all markets...');
    const poly = new pmxt.polymarket();
    const kal = new pmxt.kalshi();
    const [polyRaw, kalshiRaw] = await Promise.all([
        poly.fetchMarkets({ limit: 100000 }),
        kal.fetchMarkets({ limit: 100000 })
    ]);

    const polyMarkets = polyRaw.map(m => parseMarket(m, 'polymarket')).filter(Boolean);
    const kalshiMarkets = kalshiRaw.map(m => parseMarket(m, 'kalshi')).filter(Boolean);

    console.log(`Poly: ${polyMarkets.length} | Kalshi: ${kalshiMarkets.length}`);

    // Show some examples of effective titles
    console.log('\nKalshi effective title examples:');
    const namedOutcomes = kalshiMarkets.filter(m => !isGenericLabel(m.outcomeLabel));
    for (const m of namedOutcomes.slice(0, 5)) {
        console.log(`  "${m.effectiveTitle.slice(0, 100)}"`);
    }
    console.log(`  (${namedOutcomes.length} Kalshi markets have named outcomes)\n`);

    // Build inverted index on Kalshi using EFFECTIVE titles
    console.log('Building inverted index on effective titles...');
    const kalshiIndex = new Map();
    for (let i = 0; i < kalshiMarkets.length; i++) {
        for (const token of extractTokens(kalshiMarkets[i].effectiveTitle)) {
            if (!kalshiIndex.has(token)) kalshiIndex.set(token, new Set());
            kalshiIndex.get(token).add(i);
        }
    }

    // Find candidate pairs (need 2+ shared tokens)
    const MIN_SHARED = 2;
    const candidatePairs = [];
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
            if (count < MIN_SHARED) continue;
            const km = kalshiMarkets[idx];
            const key = `${pm.marketId}:::${km.marketId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            candidatePairs.push({ polyMarket: pm, kalshiMarket: km, sharedTokens: count });
        }
    }

    // Sort by shared tokens (most overlap first)
    candidatePairs.sort((a, b) => b.sharedTokens - a.sharedTokens);

    console.log(`${candidatePairs.length} candidate pairs found\n`);

    // Show top candidates
    console.log('Top 10 candidates by token overlap:');
    for (const c of candidatePairs.slice(0, 10)) {
        console.log(`  [${c.sharedTokens} tokens] "${c.polyMarket.effectiveTitle.slice(0, 60)}" <-> "${c.kalshiMarket.effectiveTitle.slice(0, 60)}"`);
    }
    console.log();

    // Check up to 3000 pairs
    const maxPairs = 3000;
    const toCheck = candidatePairs.slice(0, maxPairs);
    console.log(`Checking ${toCheck.length} pairs via Claude Haiku...\n`);

    const allMatches = [];
    const allClose = [];

    const results = await matcher.checkPairs(
        toCheck.map(c => ({
            polyTitle: c.polyMarket.effectiveTitle,
            kalshiTitle: c.kalshiMarket.effectiveTitle,
        })),
        {
            onProgress: (i, total, result) => {
                if (result.match) {
                    console.log(`  MATCH [${i}/${total}]: "${toCheck[i-1].polyMarket.effectiveTitle.slice(0,55)}" <-> "${toCheck[i-1].kalshiMarket.effectiveTitle.slice(0,55)}"`);
                } else if (result.close) {
                    console.log(`  CLOSE [${i}/${total}]: "${toCheck[i-1].polyMarket.effectiveTitle.slice(0,55)}" <-> "${toCheck[i-1].kalshiMarket.effectiveTitle.slice(0,55)}"`);
                }
                if (i % 100 === 0) {
                    const stats = matcher.getStats();
                    console.log(`  --- Progress: ${i}/${total} | API: ${stats.apiCalls} | Cache: ${stats.cacheHits} | Matches: ${stats.matches} ---`);
                }
            }
        }
    );

    for (let i = 0; i < results.length; i++) {
        const c = toCheck[i];
        if (results[i].match) {
            allMatches.push({ ...c, reason: results[i].reason });
        } else if (results[i].close) {
            allClose.push({ ...c, reason: results[i].reason });
        }
    }

    // Report
    console.log('\n========================================');
    console.log(`TOTAL: ${toCheck.length} checked | ${allMatches.length} MATCHES | ${allClose.length} CLOSE`);
    console.log('========================================\n');

    console.log('=== CONFIRMED MATCHES ===\n');
    for (const m of allMatches) {
        const pm = m.polyMarket, km = m.kalshiMarket;
        const raw1 = 100 - (pm.yesPrice + km.noPrice);
        const raw2 = 100 - (km.yesPrice + pm.noPrice);
        const fees1 = calcNetEdge(pm.yesPrice, km.noPrice, raw1);
        const fees2 = calcNetEdge(pm.noPrice, km.yesPrice, raw2);
        const bestNet = Math.max(fees1.netEdgeCents, fees2.netEdgeCents);
        const bestRaw = Math.max(raw1, raw2);

        console.log(`P: "${pm.effectiveTitle.slice(0, 90)}" → YES:${pm.yesPrice}c NO:${pm.noPrice}c`);
        console.log(`K: "${km.effectiveTitle.slice(0, 90)}" → YES:${km.yesPrice}c NO:${km.noPrice}c`);
        console.log(`Raw: ${bestRaw.toFixed(1)}c | Net: ${bestNet.toFixed(1)}c | ${m.reason}`);
        console.log();
    }

    console.log('=== CLOSE MATCHES (first 30) ===\n');
    for (const m of allClose.slice(0, 30)) {
        console.log(`"${m.polyMarket.effectiveTitle.slice(0,70)}" <-> "${m.kalshiMarket.effectiveTitle.slice(0,70)}"`);
        console.log(`  ${m.reason}\n`);
    }

    // Save
    const stats = matcher.getStats();
    console.log(`\nAPI: ${stats.apiCalls} | Cache: ${stats.cacheHits} | Total cache: ${stats.cacheSize}`);

    writeFileSync('./data/confirmed_pairs.json', JSON.stringify(allMatches.map(m => ({
        polyMarketId: m.polyMarket.marketId,
        kalshiMarketId: m.kalshiMarket.marketId,
        polyTitle: m.polyMarket.effectiveTitle,
        kalshiTitle: m.kalshiMarket.effectiveTitle,
        polyYes: m.polyMarket.yesPrice,
        polyNo: m.polyMarket.noPrice,
        kalshiYes: m.kalshiMarket.yesPrice,
        kalshiNo: m.kalshiMarket.noPrice,
        reason: m.reason,
        confirmedAt: new Date().toISOString(),
    })), null, 2));
    console.log(`Saved ${allMatches.length} confirmed pairs to data/confirmed_pairs.json`);
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
