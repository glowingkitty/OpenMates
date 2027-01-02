/**
 * Stands in for the timeline service while questions are measured: every account gets pictures, so the
 * model writes their data with its answer, as it does for a real account. What the service does with the data
 * is proven by its own tests and by timeline-service-container.spec.ts.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const PROGRAM = `
import json, os
from http.server import BaseHTTPRequestHandler, HTTPServer
assert '1' in (os.environ.get('OPENMATES_CI_ISOLATED'), os.environ.get('OPENMATES_CI_REAL_INFERENCE'))
class Service(BaseHTTPRequestHandler):
    def do_POST(self):
        sent = json.loads(self.rfile.read(int(self.headers['content-length'])))
        if sent.get('picture'):
            with open('/tmp/written-pictures', 'a') as file:
                file.write(json.dumps([sent['answer_id'], sent['picture']]) + '\\n')
        known = self.path == '/internal/v1/cards/written'
        body = json.dumps({'wanted': True}).encode()
        self.send_response(200 if known else 404)
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *_):
        pass
HTTPServer(('0.0.0.0', 8095), Service).serve_forever()
`;

/** Fails the test at once when nobody listens, instead of measuring without pictures. */
const LISTENS = `
import socket, time
for _ in range(50):
    try:
        socket.create_connection(('127.0.0.1', 8095), 1).close()
        break
    except OSError:
        time.sleep(0.2)
else:
    raise SystemExit('The stand-in for the timeline service does not listen')
`;

const inApi = (root: string, ...args: string[]): string =>
  execFileSync('docker', ['compose', '-f', path.join(root, 'test-results/ci-private/compose.json'), 'exec', ...args],
    { cwd: root, encoding: 'utf8', timeout: 60_000 });

/** Runs inside the API's container of the isolated stack until that is taken down. */
export function wantPictures(root: string): void {
  inApi(root, '-d', '-T', 'api', 'python', '-c', PROGRAM);
  inApi(root, '-T', 'api', 'python', '-c', LISTENS);
}

/** The data that was handed over so far, by the answer it belongs to. Synthetic questions only. */
export function writtenPictures(root: string): Map<string, Record<string, unknown>> {
  const lines = inApi(root, '-T', 'api', 'sh', '-c', 'cat /tmp/written-pictures 2>/dev/null || true').split('\n').filter(Boolean);
  return new Map(lines.map((line) => JSON.parse(line) as [string, Record<string, unknown>]));
}
