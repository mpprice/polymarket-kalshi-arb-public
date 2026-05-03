#!/usr/bin/env node
/**
 * Fast topic scan: bulk fetch both exchanges, filter locally, compare prices.
 * No LLM — deterministic keyword matching on known topics.
 * Uses Kalshi bid/ask (not last_price).
 */
import pmxt from 'pmxtjs';

async function fetchAllKalshi() {
    const markets = [];
    let cursor = null;
    let page = 0;
    while (true) {
        const url = new URL('https://api.elections.kalshi.com/trade-api/v2/markets');
        url.searchParams.set('limit', '1000');
        url.searchParams.set('status', 'open');
        if (cursor) url.searchParams.set('cursor', cursor);
        const resp = await fetch(url.toString());
        if (!resp.ok) break;
        const data = await resp.json();
        if (!data.markets || data.markets.length === 0) break;
        for (const m of data.markets) {
            if (m.ticker?.includes('KXMVE')) continue;
            markets.push({
                ticker: m.ticker,
                title: m.title,
                sub: m.yes_sub_title || '',
                yesBid: m.yes_bid || 0,
                yesAsk: m.yes_ask || 0,
                last: m.last_price || 0,
                volume: m.volume || 0,
                oi: m.open_interest || 0,
            });
        }
        cursor = data.cursor;
        page++;
        if (page % 50 === 0) process.stdout.write(`  Kalshi page ${page} (${markets.length} markets)...\r`);
        if (!cursor || data.markets.length < 1000) break;
    }
    console.log(`  Kalshi: ${markets.length} markets fetched (${page} pages)`);
    return markets;
}

async function fetchAllPoly() {
    const poly = new pmxt.polymarket();
    const raw = await poly.fetchMarkets({ limit: 100000 });
    const markets = raw.map(m => {
        if (!m.outcomes || m.outcomes.length < 2) return null;
        const yes = m.outcomes.find(o => o.label?.toLowerCase() === 'yes' || o.side === 'yes') || m.outcomes[0];
        const no = m.outcomes.find(o => o.label?.toLowerCase() === 'no' || o.side === 'no') || m.outcomes[1];
        return {
            id: m.id,
            title: m.title,
            yesPrice: Number(((yes.price || 0) * 100).toFixed(2)),
            noPrice: Number(((no.price || 0) * 100).toFixed(2)),
            volume: m.volume || 0,
        };
    }).filter(Boolean);
    console.log(`  Polymarket: ${markets.length} markets fetched`);
    return markets;
}

function search(markets, terms, titleField = 'title') {
    const lowerTerms = terms.map(t => t.toLowerCase());
    return markets.filter(m => {
        const text = (m[titleField] + ' ' + (m.sub || '')).toLowerCase();
        return lowerTerms.every(t => text.includes(t));
    }).sort((a, b) => (b.volume || 0) - (a.volume || 0));
}

function computeEdge(polyYes, polyNo, kalshiBid, kalshiAsk) {
    // Strat 1: Buy YES Poly + Buy NO Kalshi
    // NO Kalshi cost = 100 - yesBid (only if yesBid > 0)
    const noKalshiCost = kalshiBid > 0 ? (100 - kalshiBid) : 999;
    const s1Cost = polyYes + noKalshiCost;
    const s1Raw = 100 - s1Cost;

    // Strat 2: Buy YES Kalshi + Buy NO Poly
    const s2Cost = kalshiAsk + polyNo;
    const s2Raw = 100 - s2Cost;

    // Fees: Kalshi tiered + Poly 2c conservative
    const kFee1 = kalshiFee(noKalshiCost);
    const kFee2 = kalshiFee(kalshiAsk);
    const pFee = 2.0;

    return {
        strat1: { cost: s1Cost, raw: s1Raw, net: s1Raw - kFee1 - pFee, desc: `Buy YES Poly @${polyYes}c + Buy NO Kalshi @${noKalshiCost}c` },
        strat2: { cost: s2Cost, raw: s2Raw, net: s2Raw - kFee2 - pFee, desc: `Buy YES Kalshi @${kalshiAsk}c + Buy NO Poly @${polyNo}c` },
    };
}

function kalshiFee(p) {
    p = Math.round(p);
    if (p <= 1 || p >= 99) return 0;
    if (p <= 5 || p >= 95) return 1.5;
    if (p <= 10 || p >= 90) return 2.0;
    if (p <= 25 || p >= 75) return 2.5;
    if (p <= 49 || p >= 51) return 3.0;
    return 3.5;
}

const TOPICS = [
    { name: 'Iran / Strait of Hormuz', poly: ['iran'], kalshi: ['iran'] },
    { name: 'Iran Hormuz', poly: ['hormuz'], kalshi: ['hormuz'] },
    { name: 'Fed rate decision', poly: ['fed'], kalshi: ['fed'] },
    { name: 'Recession', poly: ['recession'], kalshi: ['recession'] },
    { name: 'Bitcoin price', poly: ['bitcoin'], kalshi: ['bitcoin'] },
    { name: 'Government shutdown', poly: ['shutdown'], kalshi: ['shutdown'] },
    { name: 'Trump impeach', poly: ['impeach'], kalshi: ['impeach'] },
    { name: 'TikTok', poly: ['tiktok'], kalshi: ['tiktok'] },
    { name: 'Ukraine ceasefire', poly: ['ukraine'], kalshi: ['ukraine'] },
    { name: 'Tariff', poly: ['tariff'], kalshi: ['tariff'] },
    { name: 'GDP', poly: ['gdp'], kalshi: ['gdp'] },
    { name: 'CPI inflation', poly: ['cpi'], kalshi: ['cpi'] },
    { name: 'S&P 500', poly: ['s&p'], kalshi: ['s&p'] },
    { name: 'Pope', poly: ['pope'], kalshi: ['pope'] },
    { name: 'Premier League', poly: ['premier league'], kalshi: ['premier league'] },
    { name: 'Champions League', poly: ['champions league'], kalshi: ['champions league'] },
    { name: 'NBA', poly: ['nba'], kalshi: ['nba'] },
    { name: 'NHL', poly: ['nhl'], kalshi: ['nhl'] },
    { name: 'Arnold Palmer', poly: ['arnold palmer'], kalshi: ['arnold palmer'] },
    { name: 'NCAA March Madness', poly: ['march madness'], kalshi: ['march madness'] },
    { name: 'Tesla', poly: ['tesla'], kalshi: ['tesla'] },
    { name: 'OpenAI', poly: ['openai'], kalshi: ['openai'] },
    { name: 'SpaceX', poly: ['spacex'], kalshi: ['spacex'] },
];

async function main() {
    console.log('=== FAST TOPIC SCAN WITH LIVE BID/ASK ===\n');

    console.log('Fetching all markets...');
    const [allKalshi, allPoly] = await Promise.all([fetchAllKalshi(), fetchAllPoly()]);
    console.log();

    const allEdges = [];

    for (const topic of TOPICS) {
        const polyHits = search(allPoly, topic.poly, 'title').slice(0, 15);
        const kalshiHits = search(allKalshi, topic.kalshi, 'title').slice(0, 15);

        if (polyHits.length === 0 || kalshiHits.length === 0) continue;

        console.log(`\n${'='.repeat(70)}`);
        console.log(`${topic.name}: ${polyHits.length} Poly x ${kalshiHits.length} Kalshi`);
        console.log('='.repeat(70));

        console.log('\n  Poly (top 5):');
        for (const m of polyHits.slice(0, 5)) {
            console.log(`    YES:${m.yesPrice}c NO:${m.noPrice}c vol:${m.volume.toFixed(0)} | "${m.title.slice(0, 75)}"`);
        }

        console.log('\n  Kalshi (top 5):');
        for (const m of kalshiHits.slice(0, 5)) {
            console.log(`    bid:${m.yesBid}c ask:${m.yesAsk}c spr:${m.yesAsk - m.yesBid}c vol:${m.volume} | "${m.title.slice(0, 55)}" [${m.sub.slice(0, 25)}]`);
        }

        // Cross-compare: find pairs where titles share 3+ significant words
        console.log('\n  Potential pairs:');
        let found = 0;
        for (const pm of polyHits) {
            for (const km of kalshiHits) {
                const pWords = pm.title.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(w => w.length > 3);
                const kWords = (km.title + ' ' + km.sub).toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(w => w.length > 3);
                const shared = pWords.filter(w => kWords.includes(w));
                if (shared.length < 3) continue;

                const edge = computeEdge(pm.yesPrice, pm.noPrice, km.yesBid, km.yesAsk);
                const best = edge.strat1.net > edge.strat2.net ? edge.strat1 : edge.strat2;

                const tag = best.net > 0 ? '>>> LIVE EDGE <<<' : best.raw > -3 ? '~ close ~' : '';
                if (best.raw < -10) continue; // skip obviously bad pairs

                found++;
                console.log(`    ${tag} raw:${best.raw.toFixed(1)}c net:${best.net.toFixed(1)}c`);
                console.log(`      P: YES:${pm.yesPrice}c NO:${pm.noPrice}c | "${pm.title.slice(0, 70)}"`);
                console.log(`      K: bid:${km.yesBid}c ask:${km.yesAsk}c | "${km.title.slice(0, 50)}" [${km.sub.slice(0, 25)}]`);
                console.log(`      ${best.desc}`);
                console.log(`      shared: [${shared.join(', ')}]`);

                if (best.net > 0) {
                    allEdges.push({
                        topic: topic.name,
                        polyTitle: pm.title,
                        kalshiTitle: km.title + (km.sub ? ' - ' + km.sub : ''),
                        polyYes: pm.yesPrice, polyNo: pm.noPrice,
                        kalshiBid: km.yesBid, kalshiAsk: km.yesAsk, kalshiSpread: km.yesAsk - km.yesBid,
                        kalshiVol: km.volume, polyVol: pm.volume,
                        rawEdge: best.raw, netEdge: best.net,
                        strategy: best.desc,
                    });
                }
            }
        }
        if (found === 0) console.log('    (no matching pairs found)');
    }

    // Summary
    console.log('\n\n' + '='.repeat(70));
    console.log('SUMMARY: LIVE EDGES FOUND');
    console.log('='.repeat(70));
    if (allEdges.length === 0) {
        console.log('No live edges found across all topics.');
    } else {
        allEdges.sort((a, b) => b.netEdge - a.netEdge);
        for (const e of allEdges) {
            console.log(`\n[${e.topic}] Net: ${e.netEdge.toFixed(1)}c | Raw: ${e.rawEdge.toFixed(1)}c | KSpread: ${e.kalshiSpread}c`);
            console.log(`  P: "${e.polyTitle.slice(0, 80)}" [vol:${e.polyVol.toFixed(0)}]`);
            console.log(`  K: "${e.kalshiTitle.slice(0, 80)}" [vol:${e.kalshiVol}]`);
            console.log(`  ${e.strategy}`);
        }
    }
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
