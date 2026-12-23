"""Markdown rendering of the Directus vs Rust items gateway benchmark results (see items_gateway_bench)."""

from __future__ import annotations


def _ratio(rust: float | None, directus: float | None) -> str:
    if not rust or not directus:
        return "n/a"
    return f"{directus / rust:.1f}x faster" if rust <= directus else f"{rust / directus:.1f}x SLOWER"


def render_markdown(results: dict) -> str:
    """Compact tables: latency summary, slower cases, writes, load, memory, start time."""
    meta = results.get("meta", {})
    lines = [f"# Directus vs Rust items gateway (host {meta.get('hostname')}, {meta.get('cpus')} CPUs)", ""]
    for key, value in sorted(meta.items()):
        if key not in ("hostname", "cpus", "options"):
            lines.append(f"- {key}: {value}")
    lines += ["", "## Start time (process start to first healthy response)", "", "| backend | runs (s) | mean (s) |", "|---|---|---|"]
    for backend, data in results.get("start_time", {}).items():
        lines.append(f"| {backend} | {data['runs_s']} | {data['mean_s']} |")
    reads = results.get("read_latency", {})
    lines += ["", "## Read latency, all hot cases pooled (ms)", "", "| backend | n | p50 | p95 | p99 | mean |", "|---|---|---|---|---|---|"]
    for backend, data in reads.get("pooled", {}).items():
        lines.append(f"| {backend} | {data['n']} | {data['p50']} | {data['p95']} | {data['p99']} | {data['mean']} |")
    slower = []
    lines += ["", "## Read latency per case (ms)", "", "| case | directus p50/p95/p99 | rust p50/p95/p99 | p50 | p95 | errors d/r |",
              "|---|---|---|---|---|---|"]
    for name, case in reads.get("cases", {}).items():
        d, r = case["directus"], case["rust"]
        lines.append(f"| {name} | {d['p50']}/{d['p95']}/{d['p99']} | {r['p50']}/{r['p95']}/{r['p99']} | "
                     f"{_ratio(r['p50'], d['p50'])} | {_ratio(r['p95'], d['p95'])} | "
                     f"{case['errors']['directus']}/{case['errors']['rust']} |")
        if r["p50"] > d["p50"] or r["p95"] > d["p95"] or r["p99"] > d["p99"]:
            slower.append(f"{name} (p50 {d['p50']}->{r['p50']}, p95 {d['p95']}->{r['p95']}, p99 {d['p99']}->{r['p99']})")
    lines += ["", "## Reads where Rust is slower than Directus on p50, p95 or p99", ""]
    lines += [f"- {item}" for item in slower] or ["- none"]
    lines += ["", "## Write latency (ms)", "", "| collection | op | directus p50/p95/p99 | rust p50/p95/p99 | p50 | errors d/r |", "|---|---|---|---|---|---|"]
    write_slower = []
    for collection, data in results.get("write_latency", {}).items():
        if "skipped" in data:
            lines.append(f"| {collection} | skipped: {data['skipped']} | | | | |")
            continue
        for op, per in data["ops"].items():
            d, r = per["directus"], per["rust"]
            if not d.get("n") or not r.get("n"):
                continue
            lines.append(f"| {collection} | {op} | {d['p50']}/{d['p95']}/{d['p99']} | {r['p50']}/{r['p95']}/{r['p99']} | "
                         f"{_ratio(r['p50'], d['p50'])} | {data['errors']['directus']}/{data['errors']['rust']} |")
            if r["p50"] > d["p50"] or r["p95"] > d["p95"] or r["p99"] > d["p99"]:
                write_slower.append(f"{collection} {op}")
    lines += ["", "Writes where Rust is slower: " + (", ".join(write_slower) or "none"), ""]
    lines += ["## Load: mixed hot reads, backend alone, closed-loop worker processes", "",
              "| workers | backend | req/s | p50 | p95 | p99 | errors | RSS peak MB | RSS avg MB | app CPU s/1000 req | postgres CPU s/1000 req |",
              "|---|---|---|---|---|---|---|---|---|---|---|"]
    load = results.get("load", {})
    levels = sorted({item["workers"] for data in load.values() for item in data["levels"]})
    for workers in levels:
        for backend, data in load.items():
            item = next(entry for entry in data["levels"] if entry["workers"] == workers)
            lat = item["latency_ms"]
            lines.append(f"| {workers} | {backend} | {item['requests_per_s']} | {lat.get('p50')} | {lat.get('p95')} | {lat.get('p99')} | "
                         f"{item['errors']} | {item['rss_peak_mb']} | {item['rss_avg_mb']} | {item['app_cpu_s_per_1000_requests']} | "
                         f"{item['postgres_cpu_s_per_1000_requests']} |")
    lines += ["", "## Memory idle (after warm-up and a quiet period)", "", "| backend | idle RSS MB | idle CPU % of a core | RSS after load MB |", "|---|---|---|---|"]
    for backend, data in load.items():
        lines.append(f"| {backend} | {data['idle_rss_mb']} | {data['idle_cpu_percent_of_one_core']} | {data['rss_after_load_mb']} |")
    lines += ["", "Conditions: both services native in one sandbox against the same Postgres and seed; the load generator shares the CPUs "
              "with the service under test; synthetic seed data; Postgres version differs from production."]
    return "\n".join(lines) + "\n"
