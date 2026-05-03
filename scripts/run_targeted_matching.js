#!/usr/bin/env node
/**
 * Targeted LLM matching on high-overlap categories.
 * Fetches all markets, groups by category, then runs LLM matching within each category.
 */

import 'dotenv/config';
import { writeFileSync } from 'fs';
import pmxt from 'pmxtjs';
import { LLMMatcher } from '../src/llm_matcher.js';
import { calcNetEdge } from '../src/fee_model.js';

const CATEGORIES = [
    // Sports
    { name: 'Champions League', poly: 'champions league', kalshi: 'champions league' },
    { name: 'World Cup', poly: 'world cup', kalshi: 'world cup' },
    { name: 'Premier League', poly: 'premier league', kalshi: 'premier league' },
    { name: 'NHL', poly: 'nhl', kalshi: 'nhl' },
    { name: 'NHL Hurricanes', poly: 'hurricanes', kalshi: 'hurricanes' },
    { name: 'NBA', poly: 'nba', kalshi: 'nba' },
    { name: 'NFL Draft', poly: 'nfl draft', kalshi: 'nfl' },
    { name: 'F1', poly: 'f1', kalshi: 'f1' },
    { name: 'UFC', poly: 'ufc', kalshi: 'ufc' },
    // Entertainment
    { name: 'Oscars', poly: 'oscar', kalshi: 'oscar' },
    { name: 'Grammy', poly: 'grammy', kalshi: 'grammy' },
    // Crypto
    { name: 'Bitcoin', poly: 'bitcoin', kalshi: 'bitcoin' },
    { name: 'Bitcoin 150k', poly: 'bitcoin hit', kalshi: 'bitcoin' },
    { name: 'Ethereum', poly: 'ethereum', kalshi: 'ethereum' },
    // Macro
    { name: 'Recession', poly: 'recession', kalshi: 'recession' },
    { name: 'GDP', poly: 'gdp', kalshi: 'gdp' },
    { name: 'Fed rate', poly: 'fed rate', kalshi: 'fed rate' },
    { name: 'Inflation', poly: 'inflation', kalshi: 'inflation' },
    { name: 'CPI', poly: 'cpi', kalshi: 'cpi' },
    // Geopolitics
    { name: 'Iran', poly: 'iran', kalshi: 'iran' },
    { name: 'Ukraine', poly: 'ukraine', kalshi: 'ukraine' },
    { name: 'Zelenskyy', poly: 'zelenskyy', kalshi: 'zelenskyy' },
    { name: 'Russia', poly: 'russia', kalshi: 'russia' },
    { name: 'China Taiwan', poly: 'taiwan', kalshi: 'taiwan' },
    { name: 'NATO', poly: 'nato', kalshi: 'nato' },
    // Tech
    { name: 'OpenAI', poly: 'openai', kalshi: 'openai' },
    { name: 'Anthropic', poly: 'anthropic', kalshi: 'anthropic' },
    { name: 'Tesla', poly: 'tesla', kalshi: 'tesla' },
    { name: 'SpaceX', poly: 'spacex', kalshi: 'spacex' },
    { name: 'TikTok', poly: 'tiktok', kalshi: 'tiktok' },
    // Politics
    { name: 'Trump', poly: 'trump', kalshi: 'trump' },
    { name: 'Impeach', poly: 'impeach', kalshi: 'impeach' },
    { name: 'Government shutdown', poly: 'shutdown', kalshi: 'shutdown' },
    { name: 'Tariff', poly: 'tariff', kalshi: 'tariff' },
    { name: 'Pope', poly: 'pope', kalshi: 'pope' },
];

function parseMarket(market, platform) {
    if (!market.outcomes || market.outcomes.length < 2) return null;
    const yes = market.outcomes.find(o => o.label?.toLowerCase().includes('yes') || o.side === 'yes') || market.outcomes[0];
    const no = market.outcomes.find(o => o.label?.toLowerCase().includes('no') || o.side === 'no') || market.outcomes[1];
    return {
        title: market.title || yes.label,
        marketId: market.id,
        yesId: yes.id,
        noId: no.id,
        yesPrice: Number(((yes.price || 0) * 100).toFixed(2)),
        noPrice: Number(((no.price || 0) * 100).toFixed(2)),
        platform,
        volume: market.volume || 0,
        endDate: market.endDate || market.close_time || null,
    };
}

async function main() {
    console.log('=== Targeted Category-Based LLM Matching ===\n');

    const matcher = new LLMMatcher({ apiKey: process.env.ANTHROPIC_API_KEY });

    // Fetch all markets
    console.log('Fetching all markets...');
    const poly = new pmxt.polymarket();
    const kal = new pmxt.kalshi();
    const [polyRaw, kalshiRaw] = await Promise.all([
        poly.fetchMarkets({ limit: 100000 }),
        kal.fetchMarkets({ limit: 100000 })
    ]);
    console.log(`Poly: ${polyRaw.length} | Kalshi: ${kalshiRaw.length}\n`);

    const allMatches = [];
    const allClose = [];
    let totalChecked = 0;

    for (const cat of CATEGORIES) {
        const polyHits = polyRaw
            .filter(m => m.title?.toLowerCase().includes(cat.poly))
            .map(m => parseMarket(m, 'polymarket'))
            .filter(Boolean);
        const kalshiHits = kalshiRaw
            .filter(m => m.title?.toLowerCase().includes(cat.kalshi))
            .map(m => parseMarket(m, 'kalshi'))
            .filter(Boolean);

        if (polyHits.length === 0 || kalshiHits.length === 0) continue;

        // Cap cross-product at 200 per category to control costs
        const pairs = [];
        for (const pm of polyHits.slice(0, 50)) {
            for (const km of kalshiHits.slice(0, 50)) {
                pairs.push({ polyTitle: pm.title, kalshiTitle: km.title, polyMarket: pm, kalshiMarket: km });
            }
        }

        if (pairs.length === 0) continue;

        const toCheck = pairs.slice(0, 200);
        console.log(`[${cat.name}] ${polyHits.length} P x ${kalshiHits.length} K → checking ${toCheck.length} pairs...`);

        const results = await matcher.checkPairs(
            toCheck.map(p => ({ polyTitle: p.polyTitle, kalshiTitle: p.kalshiTitle })),
            {
                onProgress: (i, total, result) => {
                    if (result.match || result.close) {
                        console.log(`  ${result.match ? 'MATCH' : 'CLOSE'}: "${toCheck[i-1].polyTitle.slice(0,50)}" <-> "${toCheck[i-1].kalshiTitle.slice(0,50)}"`);
                    }
                }
            }
        );

        totalChecked += toCheck.length;

        for (let i = 0; i < results.length; i++) {
            if (results[i].match) allMatches.push({ category: cat.name, ...toCheck[i], reason: results[i].reason });
            if (results[i].close) allClose.push({ category: cat.name, ...toCheck[i], reason: results[i].reason });
        }

        const catMatches = results.filter(r => r.match).length;
        const catClose = results.filter(r => r.close).length;
        if (catMatches > 0 || catClose > 0) {
            console.log(`  → ${catMatches} matches, ${catClose} close\n`);
        } else {
            console.log(`  → 0 matches\n`);
        }
    }

    // Report
    console.log('\n========================================');
    console.log(`TOTAL: ${totalChecked} pairs checked | ${allMatches.length} MATCHES | ${allClose.length} CLOSE`);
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
        const hasPrices = pm.yesPrice > 0 && pm.noPrice > 0 && km.yesPrice > 0 && km.noPrice > 0;

        console.log(`[${m.category}] ${hasPrices ? 'PRICED' : 'NO PRICE'}`);
        console.log(`  P: "${pm.title.slice(0, 80)}" → YES:${pm.yesPrice}c NO:${pm.noPrice}c`);
        console.log(`  K: "${km.title.slice(0, 80)}" → YES:${km.yesPrice}c NO:${km.noPrice}c`);
        console.log(`  Raw: ${bestRaw.toFixed(1)}c | Net: ${bestNet.toFixed(1)}c | ${m.reason}`);
        console.log();
    }

    console.log('=== CLOSE MATCHES ===\n');
    for (const m of allClose.slice(0, 30)) {
        console.log(`[${m.category}] "${m.polyTitle.slice(0,60)}" <-> "${m.kalshiTitle.slice(0,60)}"`);
        console.log(`  ${m.reason}\n`);
    }

    // Save
    const stats = matcher.getStats();
    console.log(`\nAPI calls: ${stats.apiCalls} | Cache hits: ${stats.cacheHits} | Cache size: ${stats.cacheSize}`);

    writeFileSync('./data/confirmed_pairs.json', JSON.stringify(allMatches.map(m => ({
        category: m.category,
        polyMarketId: m.polyMarket.marketId,
        kalshiMarketId: m.kalshiMarket.marketId,
        polyTitle: m.polyMarket.title,
        kalshiTitle: m.kalshiMarket.title,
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
