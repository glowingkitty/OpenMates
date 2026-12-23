// scripts/apple_real_app_start_server.mjs
//
// HTTPS server for the real-app start check (scripts/apple_real_app_start.sh):
// serves one built web app (adapter-static output) on the CI runner under the
// app's own host name, so the unmodified Debug app in the simulator loads it with
// its service worker exactly as it loads the dev web app. The runner's /etc/hosts
// points the OpenMates host names here, so nothing reaches a real server: API
// calls get 503 (a signed-out start screen needs no API).
//
// Usage: node apple_real_app_start_server.mjs <site-dir-or-symlink> <cert.pem> <key.pem> [port]
// The site directory is resolved on every request, so the script switches the
// served version (previous build, then this build) by moving a symlink.

import { createServer } from 'node:https';
import { readFileSync, statSync, createReadStream, realpathSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const [site, cert, key, port = '443'] = process.argv.slice(2);
if (!site || !cert || !key) {
	console.error('usage: apple_real_app_start_server.mjs <site> <cert> <key> [port]');
	process.exit(2);
}

const WEB_HOST = 'app.dev.openmates.org';
const TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json',
	'.webmanifest': 'application/manifest+json',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.ico': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.wasm': 'application/wasm',
	'.txt': 'text/plain; charset=utf-8',
	'.xml': 'application/xml',
	'.mp3': 'audio/mpeg',
	'.mp4': 'video/mp4'
};

let requests = 0;

function send(res, status, file) {
	const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
	const immutable = file.includes('/_app/immutable/');
	res.writeHead(status, {
		'Content-Type': type,
		'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
	});
	createReadStream(file).pipe(res);
}

createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
	requests += 1;
	const host = (req.headers.host ?? '').split(':')[0].toLowerCase();
	const path = decodeURIComponent(new URL(req.url ?? '/', 'https://x').pathname);
	// One line per request (time, status, duration, host, path; no query or headers):
	// shows what a start waited for and whether the service worker answered instead.
	const began = Date.now();
	res.on('finish', () => {
		console.log(`${new Date(began).toISOString()} ${res.statusCode} ${Date.now() - began}ms ${host} ${path}`);
	});
	if (host !== WEB_HOST || path.startsWith('/v1/')) {
		res.writeHead(503, { 'Content-Type': 'text/plain' });
		res.end('runner-local start check: no backend');
		return;
	}
	const root = realpathSync(site);
	const wanted = normalize(join(root, path));
	if (!wanted.startsWith(root)) {
		res.writeHead(400);
		res.end();
		return;
	}
	for (const candidate of [wanted, join(wanted, 'index.html')]) {
		try {
			if (statSync(candidate).isFile()) return send(res, 200, candidate);
		} catch {
			// Not this candidate; the next one or the SPA fallback below.
		}
	}
	// Missing compiled files stay errors (as on the real host); routes get the app.
	if (path.startsWith('/_app/') || extname(path)) {
		res.writeHead(404);
		res.end();
		return;
	}
	send(res, 200, join(root, 'index.html'));
}).listen(Number(port), '127.0.0.1', () => {
	console.log(`real-app start server on ${port} serving ${site}`);
});

process.on('SIGTERM', () => {
	console.log(`real-app start server: ${requests} requests`);
	process.exit(0);
});
