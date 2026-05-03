/**
 * Express + Socket.io web dashboard for the Polymarket-Kalshi arb bot.
 * Serves on port 8060 (configurable).
 *
 * Can run standalone (reads CSV data) or imported by the bot for live state.
 *
 * SECURITY: Binds to 127.0.0.1 by default. The dashboard exposes capital exposure,
 * open positions, and unauthenticated start-bot / stop-bot Socket.io controls. To
 * access from another machine, use an SSH tunnel:
 *     ssh -L 8060:localhost:8060 user@host
 * Set DASHBOARD_HOST=0.0.0.0 only if you have placed your own auth proxy / firewall
 * in front of this process.
 */

import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { config } from './config.js';
import { PositionTracker } from './src/position_tracker.js';
import { ArbitrageBot } from './src/bot.js';

const PORT = config.dashboardPort || 8060;
const HOST = process.env.DASHBOARD_HOST || '127.0.0.1';

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);

// Start bot in background (dashboard + bot in one process for VPS simplicity)
let bot = null;
try {
    bot = new ArbitrageBot(config);
} catch (e) {
    console.warn(`[DASHBOARD] Bot init failed (${e.message}), running dashboard-only mode`);
}

const tracker = new PositionTracker(config.dataDir || './data');

// Serve dashboard HTML
app.get('/', (req, res) => {
    res.send(getDashboardHTML());
});

// API endpoints
app.get('/api/state', (req, res) => {
    res.json(bot ? bot.getState() : { running: false, lastScan: null });
});

app.get('/api/positions', (req, res) => {
    res.json(tracker.getAllPositions());
});

app.get('/api/positions/open', (req, res) => {
    res.json(tracker.getOpenPositions());
});

app.get('/api/summary', (req, res) => {
    res.json(tracker.getSummary());
});

// Push updates to connected clients every poll
if (bot) {
    setInterval(() => {
        const state = bot.getState();
        io.emit('update', state);
    }, 5000);
}

// Socket.io connection
io.on('connection', (socket) => {
    console.log(`[DASHBOARD] Client connected`);
    if (bot) socket.emit('update', bot.getState());

    socket.on('start-bot', async () => {
        if (bot && !bot.pollInterval) {
            await bot.start();
            socket.emit('status', { message: 'Bot started' });
        }
    });

    socket.on('stop-bot', () => {
        if (bot) {
            bot.stop();
            socket.emit('status', { message: 'Bot stopped' });
        }
    });
});

// Start server
httpServer.listen(PORT, HOST, () => {
    console.log(`[DASHBOARD] Running at http://${HOST}:${PORT}`);
    if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
        console.warn(
            `[DASHBOARD] WARNING: bound to ${HOST} (non-localhost). The dashboard has no built-in ` +
            `authentication. Anyone who can reach this address can read positions and start/stop ` +
            `the bot. Place this behind an auth proxy / firewall, or unset DASHBOARD_HOST.`
        );
    }

    // Start bot if available
    if (bot) {
        bot.start().catch(e => console.error(`[BOT ERROR] ${e.message}`));
    }
});

function getDashboardHTML() {
    return `<!DOCTYPE html>
<html>
<head>
    <title>Polymarket-Kalshi Arb Dashboard</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: 'Segoe UI', system-ui, sans-serif; background: #0a0e17; color: #e0e6ed; }
        .header { background: #111827; padding: 16px 24px; border-bottom: 1px solid #1f2937; display: flex; justify-content: space-between; align-items: center; }
        .header h1 { font-size: 18px; color: #60a5fa; }
        .header .status { font-size: 13px; }
        .status-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
        .status-dot.running { background: #34d399; }
        .status-dot.stopped { background: #f87171; }
        .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; padding: 20px; }
        .card { background: #111827; border: 1px solid #1f2937; border-radius: 8px; padding: 16px; }
        .card h2 { font-size: 13px; text-transform: uppercase; color: #6b7280; margin-bottom: 12px; letter-spacing: 0.5px; }
        .metric { font-size: 28px; font-weight: 700; color: #f9fafb; }
        .metric.green { color: #34d399; }
        .metric.red { color: #f87171; }
        .metric.blue { color: #60a5fa; }
        .sub { font-size: 12px; color: #6b7280; margin-top: 4px; }
        .full-width { grid-column: 1 / -1; }
        table { width: 100%; border-collapse: collapse; font-size: 13px; }
        th { text-align: left; padding: 8px 12px; color: #9ca3af; border-bottom: 1px solid #1f2937; font-weight: 500; }
        td { padding: 8px 12px; border-bottom: 1px solid #111827; }
        tr:hover { background: #1f2937; }
        .badge { padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 600; }
        .badge.open { background: #064e3b; color: #34d399; }
        .badge.closed { background: #1f2937; color: #6b7280; }
        .badge.dry { background: #1e3a5f; color: #60a5fa; }
        .controls { display: flex; gap: 8px; }
        .btn { padding: 6px 16px; border: none; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 500; }
        .btn-start { background: #065f46; color: #34d399; }
        .btn-stop { background: #7f1d1d; color: #f87171; }
        .btn:hover { opacity: 0.8; }
        #last-update { font-size: 11px; color: #4b5563; }
    </style>
</head>
<body>
    <div class="header">
        <div>
            <h1>Polymarket-Kalshi Arbitrage</h1>
            <span id="last-update"></span>
        </div>
        <div style="display:flex; align-items:center; gap:16px;">
            <div class="status">
                <span class="status-dot stopped" id="status-dot"></span>
                <span id="status-text">Connecting...</span>
            </div>
            <div class="controls">
                <button class="btn btn-start" onclick="startBot()">Start</button>
                <button class="btn btn-stop" onclick="stopBot()">Stop</button>
            </div>
        </div>
    </div>

    <div class="grid">
        <div class="card">
            <h2>Total Exposure</h2>
            <div class="metric blue" id="total-exposure">$0</div>
            <div class="sub" id="exposure-detail">Poly: $0 | Kalshi: $0</div>
        </div>
        <div class="card">
            <h2>Open Positions</h2>
            <div class="metric" id="open-positions">0</div>
            <div class="sub" id="open-exposure">$0 deployed</div>
        </div>
        <div class="card">
            <h2>Realized P&L</h2>
            <div class="metric green" id="realized-pnl">0.00c</div>
            <div class="sub" id="closed-count">0 closed trades</div>
        </div>
        <div class="card">
            <h2>Scans</h2>
            <div class="metric" id="scan-count">0</div>
            <div class="sub" id="scan-detail">0 matched pairs</div>
        </div>

        <div class="card full-width">
            <h2>Active Opportunities</h2>
            <table>
                <thead>
                    <tr><th>Outcome</th><th>Strategy</th><th>Net Edge</th><th>Raw</th><th>Fees</th><th>Volume</th></tr>
                </thead>
                <tbody id="opps-body">
                    <tr><td colspan="6" style="color:#4b5563">Waiting for data...</td></tr>
                </tbody>
            </table>
        </div>

        <div class="card full-width">
            <h2>Open Positions</h2>
            <table>
                <thead>
                    <tr><th>#</th><th>Outcome</th><th>Poly Side</th><th>Kalshi Side</th><th>Fill Prices</th><th>Size</th><th>Net Edge</th><th>Opened</th></tr>
                </thead>
                <tbody id="positions-body">
                    <tr><td colspan="8" style="color:#4b5563">No open positions</td></tr>
                </tbody>
            </table>
        </div>

        <div class="card full-width">
            <h2>Capital Utilization</h2>
            <div style="display:flex; gap:24px; margin-top:8px;">
                <div>
                    <div class="sub">Polymarket</div>
                    <div style="background:#1f2937; border-radius:4px; height:24px; width:300px; margin-top:4px;">
                        <div id="poly-bar" style="background:#3b82f6; height:100%; border-radius:4px; width:50%; transition:width 0.3s;"></div>
                    </div>
                    <div class="sub" id="poly-pct">50%</div>
                </div>
                <div>
                    <div class="sub">Kalshi</div>
                    <div style="background:#1f2937; border-radius:4px; height:24px; width:300px; margin-top:4px;">
                        <div id="kalshi-bar" style="background:#8b5cf6; height:100%; border-radius:4px; width:50%; transition:width 0.3s;"></div>
                    </div>
                    <div class="sub" id="kalshi-pct">50%</div>
                </div>
            </div>
        </div>
    </div>

    <script src="/socket.io/socket.io.js"></script>
    <script>
        const socket = io();

        socket.on('connect', () => {
            document.getElementById('status-text').textContent = 'Connected';
        });

        socket.on('disconnect', () => {
            document.getElementById('status-text').textContent = 'Disconnected';
            document.getElementById('status-dot').className = 'status-dot stopped';
        });

        socket.on('update', (state) => {
            const dot = document.getElementById('status-dot');
            const text = document.getElementById('status-text');

            if (state.running) {
                dot.className = 'status-dot running';
                text.textContent = state.config?.dryRun ? 'Running (DRY RUN)' : 'Running (LIVE)';
            } else {
                dot.className = 'status-dot stopped';
                text.textContent = 'Stopped';
            }

            document.getElementById('scan-count').textContent = state.scanCount || 0;
            document.getElementById('last-update').textContent = state.lastScan?.timestamp
                ? 'Last scan: ' + new Date(state.lastScan.timestamp).toLocaleTimeString()
                : '';

            if (state.lastScan) {
                const s = state.lastScan;
                document.getElementById('scan-detail').textContent = s.matchedPairs + ' matched pairs | ' + s.scanDurationMs + 'ms';

                // Exposure
                const exp = s.exposure || {};
                document.getElementById('total-exposure').textContent = '$' + (exp.total || 0).toFixed(0);
                document.getElementById('exposure-detail').textContent = 'Poly: $' + (exp.polymarket || 0).toFixed(0) + ' | Kalshi: $' + (exp.kalshi || 0).toFixed(0);

                // Summary
                const sum = s.summary || {};
                document.getElementById('open-positions').textContent = sum.openCount || 0;
                document.getElementById('open-exposure').textContent = '$' + (sum.openExposureUsd || 0).toFixed(2) + ' deployed';
                const pnl = (sum.totalRealizedPnlCents || 0);
                const pnlEl = document.getElementById('realized-pnl');
                pnlEl.textContent = pnl.toFixed(2) + 'c';
                pnlEl.className = 'metric ' + (pnl >= 0 ? 'green' : 'red');
                document.getElementById('closed-count').textContent = (sum.closedCount || 0) + ' closed trades';

                // Capital bars
                const cap = s.capitalStatus || {};
                document.getElementById('poly-bar').style.width = (cap.polymarketPct || 50) + '%';
                document.getElementById('poly-pct').textContent = (cap.polymarketPct || 50) + '% ($' + (cap.polymarket || 0).toFixed(0) + ')';
                document.getElementById('kalshi-bar').style.width = (cap.kalshiPct || 50) + '%';
                document.getElementById('kalshi-pct').textContent = (cap.kalshiPct || 50) + '% ($' + (cap.kalshi || 0).toFixed(0) + ')';

                // Opportunities table
                const opps = s.opportunities || [];
                const oppsBody = document.getElementById('opps-body');
                if (opps.length === 0) {
                    oppsBody.innerHTML = '<tr><td colspan="6" style="color:#4b5563">No opportunities found</td></tr>';
                } else {
                    oppsBody.innerHTML = opps.map(o => '<tr>' +
                        '<td>' + esc(o.outcome) + '</td>' +
                        '<td style="font-size:12px">' + esc(o.description) + '</td>' +
                        '<td style="color:#34d399;font-weight:600">' + o.netEdgeCents.toFixed(2) + 'c</td>' +
                        '<td>' + o.profit.toFixed(2) + 'c</td>' +
                        '<td style="color:#f87171">' + o.totalFeeCents.toFixed(2) + 'c</td>' +
                        '<td>$' + (o.totalVolume || 0).toLocaleString() + '</td>' +
                        '</tr>').join('');
                }

                // Positions table
                const positions = s.openPositions || [];
                const posBody = document.getElementById('positions-body');
                if (positions.length === 0) {
                    posBody.innerHTML = '<tr><td colspan="8" style="color:#4b5563">No open positions</td></tr>';
                } else {
                    posBody.innerHTML = positions.map(p => '<tr>' +
                        '<td>' + p.id + '</td>' +
                        '<td>' + esc(p.outcome) + '</td>' +
                        '<td>' + p.polySide + '</td>' +
                        '<td>' + p.kalshiSide + '</td>' +
                        '<td>P:' + p.polyFillPrice + 'c / K:' + p.kalshiFillPrice + 'c</td>' +
                        '<td>$' + p.quantityUsd.toFixed(2) + '</td>' +
                        '<td style="color:#34d399">' + p.netEdgeCents.toFixed(2) + 'c</td>' +
                        '<td style="font-size:11px">' + new Date(p.openedAt).toLocaleString() + '</td>' +
                        '</tr>').join('');
                }
            }
        });

        function startBot() { socket.emit('start-bot'); }
        function stopBot() { socket.emit('stop-bot'); }
        function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
    </script>
</body>
</html>`;
}
