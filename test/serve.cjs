/*
 * 零依赖静态文件服务器，用于在本机浏览器打开游戏页面。
 *   node test/serve.cjs [port] [root]
 * 默认端口 8123，根目录为仓库根（本文件上一级）。
 * 也被 test/browser-probe.cjs 以编程方式复用（startServer()）。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.cjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.md': 'text/markdown; charset=utf-8'
};

function startServer(root, port) {
    root = root || path.join(__dirname, '..');
    // 显式传 0 表示由操作系统分配临时端口（探针使用）；未传才用默认 8123。
    port = (port === undefined || port === null || port === '') ? 8123 : Number(port);

    const server = http.createServer((req, res) => {
        try {
            const url = new URL(req.url, 'http://127.0.0.1');
            let rel = decodeURIComponent(url.pathname);
            if (rel === '/') rel = '/index.html';
            // 防路径穿越：规范化后必须仍在 root 内。
            const filePath = path.normalize(path.join(root, rel));
            if (!filePath.startsWith(path.normalize(root) + path.sep) && filePath !== path.normalize(root)) {
                res.writeHead(403); res.end('Forbidden'); return;
            }
            fs.stat(filePath, (err, st) => {
                if (err || !st.isFile()) { res.writeHead(404); res.end('Not found: ' + rel); return; }
                const ext = path.extname(filePath).toLowerCase();
                res.writeHead(200, {
                    'Content-Type': MIME[ext] || 'application/octet-stream',
                    'Cache-Control': 'no-store'
                });
                fs.createReadStream(filePath).pipe(res);
            });
        } catch (e) {
            res.writeHead(500); res.end(String(e));
        }
    });

    return new Promise((resolve, reject) => {
        server.on('error', reject);
        server.listen(port, '127.0.0.1', () => resolve({
            server,
            port: server.address().port,
            url: 'http://127.0.0.1:' + server.address().port + '/index.html',
            close: () => new Promise((r) => server.close(r))
        }));
    });
}

if (require.main === module) {
    const port = process.argv[2] || 8123;
    startServer(null, port).then((s) => {
        console.log('Choppy 演示服务器已启动: ' + s.url);
        console.log('按 Ctrl+C 停止。');
        const shutdown = () => { s.close().then(() => process.exit(0)); };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
    }).catch((err) => { console.error('服务器启动失败:', err); process.exit(1); });
}

module.exports = { startServer };
