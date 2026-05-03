/**
 * Entry point for the Polymarket-Kalshi arbitrage bot
 */

import 'dotenv/config';
import { config } from '../config.js';
import { ArbitrageBot } from './bot.js';

async function main() {
    console.clear();
    console.log('POLYMARKET-KALSHI CROSS-EXCHANGE ARBITRAGE BOT\n');
    console.log(`Mode: ${config.dryRun ? 'DRY RUN (paper)' : 'LIVE'} | Trading: ${config.tradingMode} | Discovery: ${config.autoDiscover ? 'AUTO' : 'SINGLE'}\n`);

    // Validate configuration
    if (!config.autoDiscover && (!config.polymarketUrl || !config.kalshiUrl)) {
        console.error('Error: Configure market URLs in config.js or enable autoDiscover');
        process.exit(1);
    }

    if (!config.dryRun) {
        if (!config.polymarketPrivateKey || !config.kalshiApiKey || !config.kalshiApiSecret) {
            console.error('Error: API credentials required for live trading');
            console.error('   Set dryRun: true in config.js for testing without credentials');
            process.exit(1);
        }
    }

    const bot = new ArbitrageBot(config);

    // Handle graceful shutdown
    process.on('SIGINT', () => {
        bot.stop();
        process.exit(0);
    });
    process.on('SIGTERM', () => {
        bot.stop();
        process.exit(0);
    });

    try {
        await bot.start();
    } catch (error) {
        console.error('Fatal error:', error.message);
        console.error(error.stack);
        process.exit(1);
    }
}

main();
