import http from 'node:http';
import { NightOwlServer } from './nightowl-server.js';

async function testServer() {
    const serverLogic = new NightOwlServer();
    const server = http.createServer(async (req, res) => {
        const mockRes = {
            status: (code: number) => { res.statusCode = code; return mockRes; },
            json: (data: any) => {
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify(data));
            },
            setHeader: (name: string, value: string) => { res.setHeader(name, value); return mockRes; },
            end: (data?: string) => { res.end(data); }
        };
        await serverLogic.handleRequest({ url: req.url, method: req.method }, mockRes);
    });

    server.listen(0, async () => {
        const address = server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        const base = `http://localhost:${port}`;

        console.log(`Running integration acceptance tests against test server on port ${port}...`);

        const endpoints = ['/api/overview', '/api/repositories', '/api/issues', '/api/history', '/api/logs'];
        for (const ep of endpoints) {
            try {
                const res = await fetch(base + ep);
                console.log(`GET ${ep}: status ${res.status}`);
            } catch (e: any) {
                console.error(`GET ${ep} failed:`, e.message);
            }
        }

        // Test control operations
        for (const action of ['start', 'pause', 'resume', 'stop']) {
            try {
                const res = await fetch(base + '/api/control', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action })
                });
                console.log(`POST /api/control (${action}): status ${res.status}`);
            } catch (e: any) {
                console.error(`POST /api/control (${action}) failed:`, e.message);
            }
        }

        server.close();
        console.log('Integration acceptance test run completed.');
    });
}

testServer().catch(err => {
    console.error('Acceptance test failed:', err);
    process.exitCode = 1;
});
