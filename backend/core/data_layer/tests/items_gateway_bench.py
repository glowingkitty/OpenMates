"""Benchmark Directus 11.5 against the Rust items gateway on one machine, one database, same requests.

Driven by ``backend/core/data_layer/bench/run_bench.sh``, which installs Postgres and Directus natively,
seeds the database and writes the start scripts named by BENCH_DIRECTUS_START / BENCH_GATEWAY_START.
Both services run natively (no containers) and are started and stopped here, so start time, resident
memory and CPU are read from each service's own process tree.

Phases:
  1. start time: process start to first healthy response, ``--start-runs`` times per backend;
  2. latency: every hot read case plus create/update/delete of the hot collections, warm-up, then
     ``--requests`` interleaved requests per case and backend, ``--runs`` repeated runs;
  3. load: per backend alone (the other stopped), idle memory after a quiet period, then a mixed read
     workload at 1, 8 and 32 worker processes for ``--duration`` seconds: requests/s, latency
     percentiles, errors, RSS peak and average, CPU seconds per 1000 requests.

Environment: the variables of ``items_gateway_support`` (OM_PARITY_DIRECTUS_URL, OPENMATES_DATA_URL,
OPENMATES_DATA_ITEMS_TOKEN, OPENMATES_DATA_ITEMS_WRITE_TOKEN, DATABASE_ADMIN_EMAIL/PASSWORD), plus
BENCH_DIRECTUS_START, BENCH_GATEWAY_START, BENCH_LOG_DIR and optionally BENCH_META (a JSON file with
versions of the stack under test). Tokens are never written to the results or the logs.
"""

from __future__ import annotations

import argparse
import http.client
import json
import multiprocessing as mp
import os
import random
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.parse import urlencode, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

import httpx  # noqa: E402

from items_gateway_bench_report import render_markdown  # noqa: E402
from items_gateway_cases import hot_path_cases  # noqa: E402
from items_gateway_support import DIRECTUS_URL, GATEWAY_URL, admin_token, encode_params  # noqa: E402
from items_gateway_write_cases import minimal_row  # noqa: E402

BACKENDS = ("directus", "rust")
WRITE_COLLECTIONS = ("chats", "messages", "drafts", "embeds", "embed_keys")
CLOCK_TICKS = os.sysconf("SC_CLK_TCK")
PAGE_BYTES = os.sysconf("SC_PAGE_SIZE")
NETWORK_ERRORS = (http.client.HTTPException, OSError)


def percentile(values: list[float], q: float) -> float:
    """Linear-interpolated percentile of a non-empty list, q in 0..1."""
    ordered = sorted(values)
    position = (len(ordered) - 1) * q
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def summarize(values: list[float]) -> dict:
    """Count, mean and p50/p95/p99/max in the unit of the input."""
    if not values:
        return {"n": 0}
    return {"n": len(values), "mean": round(sum(values) / len(values), 3), "p50": round(percentile(values, 0.5), 3),
            "p95": round(percentile(values, 0.95), 3), "p99": round(percentile(values, 0.99), 3),
            "max": round(max(values), 3)}


def base_url(backend: str) -> str:
    return DIRECTUS_URL if backend == "directus" else GATEWAY_URL


def query_path(path: str, params: dict | None) -> str:
    """Request target as the Python adapter sends it (dict filters as JSON, lists repeated)."""
    encoded = {key: ("" if value is None else value) for key, value in encode_params(params).items()}
    return f"{path}?{urlencode(encoded, doseq=True)}" if encoded else path


class Client:
    """One keep-alive HTTP connection with a bearer token; returns (status, milliseconds, body)."""

    def __init__(self, backend: str, token: str) -> None:
        parsed = urlparse(base_url(backend))
        self.host, self.port, self.token = parsed.hostname, parsed.port, token
        self.conn: http.client.HTTPConnection | None = None

    def request(self, method: str, target: str, body: object = None) -> tuple[int, float, bytes]:
        headers = {"Authorization": f"Bearer {self.token}"}
        data = None
        if body is not None:
            data = json.dumps(body)
            headers["Content-Type"] = "application/json"
        for attempt in (0, 1):
            try:
                if self.conn is None:
                    self.conn = http.client.HTTPConnection(self.host, self.port, timeout=60)
                started = time.perf_counter()
                self.conn.request(method, target, body=data, headers=headers)
                response = self.conn.getresponse()
                raw = response.read()
                elapsed = (time.perf_counter() - started) * 1000
                if (response.getheader("connection") or "").lower() == "close":
                    self.conn.close()
                    self.conn = None
                return response.status, elapsed, raw
            except NETWORK_ERRORS:
                self.conn = None
                if attempt:
                    raise
        raise RuntimeError("unreachable")


def process_table() -> dict[int, tuple[int, str, int, int]]:
    """pid -> (ppid, command name, cpu ticks, rss bytes) for every readable process."""
    table = {}
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            raw = Path(f"/proc/{entry}/stat").read_text()
        except OSError:
            continue
        head, _, rest = raw.rpartition(")")
        fields = rest.split()
        table[int(entry)] = (int(fields[1]), head[head.index("(") + 1:], int(fields[11]) + int(fields[12]),
                             int(fields[21]) * PAGE_BYTES)
    return table


def tree_usage(root: int) -> tuple[int, float]:
    """(resident bytes, cpu seconds) summed over a process and all its descendants."""
    table = process_table()
    wanted, queue = {root}, [root]
    while queue:
        parent = queue.pop()
        for pid, (ppid, _name, _ticks, _rss) in table.items():
            if ppid == parent and pid not in wanted:
                wanted.add(pid)
                queue.append(pid)
    known = [table[pid] for pid in wanted if pid in table]
    return sum(item[3] for item in known), sum(item[2] for item in known) / CLOCK_TICKS


def postgres_cpu_seconds() -> float:
    """CPU seconds of every postgres process (the database share of a workload)."""
    return sum(item[2] for item in process_table().values() if item[1] == "postgres") / CLOCK_TICKS


class Service:
    """A native service started from a shell script; its first healthy response ends the start timer."""

    def __init__(self, backend: str, script: str, log_dir: Path) -> None:
        self.backend, self.script, self.log_dir = backend, script, log_dir
        self.proc: subprocess.Popen | None = None
        self.token = ""

    def ready(self) -> bool:
        parsed = urlparse(base_url(self.backend))
        try:
            conn = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=1)
            if self.backend == "directus":
                conn.request("GET", "/server/health")
            else:
                conn.request("GET", "/items/chats?limit=1&fields=id",
                             headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ITEMS_TOKEN']}"})
            status = conn.getresponse().status
            conn.close()
            return status == 200
        except NETWORK_ERRORS:
            return False

    def start(self) -> float:
        """Start the service; return seconds from process start to the first healthy response."""
        log = open(self.log_dir / f"{self.backend}.log", "ab")  # noqa: SIM115 - handed to the child
        started = time.perf_counter()
        self.proc = subprocess.Popen(["bash", self.script], stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        while not self.ready():
            if self.proc.poll() is not None:
                tail = (self.log_dir / f"{self.backend}.log").read_text(errors="replace")[-600:]
                raise RuntimeError(f"{self.backend} exited with {self.proc.returncode} before it was healthy: {tail}")
            if time.perf_counter() - started > 180:
                raise RuntimeError(f"{self.backend} not healthy after 180 s")
            time.sleep(0.02)
        elapsed = time.perf_counter() - started
        self.token = admin_token() if self.backend == "directus" else os.environ["OPENMATES_DATA_ITEMS_TOKEN"]
        return elapsed

    def stop(self) -> None:
        if self.proc is None:
            return
        try:
            os.killpg(self.proc.pid, signal.SIGTERM)
            self.proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(self.proc.pid, signal.SIGKILL)
            self.proc.wait()
        except ProcessLookupError:
            pass
        self.proc = None

    def usage(self) -> tuple[int, float]:
        return tree_usage(self.proc.pid) if self.proc else (0, 0.0)


def measure_start_times(services: dict[str, Service], runs: int) -> dict:
    """Alternate the backends so neither always starts first; each runs alone."""
    seconds: dict[str, list[float]] = {name: [] for name in BACKENDS}
    for _ in range(runs):
        for name in BACKENDS:
            seconds[name].append(round(services[name].start(), 3))
            services[name].stop()
            time.sleep(1)
    return {name: {"runs_s": values, "mean_s": round(sum(values) / len(values), 3)} for name, values in seconds.items()}


def read_targets() -> list[tuple[str, str]]:
    return [(case.name, query_path(case.path, case.params)) for case in hot_path_cases()]


def measure_read_latency(clients: dict[str, Client], targets: list[tuple[str, str]], runs: int, requests: int,
                         warmup: int) -> dict:
    """Interleave both backends request by request (random order) so drift hits both equally."""
    samples = {name: {backend: [] for backend in BACKENDS} for name, _ in targets}
    per_run: dict[str, dict[str, list[float]]] = {name: {backend: [] for backend in BACKENDS} for name, _ in targets}
    errors = {name: {backend: 0 for backend in BACKENDS} for name, _ in targets}
    rng = random.Random(20260101)
    for _ in range(runs):
        for name, target in targets:
            for _ in range(warmup):
                for backend in BACKENDS:
                    clients[backend].request("GET", target)
            run_values: dict[str, list[float]] = {backend: [] for backend in BACKENDS}
            for _ in range(requests):
                order = list(BACKENDS)
                rng.shuffle(order)
                for backend in order:
                    status, millis, _ = clients[backend].request("GET", target)
                    errors[name][backend] += status != 200
                    run_values[backend].append(millis)
            for backend in BACKENDS:
                samples[name][backend] += run_values[backend]
                per_run[name][backend].append(round(percentile(run_values[backend], 0.5), 3))
    return {"cases": {name: {**{backend: summarize(samples[name][backend]) for backend in BACKENDS},
                             "p50_per_run": per_run[name], "errors": errors[name]} for name, _ in targets},
            "pooled": {backend: summarize([v for name, _ in targets for v in samples[name][backend]])
                       for backend in BACKENDS}}


def write_plan(directus: httpx.Client, collection: str) -> tuple[dict, str | None] | None:
    """Field metadata of a collection and its first required text column (the one the update changes)."""
    fields = {item["field"]: item for item in directus.get(f"/fields/{collection}").json().get("data", [])}
    if not fields:
        return None
    text = next((name for name, item in fields.items() if item["type"] == "string"
                 and not (item.get("schema") or {}).get("is_nullable", True)
                 and not (item.get("schema") or {}).get("is_primary_key")), None)
    return fields, text


def measure_write_latency(clients: dict[str, Client], runs: int, requests: int) -> dict:
    """Create, patch and delete one row per iteration on each backend; rows are removed again."""
    admin = httpx.Client(base_url=DIRECTUS_URL, timeout=30, trust_env=False,
                         headers={"Authorization": f"Bearer {clients['directus'].token}"})
    write_clients = {"directus": clients["directus"], "rust": Client("rust", os.environ["OPENMATES_DATA_ITEMS_WRITE_TOKEN"])}
    result: dict[str, dict] = {}
    rng = random.Random(7)
    with admin:
        for collection in WRITE_COLLECTIONS:
            plan = write_plan(admin, collection)
            if plan is None:
                result[collection] = {"skipped": "collection has no field metadata"}
                continue
            fields, text = plan
            ops: dict[str, dict[str, list[float]]] = {op: {b: [] for b in BACKENDS} for op in ("create", "update", "delete")}
            errors = {b: 0 for b in BACKENDS}
            for run in range(runs):
                for index in range(requests + 10):
                    order = list(BACKENDS)
                    rng.shuffle(order)
                    for backend in order:
                        client = write_clients[backend]
                        row = minimal_row(fields, f"bench{backend[0]}{run}", run * 100_000 + index)
                        status, create_ms, raw = client.request("POST", f"/items/{collection}?fields=id", row)
                        try:
                            created = json.loads(raw)["data"]["id"] if status == 200 else None
                        except (ValueError, KeyError, TypeError):
                            created = None
                        if created is None:
                            errors[backend] += 1
                            continue
                        steps = [("create", create_ms, status)]
                        if text:
                            status, millis, _ = client.request("PATCH", f"/items/{collection}/{created}?fields=id",
                                                               {text: f"changed-bench-{index}"})
                            steps.append(("update", millis, status))
                        status, millis, _ = client.request("DELETE", f"/items/{collection}/{created}")
                        steps.append(("delete", millis, status))
                        errors[backend] += sum(code not in (200, 204) for _, _, code in steps)
                        if index >= 10:  # the first 10 iterations are warm-up
                            for op, millis, _ in steps:
                                ops[op][backend].append(millis)
            result[collection] = {"ops": {op: {b: summarize(v) for b, v in per.items()} for op, per in ops.items()
                                          if any(per.values())}, "errors": errors}
    return result


def load_worker(backend: str, token: str, targets: list[str], start_at: float, end_at: float, seed: int):
    """One closed-loop worker process: random hot read, next one right after the answer."""
    rng = random.Random(seed)
    client = Client(backend, token)
    latencies: list[float] = []
    errors = 0
    while time.time() < start_at:
        time.sleep(0.001)
    while time.time() < end_at:
        try:
            status, millis, _ = client.request("GET", targets[rng.randrange(len(targets))])
        except NETWORK_ERRORS:
            errors += 1
            continue
        errors += status != 200
        latencies.append(millis)
    return latencies, errors


def run_load_level(service: Service, targets: list[str], workers: int, duration: float) -> dict:
    """Run one concurrency level; CPU and memory are read over exactly the load window."""
    start_at = time.time() + 1.5
    end_at = start_at + duration
    rss_samples: list[int] = []
    stop = threading.Event()

    def sample() -> None:
        while not stop.is_set():
            rss_samples.append(service.usage()[0])
            stop.wait(0.5)

    with mp.get_context("fork").Pool(workers) as pool:
        pending = pool.starmap_async(load_worker, [(service.backend, service.token, targets, start_at, end_at, index)
                                                    for index in range(workers)])
        time.sleep(max(0.0, start_at - time.time()))
        cpu_start, pg_start = service.usage()[1], postgres_cpu_seconds()
        thread = threading.Thread(target=sample, daemon=True)
        thread.start()
        time.sleep(max(0.0, end_at - time.time()))
        cpu_end, pg_end = service.usage()[1], postgres_cpu_seconds()
        stop.set()
        thread.join()
        outcomes = pending.get()
    latencies = [value for lat, _ in outcomes for value in lat]
    errors = sum(err for _, err in outcomes)
    count = len(latencies)
    return {"workers": workers, "duration_s": duration, "requests": count, "errors": errors,
            "requests_per_s": round(count / duration, 1), "latency_ms": summarize(latencies),
            "rss_peak_mb": round(max(rss_samples) / 2**20, 1), "rss_avg_mb": round(sum(rss_samples) / len(rss_samples) / 2**20, 1),
            "app_cpu_s_per_1000_requests": round((cpu_end - cpu_start) / count * 1000, 3) if count else None,
            "postgres_cpu_s_per_1000_requests": round((pg_end - pg_start) / count * 1000, 3) if count else None,
            "app_cpu_percent_of_one_core": round((cpu_end - cpu_start) / duration * 100, 1)}


def measure_load(service: Service, targets: list[str], levels: list[int], duration: float, warmup: int, quiet: float) -> dict:
    """One backend alone: warm up, idle memory after a quiet period, then each concurrency level."""
    start_seconds = service.start()
    client = Client(service.backend, service.token)
    rng = random.Random(3)
    for _ in range(warmup):
        client.request("GET", targets[rng.randrange(len(targets))])
    cpu_before = service.usage()[1]
    time.sleep(quiet)
    rss, cpu_after = service.usage()
    outcome = {"started_in_s": round(start_seconds, 3), "idle_rss_mb": round(rss / 2**20, 1),
               "idle_cpu_percent_of_one_core": round((cpu_after - cpu_before) / quiet * 100, 2), "levels": []}
    for workers in levels:
        outcome["levels"].append(run_load_level(service, targets, workers, duration))
        time.sleep(2)
    outcome["rss_after_load_mb"] = round(service.usage()[0] / 2**20, 1)
    service.stop()
    return outcome


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="results JSON path (a .md table is written beside it)")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--requests", type=int, default=300)
    parser.add_argument("--warmup", type=int, default=20)
    parser.add_argument("--write-requests", type=int, default=300)
    parser.add_argument("--start-runs", type=int, default=3)
    parser.add_argument("--duration", type=float, default=20.0)
    parser.add_argument("--quiet", type=float, default=10.0)
    parser.add_argument("--levels", default="1,8,32")
    options = parser.parse_args()
    log_dir = Path(os.environ["BENCH_LOG_DIR"])
    services = {"directus": Service("directus", os.environ["BENCH_DIRECTUS_START"], log_dir),
                "rust": Service("rust", os.environ["BENCH_GATEWAY_START"], log_dir)}
    meta = json.loads(Path(os.environ["BENCH_META"]).read_text()) if os.environ.get("BENCH_META") else {}
    meta.update({"hostname": socket.gethostname(), "cpus": os.cpu_count(), "kernel": os.uname().release,
                 "options": vars(options), "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    results: dict = {"meta": meta}
    targets = read_targets()
    try:
        print("phase 1: start time", flush=True)
        results["start_time"] = measure_start_times(services, options.start_runs)
        print("phase 2: latency, both services running", flush=True)
        for service in services.values():
            service.start()
        clients = {name: Client(name, services[name].token) for name in BACKENDS}
        results["read_latency"] = measure_read_latency(clients, targets, options.runs, options.requests, options.warmup)
        results["write_latency"] = measure_write_latency(clients, options.runs, options.write_requests)
        for service in services.values():
            service.stop()
        print("phase 3: load, one backend at a time", flush=True)
        results["load"] = {name: measure_load(services[name], [target for _, target in targets],
                                              [int(item) for item in options.levels.split(",")], options.duration,
                                              options.warmup * 10, options.quiet) for name in BACKENDS}
    finally:
        for service in services.values():
            service.stop()
    out = Path(options.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(results, indent=2, sort_keys=True))
    out.with_suffix(".md").write_text(render_markdown(results))
    print(render_markdown(results))
    return 0


if __name__ == "__main__":
    sys.exit(main())
