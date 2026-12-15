/**
 * Plain-HTTP forwarding proxy that records every request a CLI process makes.
 *
 * Diagnostic for whole-flow timing specs (cli-post-quantum-flow-timing): point
 * a CLI's OPENMATES_API_URL at `proxy.url` for one untimed invocation and read
 * `proxy.take()` to see which API calls (method, path, status, ms) that flow
 * costs. WebSocket upgrades are piped through and logged as `WS <path>`.
 * Bodies are never read or logged; query strings are dropped from the log.
 */
import http from 'node:http';
import net from 'node:net';

/** `at`: ms from the last take() (≈ process start) to the request; `ms`: its duration. */
export type LoggedRequest = { method: string; path: string; status: number; at: number; ms: number };

export async function startRequestLogProxy(target: string): Promise<{
	url: string;
	take: () => LoggedRequest[];
	close: () => Promise<void>;
}> {
	const upstream = new URL(target);
	if (upstream.protocol !== 'http:') throw new Error(`request-log proxy needs a plain-HTTP API, got ${upstream.protocol}`);
	const port = Number(upstream.port || 80);
	let log: LoggedRequest[] = [];
	let windowStart = performance.now();
	const server = http.createServer((req, res) => {
		const started = performance.now();
		const forward = http.request(
			{ host: upstream.hostname, port, method: req.method, path: req.url, headers: { ...req.headers, host: upstream.host } },
			(answer) => {
				res.writeHead(answer.statusCode ?? 502, answer.headers);
				answer.pipe(res);
				answer.once('end', () => log.push({
					method: req.method ?? '?', path: (req.url ?? '').split('?')[0], status: answer.statusCode ?? 0,
					at: Math.round(started - windowStart),
					ms: Math.round(performance.now() - started),
				}));
			},
		);
		forward.once('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
		req.pipe(forward);
	});
	server.on('upgrade', (req, socket, head) => {
		log.push({ method: 'WS', path: (req.url ?? '').split('?')[0], status: 101, at: Math.round(performance.now() - windowStart), ms: 0 });
		const out = net.connect(port, upstream.hostname, () => {
			const lines = [`${req.method} ${req.url} HTTP/1.1`];
			for (const [name, value] of Object.entries({ ...req.headers, host: upstream.host })) {
				for (const v of Array.isArray(value) ? value : [value]) if (v !== undefined) lines.push(`${name}: ${v}`);
			}
			out.write(`${lines.join('\r\n')}\r\n\r\n`);
			if (head.length) out.write(head);
			out.pipe(socket);
			socket.pipe(out);
		});
		out.once('error', () => socket.destroy());
		socket.once('error', () => out.destroy());
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address() as net.AddressInfo;
	return {
		url: `http://127.0.0.1:${address.port}`,
		take: () => { const taken = log.sort((a, b) => a.at - b.at); log = []; windowStart = performance.now(); return taken; },
		close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
	};
}
