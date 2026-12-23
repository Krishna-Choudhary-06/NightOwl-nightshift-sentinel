import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NightOwlServer } from './nightowl-server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

const serverLogic = new NightOwlServer();
const port = 3000;

async function processRequest(req: http.IncomingMessage, res: http.ServerResponse, body: any) {
    const url = req.url || '/';
    const mockRes = {
        status: (code: number) => { res.statusCode = code; return mockRes as any; },
        json: (data: any) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(data));
        },
        setHeader: (name: string, value: string) => { res.setHeader(name, value); return mockRes as any; },
        end: (data?: string) => { res.end(data); }
    };
    await serverLogic.handleRequest({ url, method: req.method, body }, mockRes as any);
}

const server = http.createServer(async (req, res) => {
    const url = req.url || '/';

    if (url.startsWith('/api/')) {
        if (req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', async () => {
                try {
                    const parsedBody = body ? JSON.parse(body) : {};
                    await processRequest(req, res, parsedBody);
                } catch (e) {
                    res.statusCode = 400;
                    res.end('Invalid JSON');
                }
            });
        } else {
            await processRequest(req, res, {});
        }
        return;
    }

    // Serve static files safely (prevent path traversal S2083)
    const [urlPath] = url.split('?');
    const relativeRequested = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const realFrontendDir = fs.realpathSync(FRONTEND_DIR);
    const candidatePath = path.resolve(realFrontendDir, relativeRequested);
    if (!candidatePath.startsWith(realFrontendDir + path.sep)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
    }

    let safeFilePath: string;
    try {
        safeFilePath = fs.realpathSync(candidatePath);
    } catch {
        res.statusCode = 404;
        res.end('Not Found');
        return;
    }

    if (!safeFilePath.startsWith(realFrontendDir + path.sep)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
    }

    fs.readFile(safeFilePath, (err, content) => {
        if (err) {
            res.statusCode = err.code === 'ENOENT' ? 404 : 500;
            res.end(err.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error');
            return;
        }
        const ext = path.extname(safeFilePath);
        const contentType = {
            '.html': 'text/html',
            '.js': 'text/javascript',
            '.css': 'text/css',
            '.json': 'application/json'
        }[ext] || 'text/plain';
        res.setHeader('Content-Type', contentType);
        res.end(content);
    });
});

server.listen(port, () => {
    console.log(`NightOwl Dashboard running at http://localhost:${port}`);
});
