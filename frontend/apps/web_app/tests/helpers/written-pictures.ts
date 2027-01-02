/**
 * Stands in for the timeline service while spoken questions are measured: every account gets pictures, so the
 * call model writes their data after its answer, as it does for a real account. What the service does with the data
 * is proven by its own tests and by timeline-service-container.spec.ts.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const PROGRAM = `
import json, os
from http.server import BaseHTTPRequestHandler, HTTPServer
assert os.environ.get('OPENMATES_CI_ISOLATED') == '1'
class Service(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers['content-length']))
        known = self.path == '/internal/v1/cards/written'
        body = json.dumps({'wanted': True}).encode()
        self.send_response(200 if known else 404)
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *_):
        pass
HTTPServer(('127.0.0.1', 8095), Service).serve_forever()
`;

/** Runs inside the API's container of the isolated stack until that is taken down. */
export function wantPictures(root: string): void {
  execFileSync('docker', ['compose', '-f', path.join(root, 'test-results/ci-private/compose.json'), 'exec', '-d', '-T',
    'api', 'python', '-c', PROGRAM], { cwd: root, timeout: 60_000 });
}
