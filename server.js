#!/usr/bin/env node
/*
 * Zero-dependency static server for Skyfield.
 *
 *   node server.js [--port 4173] [--host 127.0.0.1]
 *
 * Serves the repository root (never dotfiles) with sensible MIME types and a
 * tiny /api/health endpoint. Also exported for tests.
 */
import http from 'node:http';
import { createReadStream, readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
let VERSION = '0.0.0';
try {
  VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
} catch { /* keep the fallback version */ }

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json'
};

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' blob:",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

function sendText(res, status, body, extra = {}) {
  const payload = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': payload.length,
    'X-Content-Type-Options': 'nosniff',
    ...extra
  });
  res.end(payload);
}

function sendJson(res, status, value) {
  const payload = Buffer.from(JSON.stringify(value), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(payload);
}

export function createServer({ root = ROOT } = {}) {
  const base = path.resolve(root);

  return http.createServer(async (req, res) => {
    try {
      const method = req.method || 'GET';
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, 'Method not allowed\n', { Allow: 'GET, HEAD' });
        return;
      }

      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
      } catch {
        sendText(res, 400, 'Bad request\n');
        return;
      }

      if (pathname === '/api/health') {
        sendJson(res, 200, { ok: true, name: 'skyfield', version: VERSION });
        return;
      }
      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { ok: false, error: 'not found' });
        return;
      }

      if (pathname.includes('\0')) {
        sendText(res, 400, 'Bad request\n');
        return;
      }
      const relative = pathname.replace(/^\/+/, '');
      const segments = relative.split('/').filter(Boolean);
      if (segments.some((segment) => segment.startsWith('.'))) {
        sendText(res, 404, 'Not found\n');
        return;
      }

      let filePath = path.resolve(base, relative || 'index.html');
      if (filePath !== base && !filePath.startsWith(base + path.sep)) {
        sendText(res, 403, 'Forbidden\n');
        return;
      }

      let stat;
      try {
        stat = await fs.stat(filePath);
        if (stat.isDirectory()) {
          filePath = path.join(filePath, 'index.html');
          stat = await fs.stat(filePath);
        }
      } catch {
        sendText(res, 404, 'Not found\n');
        return;
      }
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) {
        sendText(res, 404, 'Not found\n');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const type = MIME[ext] || 'application/octet-stream';
      const headers = {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
        'Last-Modified': stat.mtime.toUTCString(),
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin'
      };
      if (ext === '.html') headers['Content-Security-Policy'] = CSP;

      res.writeHead(200, headers);
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) sendText(res, 500, 'Could not read file\n');
        else res.destroy();
      });
      stream.pipe(res);
    } catch (error) {
      console.error('[server]', error);
      if (!res.headersSent) sendText(res, 500, 'Internal error\n');
      else res.destroy();
    }
  });
}

function parseArgs(argv) {
  const options = {
    port: Number(process.env.PORT) || 4173,
    host: process.env.HOST || '127.0.0.1'
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') {
      const value = Number(argv[++i]);
      if (Number.isInteger(value) && value >= 0 && value <= 65535) options.port = value;
    } else if (arg.startsWith('--port=')) {
      const value = Number(arg.slice(7));
      if (Number.isInteger(value) && value >= 0 && value <= 65535) options.port = value;
    } else if (arg === '--host') {
      options.host = argv[++i] || options.host;
    } else if (arg.startsWith('--host=')) {
      options.host = arg.slice(7) || options.host;
    } else if (/^\d+$/.test(arg)) {
      const value = Number(arg);
      if (value >= 0 && value <= 65535) options.port = value;
    }
  }
  return options;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirect) {
  const options = parseArgs(process.argv.slice(2));
  const server = createServer();
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${options.port} is already in use. Try: node server.js --port ${options.port + 1}`);
    } else {
      console.error(error.message);
    }
    process.exitCode = 1;
  });
  server.listen(options.port, options.host, () => {
    const address = server.address();
    const shownHost = options.host === '0.0.0.0' || options.host === '::' ? '127.0.0.1' : options.host;
    console.log(`\n  Skyfield is growing at http://${shownHost}:${address.port}/\n  Press Ctrl+C to stop.\n`);
  });
  const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
