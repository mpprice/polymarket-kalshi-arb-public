#!/usr/bin/env node
/**
 * Direct check: Iran/Hormuz and other high-volume known overlapping markets.
 * No LLM needed — manual matching with live bid/ask.
 */
import pmxt from 'pmxtjs';

const TOPICS = [
    { name: 'Iran Hormuz', polySearch: 'iran hormuz', kalshiSearch: 'hormuz' },
    { name: 'Iran strike', polySearch: 'iran strike', kalshiSearch: 'iran strike' },
    { name: 'Iran Israel', polySearch: 'iran israel', kalshiSearch: 'iran israel' },
    { name: 'Fed rate March', polySearch: 'fed rate march', kalshiSearch: 'fed rate' },
    { name: 'Fed rate 2026', polySearch: 'fed rate cut 2026', kalshiSearch: 'fed rate' },
    { name: 'Recession 2026', polySearch: 'recession 2026', kalshiSearch: 'recession' },
    { name: 'Bitcoin 150k', polySearch: 'bitcoin 150', kalshiSearch: 'bitcoin' },
    { name: 'Bitcoin 200k', polySearch: 'bitcoin 200', kalshiSearch: 'bitcoin' },
    { name: 'Trump impeach', polySearch: 'trump impeach', kalshiSearch: 'impeach' },
    { name: 'Government shutdown', polySearch: 'government shutdown', kalshiSearch: 'government shutdown' },
    { name: 'TikTok ban', polySearch: 'tiktok ban', kalshiSearch: 'tiktok' },
    { name: 'Man City relegated', polySearch: 'man city relegate', kalshiSearch: 'man city relegate' },
    { name: 'Pope', polySearch: 'pope', kalshiSearch: 'pope' },
    { name: 'Ukraine ceasefire', polySearch: 'ukraine ceasefire', kalshiSearch: 'ukraine ceasefire' },
    { name: 'Russia Ukraine', polySearch: 'russia ukraine', kalshiSearch: 'russia ukraine' },
    { name: 'Tariff China', polySearch: 'tariff china', kalshiSearch: 'tariff china' },
    { name: 'S&P 500', polySearch: 's&p 500', kalshiSearch: 's&p 500' },
    { name: 'GDP 2026', polySearch: 'gdp 2026', kalshiSearch: 'gdp' },
    { name: 'CPI', polySearch: 'cpi', kalshiSearch: 'cpi' },
];

async function getKalshiBidAsk(ticker) {
    try {
        const resp = await fetch(`https://api.elections.kalshi.com/trade-api/v2/markets/${ticker}`);
        const data = await resp.json();
        const m = data.market;
        if (!m) return null;
        return {
            yesBid: m.yes_bid || 0,
            yesAsk: m.yes_ask || 0,
            spread: (m.yes_ask || 0) - (m.yes_bid || 0),
            volume: m.volume || 0,
            oi: m.open_interest || 0,
        };
    } catch {
        return null;
    }
}

async function searchKalshiDirect(query, limit = 20) {
    // Kalshi doesn't have a search endpoint in trade API, so fetch and filter
    const markets = [];
    const tokens = query.toLowerCase().split(' ');

    let cursor = null;
    for (let page = 0; page < 5; page++) {
        const url = new URL('https://api.elections.kalshi.com/trade-api/v2/markets');
        url.searchParams.set('limit', '1000');
        url.searchParams.set('status', 'open');
        if (cursor) url.searchParams.set('cursor', cursor);

        const resp = await fetch(url.toString());
        if (!resp.ok) break;
        const data = await resp.json();
        if (!data.markets) break;

        for (const m of data.markets) {
            if (m.ticker?.includes('KXMVE')) continue;
            const title = (m.title + ' ' + (m.yes_sub_title || '')).toLowerCase();
            if (tokens.every(t => title.includes(t))) {
                markets.push({
                    ticker: m.ticker,
                    title: m.title,
                    yesSubTitle: m.yes_sub_title || '',
                    yesBid: m.yes_bid || 0,
                    yesAsk: m.yes_ask || 0,
                    spread: (m.yes_ask || 0) - (m.yes_bid || 0),
                    lastPrice: m.last_price || 0,
                    volume: m.volume || 0,
                    oi: m.open_interest || 0,
                });
            }
        }

        cursor = data.cursor;
        if (!cursor || data.markets.length < 1000) break;
    }

    return markets.sort((a, b) => b.volume - a.volume).slice(0, limit);
}

async function main() {
    console.log('=== DIRECT TOPIC-BASED LIVE PRICING CHECK ===\n');

    const poly = new pmxt.polymarket();

    for (const topic of TOPICS) {
        console.log(`\n${'='.repeat(60)}`);
        console.log(`TOPIC: ${topic.name}`);
        console.log('='.repeat(60));

        // Fetch Polymarket
        let polyMarkets = [];
        try {
            const raw = await poly.searchMarkets(topic.polySearch);
            polyMarkets = raw.slice(0, 8).map(m => {
                if (!m.outcomes || m.outcomes.length < 2) return null;
                const yes = m.outcomes.find(o => o.label?.toLowerCase() === 'yes' || o.side === 'yes') || m.outcomes[0];
                const no = m.outcomes.find(o => o.label?.toLowerCase() === 'no' || o.side === 'no') || m.outcomes[1];
                return {
                    title: m.title,
                    yesPrice: Number(((yes.price || 0) * 100).toFixed(2)),
                    noPrice: Number(((no.price || 0) * 100).toFixed(2)),
                    volume: m.volume || 0,
                };
            }).filter(Boolean);
        } catch (e) {
            console.log(`  Poly search error: ${e.message?.slice(0, 60)}`);
        }

        if (polyMarkets.length === 0) {
            console.log('  No Poly markets found');
            continue;
        }

        console.log(`\n  POLYMARKET (${polyMarkets.length}):`);
        for (const m of polyMarkets) {
            console.log(`    YES:${m.yesPrice}c NO:${m.noPrice}c vol:${m.volume.toFixed(0)} | "${m.title.slice(0, 75)}"`);
        }

        // Fetch Kalshi
        const kalshiMarkets = await searchKalshiDirect(topic.kalshiSearch, 8);

        if (kalshiMarkets.length === 0) {
            console.log('  No Kalshi markets found');
            continue;
        }

        console.log(`\n  KALSHI (${kalshiMarkets.length}):`);
        for (const m of kalshiMarkets) {
            const label = m.yesSubTitle ? ` [${m.yesSubTitle.slice(0, 30)}]` : '';
            console.log(`    bid:${m.yesBid}c ask:${m.yesAsk}c spr:${m.spread}c vol:${m.volume} | "${m.title.slice(0, 60)}"${label}`);
        }

        // Try to find matching pairs and compute edges
        console.log(`\n  CROSS-CHECK:`);
        for (const pm of polyMarkets) {
            for (const km of kalshiMarkets) {
                // Quick title similarity check
                const pTokens = pm.title.toLowerCase().split(/\s+/);
                const kTokens = (km.title + ' ' + km.yesSubTitle).toLowerCase().split(/\s+/);
                const shared = pTokens.filter(t => t.length > 3 && kTokens.includes(t));
                if (shared.length < 3) continue;

                // Compute real edge using bid/ask
                // Strat 1: Buy YES Poly + Buy NO Kalshi (NO ask = 100 - yesBid)
                const kalshiNoCost = km.yesBid > 0 ? (100 - km.yesBid) : 100;
                const strat1Cost = pm.yesPrice + kalshiNoCost;
                const strat1Edge = 100 - strat1Cost;

                // Strat 2: Buy YES Kalshi + Buy NO Poly
                const strat2Cost = km.yesAsk + pm.noPrice;
                const strat2Edge = 100 - strat2Cost;

                const bestEdge = Math.max(strat1Edge, strat2Edge);
                if (bestEdge > -10) { // show anything close
                    const tag = bestEdge > 0 ? '>>> EDGE' : '    no edge';
                    console.log(`    ${tag} (${bestEdge.toFixed(1)}c raw): P:"${pm.title.slice(0, 50)}" <-> K:"${km.title.slice(0, 40)} ${km.yesSubTitle.slice(0, 20)}"`);
                    console.log(`      P YES:${pm.yesPrice}c NO:${pm.noPrice}c | K bid:${km.yesBid}c ask:${km.yesAsk}c`);
                }
            }
        }
    }
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
