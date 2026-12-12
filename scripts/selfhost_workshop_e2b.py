#!/usr/bin/env python3
"""Workshop attendee test for self-hosting, run in an E2B sandbox; FAILS when budgets are exceeded.

Does what an attendee does from docs/self-hosting/setup.md "Before the workshop" (the commands are
parsed from the docs, so drift fails the test) and checks time, memory, restart, low-disk, flaky
network, offline-image and update behaviour. Prints PASS/FAIL lines, merges a JSON summary into
--results (default .runtime/selfhost-workshop/results.json) and exits non-zero on any FAIL.

  OPENMATES_OPENROUTER_API_KEY=... selfhost_workshop_e2b.py install --cli native --image-tag dev
  selfhost_workshop_e2b.py memory | restart | lowdisk | flaky-pull | update --from-tag X --to-tag Y
  selfhost_workshop_e2b.py offline-images | kill
  cloud-key: after `install --cli native --image-tag dev --no-ai-key`; OPENMATES_DEV_TEST_APPROVAL=<receipt>
    selfhost_workshop_e2b.py cloud-key   (throwaway dev account owns an OpenMates API key; the instance uses it,
    billing is checked, the key is revoked; recording and logs in test-results/ci-runs/selfhost-cloud-key/;
    code in selfhost_cloud_key_lib.py)

Run with ~/.cache/openmates/heavy-remote/venv/bin/python (has the e2b SDK). The sandbox template
fixes 8 CPU / 8 GB (Sandbox.create takes no size); the real size is recorded in the results.
The box id is kept in .runtime/selfhost-workshop/box.json; every subcommand takes --box to override.
`install` keeps the sandbox for the other subcommands: finish with `kill` (also records spend).
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from selfhost_workshop_lib import GIB, ROOT, chat_answered, SAMPLER, STATE, Box, Results, parse_samples, peak, timings, workshop_commands  # noqa: E402
INSTALL_SH = ROOT / "frontend/apps/website/static/install.sh"

LITE_BUDGET_MIB, STANDARD_BUDGET_MIB = 2.5 * GIB, 3.0 * GIB
RUNTIME_PATH = "export RUSTUP_HOME=/home/user/.rustup CARGO_HOME=/home/user/.cargo PATH=/home/user/.cargo/bin:$PATH"
HEALTH = 'curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8000/v1/health'
PSQL = ("docker exec cms-database sh -c 'psql -U \"${{POSTGRES_USER:-directus}}\" -d \"${{POSTGRES_DB:-directus}}\" "
        "-tAc \"select count(*) from {table}\"'")
WAIT_HEALTH = f"for i in $(seq 1 60); do [ \"$({HEALTH})\" = 200 ] && break; sleep 5; done; echo health=$({HEALTH})"
MEM_SUM = r'''docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | python3 -c "
import sys
U={'GiB':1024,'MiB':1,'KiB':1/1024,'kB':1/1024,'B':1/1048576}
t=0
for l in sys.stdin:
    n,_,r=l.partition(' ');v=r.split('/')[0].strip()
    for k in ('GiB','MiB','KiB','kB','B'):
        if v.endswith(k): m=float(v[:-len(k)])*U[k];t+=m;print('CONTAINER',n,round(m));break
print('TOTAL_MIB',round(t))"'''


# Sets NAME=VALUE in the install's .env (replace or append); values come from 0600 files, never argv.
SET_ENV_LINE = ('set_env_line() { if grep -q "^$1=" /root/openmates/.env; then '
                'sed -i "s|^$1=.*|$1=$2|" /root/openmates/.env; else echo "$1=$2" >> /root/openmates/.env; fi; }')


def box_for(args) -> Box:
    box_file = STATE / "box.json"
    sid = args.box or (json.loads(box_file.read_text())["id"] if box_file.exists() else None)
    if not sid:
        sys.exit("no sandbox: run `install` first or pass --box")
    return Box(sid)


def total_mib(log: str) -> tuple[float, dict[str, float]]:
    per = {m.split()[1]: float(m.split()[2]) for m in log.splitlines() if m.startswith("CONTAINER ")}
    line = next((m for m in log.splitlines() if m.startswith("TOTAL_MIB")), "TOTAL_MIB 0")
    return float(line.split()[1]), per


def worker_mode(box: Box) -> str:
    _, out = box.run("cat /root/openmates/.openmates/core-worker-mode 2>/dev/null || echo unknown", 30)
    return out.strip().splitlines()[-1] if out.strip() else "unknown"


def source_tarball() -> Path:
    """The CLI sources as they are in this worktree, uncommitted edits included (not `git archive HEAD`)."""
    path = Path(tempfile.mkdtemp()) / "native-src.tar.gz"
    listed = subprocess.run(["git", "ls-files", "-z", "--", "Cargo.toml", "Cargo.lock", "packages",
                             "frontend/packages/openmates-tui-native"], cwd=ROOT, check=True,
                            capture_output=True).stdout.decode().split("\0")
    with tarfile.open(path, "w:gz") as archive:
        for name in filter(None, listed):
            if (ROOT / name).is_file():  # a tracked file deleted in the worktree is left out
                archive.add(ROOT / name, arcname=name, recursive=False)
    return path


def install_cli(box: Box, args, res: Results) -> bool:
    """Provide `openmates` in the sandbox: npm (documented) or a native build from this worktree."""
    if args.cli in ("npm", "installsh"):
        if args.cli == "installsh":  # the docs' own install.sh step runs inside the timed attendee flow
            box.put(INSTALL_SH, "/root/install.sh", 0o644)
        return True
    if args.box and box.run("command -v openmates", 30)[0] == 0:
        return res.check(True, "native CLI already in reused sandbox")
    if args.binary:
        box.put(args.binary, "/usr/local/bin/openmates", 0o755)
        return res.check(box.run("openmates --version", 60)[0] == 0, "native binary uploaded")
    box.put(source_tarball(), "/root/native-src.tar.gz")
    script = f"""set -o pipefail
{RUNTIME_PATH}
apt-get update -qq >/dev/null 2>&1; apt-get install -y -q pkg-config libssl-dev libdbus-1-dev >/dev/null 2>&1
rustup default stable >/dev/null 2>&1 || true
mkdir -p /root/src && cd /root/src && tar xzf /root/native-src.tar.gz
t1=$(date +%s)
cargo build --release --locked -p openmates --bin openmates 2>&1 | tail -15
code=${{PIPESTATUS[0]}}
echo "TIMING native_build_s=$(( $(date +%s) - t1 ))"
[ $code = 0 ] && install -m 755 target/release/openmates /usr/local/bin/openmates && openmates --version
exit $code"""
    code, log = box.detached("build", script, 40 * 60)
    res.data["native_build_s"] = timings(log).get("native_build_s")
    return res.check(code == 0, "native CLI built from worktree", f"{res.data['native_build_s']}s")


def cmd_install(args, res: Results) -> None:
    commands = workshop_commands()
    res.check(True, "docs commands parsed", "; ".join(commands))
    key = os.environ.get("OPENMATES_OPENROUTER_API_KEY")
    if not args.no_ai_key and not res.check(bool(key), "OPENMATES_OPENROUTER_API_KEY set"):
        return
    box = Box(args.box) if args.box else Box()
    STATE.mkdir(parents=True, exist_ok=True)
    (STATE / "box.json").write_text(json.dumps({"id": box.id}))
    res.data["sandbox_id"] = box.id
    _, size = box.run("echo cpus=$(nproc) mem_mb=$(free -m | awk '/Mem:/{print $2}') disk_free_gb=$(df -BG --output=avail / | tail -1)", 60)
    res.data["sandbox_size"] = size.strip()
    print("sandbox", box.id, size.strip(), flush=True)
    if not args.no_ai_key:
        box.put_text(f"OPENMATES_OPENROUTER_API_KEY={key}\n", "/root/.om-key.env")
    if not install_cli(box, args, res):
        return
    lines = []
    for cmd in commands:
        if cmd.startswith("curl ") and "install.sh" in cmd:
            if args.cli == "native":
                continue
            # openmates.org serves install.sh only after the main merge: run this checkout's copy, same script
            cmd = "sh /root/install.sh" if args.cli == "installsh" else "npm install -g openmates"
        if "server install" in cmd and args.image_tag:
            cmd += f" --image-tag {args.image_tag}"
        step = "start" if "server start" in cmd else "install" if "server install" in cmd else "check" if "server check" in cmd else "other"
        post = ""
        if step == "install" and not args.no_ai_key:  # n3.sh: the key goes into .env from a 0600 file, never onto a command line
            post = ("\nset -a; . /root/.om-key.env; set +a; rm -f /root/.om-key.env\n"
                    f"{SET_ENV_LINE}\nset_env_line SECRET__OPENROUTER__API_KEY \"$OPENMATES_OPENROUTER_API_KEY\"")
        lines.append(f"""echo "=== {cmd}"; s=$(date +%s)
bash -c {json.dumps(cmd.replace('~', '/root'))} 2>&1 | grep -v -i 'download\\|extract\\|waiting\\|verifying\\|pull complete\\|already exists\\|pulling fs\\|sk-or' | tail -40
echo "EXIT {step}=${{PIPESTATUS[0]}}"; echo "TIMING {step}_s=$(( $(date +%s) - s ))"{post}""")
    docker = ('chown root:root /root; chmod 700 /root; chmod go-w /usr/local /usr/local/bin; rm -rf /root/openmates\n'  # the E2B template ships /usr/local world-writable (0777); a normal box has 0755
                # SDK file writes can leave /root owned by another user, which `server install` refuses
              'docker info >/dev/null 2>&1 || (curl -fsSL https://get.docker.com | sh >/tmp/docker.log 2>&1; systemctl enable --now docker)\n'
              'docker info >/dev/null 2>&1 && echo DOCKER_OK\ns=$(date +%s)\n')
    if args.cli == "npm":
        docker += 'which node >/dev/null || (apt-get install -y -q nodejs npm >/dev/null 2>&1)\n'
    script = "set -o pipefail\nexport PATH=/root/.local/bin:$PATH\n" + docker + "\n".join(lines) + "\n"
    code, log = box.detached("attendee", script, args.max_install_minutes * 60)
    t = timings(log)
    res.data["timings_s"] = t
    res.check("DOCKER_OK" in log, "Docker available")
    if code == 124:
        res.check(False, f"install + first start within {args.max_install_minutes} min", "budget hit, still running")
        print(log[-2000:])
        return
    for step in ("install", "check", "start"):
        res.check(f"EXIT {step}=0" in log, f"openmates server {step} exits 0", f"{t.get(step + '_s', '?')}s")
    res.check("Server started." in log, "start prints 'Server started.' (docs wording)")
    minutes = (t.get("install_s", 0) + t.get("start_s", 0)) / 60
    res.data["install_plus_first_start_min"] = round(minutes, 1)
    res.check(minutes <= args.max_install_minutes, f"install + first start <= {args.max_install_minutes} min", f"{minutes:.1f} min")
    print(log[-3000:])


def start_sampler(box: Box) -> None:
    box.put_text(SAMPLER, "/root/sampler.py", 0o644)
    box.run("rm -f /root/sampler.stop /root/samples.jsonl; nohup python3 /root/sampler.py > /root/samples.jsonl 2>&1 &", 30)


CHAT = r'''set -o pipefail
export OPENMATES_API_URL=http://localhost:8000 OPENMATES_APP_URL=http://localhost:5173  # 127.0.0.1 origins are CORS-blocked
# .env is not shell-sourceable (placeholder lines), so read single values
envv() { grep "^$1=" /root/openmates/.env | head -1 | cut -d= -f2-; }
SELF_HOST_FIRST_INVITE_CODE=$(envv SELF_HOST_FIRST_INVITE_CODE); DRAGONFLY_PASSWORD=$(envv DRAGONFLY_PASSWORD)
[ -n "$DRAGONFLY_PASSWORD" ] || DRAGONFLY_PASSWORD=$(docker inspect cache --format '{{join .Config.Cmd " "}}' | grep -o 'requirepass[= ][^ ]*' | sed 's/requirepass[= ]//')
EMAIL=workshop@example.org
[ -f /root/.signup-pass ] || echo "Ws-$(head -c 12 /dev/urandom | base64 | tr -d '/+=')-Aa1!" > /root/.signup-pass  # random per sandbox
export OPENMATES_CLI_SIGNUP_PASSWORD=$(cat /root/.signup-pass)
if [ ! -f /root/.signed-up ]; then
  rm -f /root/code.fifo; mkfifo /root/code.fifo
  (openmates signup --email $EMAIL --username workshop --invite-code "$SELF_HOST_FIRST_INVITE_CODE" --skip-2fa true --skip-recovery-key true --yes --json < /root/code.fifo > /root/signup.out 2>&1; echo "signup exit $?" >> /root/signup.out) &
  exec 3> /root/code.fifo
  for i in $(seq 1 60); do
    CODE=$(docker exec cache sh -c "redis-cli ${DRAGONFLY_PASSWORD:+-a \"$DRAGONFLY_PASSWORD\"} --no-auth-warning get email_verification:$EMAIL" 2>/dev/null | tr -dc 0-9)
    [ ${#CODE} = 6 ] && break; sleep 2
  done
  echo "signup code length ${#CODE}"; echo "$CODE" >&3; exec 3>&-; wait
  tail -5 /root/signup.out | grep -v -i 'password\|secret'; touch /root/.signed-up
fi
s=$(date +%s)
openmates chats new "What is 17 times 23?" 2>&1 | tail -15
echo "EXIT chat=${PIPESTATUS[0]}"; echo "TIMING chat_s=$(( $(date +%s) - s ))"
'''


def cmd_memory(args, res: Results) -> None:
    box = box_for(args)
    # The docs flow ends with `server stop`; the workshop morning starts it again.
    code, log = box.detached("morning", f"[ \"$({HEALTH})\" = 200 ] || openmates server start --path /root/openmates 2>&1 | tail -3\n{WAIT_HEALTH}", 40 * 60)
    res.check("health=200" in log, "workshop-morning start reaches healthy")
    mode = worker_mode(box)
    res.data["worker_mode"] = mode
    box.run("sleep 180", 300)
    _, out = box.run(MEM_SUM, 120)
    rest, per = total_mib(out)
    budget = LITE_BUDGET_MIB if mode == "lite" else STANDARD_BUDGET_MIB
    res.data.update(rest_mib=rest, rest_per_container_mib=per, rest_budget_mib=budget)
    res.check(bool(per), "containers are running", f"{len(per)} containers")
    res.check(bool(per) and rest <= budget, f"memory at rest ({mode}) <= {budget / GIB:.1f} GiB", f"{rest / GIB:.2f} GiB")
    start_sampler(box)
    code, log = box.detached("chat", CHAT, 20 * 60)
    box.run("touch /root/sampler.stop; sleep 4", 30)
    samples = parse_samples(box.get_text("/root/samples.jsonl"))
    top, per_peak = peak(samples)
    res.data.update(peak_mib=top, peak_per_container_mib=per_peak, samples=len(samples), chat_log=log[-1500:])
    res.check(chat_answered(log), "chat turn via CLI answers (17 x 23 = 391)", f"{timings(log).get('chat_s', '?')}s")
    res.check(top <= args.peak_gib * GIB, f"peak memory under chat <= {args.peak_gib} GiB", f"{top / GIB:.2f} GiB over {len(samples)} samples")
    print(log[-1500:])


def cmd_restart(args, res: Results) -> None:
    box = box_for(args)
    count = lambda: box.run(PSQL.format(table="messages"), 60)[1].strip().splitlines()[-1:] or ["?"]  # noqa: E731
    before = count()[0]
    res.data["messages_before"] = before
    script = f"""cd /root; s=$(date +%s)
openmates server stop --path /root/openmates 2>&1 | tail -3; echo "EXIT stop=${{PIPESTATUS[0]}}"
openmates server start --path /root/openmates 2>&1 | tail -3; echo "EXIT start=${{PIPESTATUS[0]}}"
echo "TIMING restart_s=$(( $(date +%s) - s ))"; {WAIT_HEALTH}
docker restart $(docker ps -q) >/dev/null; s=$(date +%s); {WAIT_HEALTH}; echo "TIMING reboot_s=$(( $(date +%s) - s ))"
"""
    code, log = box.detached("restart", script, 40 * 60)
    t = timings(log)
    res.data["timings_s"] = t
    res.check("EXIT stop=0" in log and "EXIT start=0" in log, "server stop/start exit 0", f"{t.get('restart_s', '?')}s")
    res.check("health=200" in log.split("TIMING restart_s")[-1], "healthy after docker restart of all containers", f"{t.get('reboot_s', '?')}s")
    after = count()[0]
    res.check(before.isdigit() and after == before, "messages table row count unchanged", f"{before} -> {after}")
    # .env now holds only IMPORTED_TO_VAULT for the key: a chat turn proves Vault kept it.
    code, chat = box.detached("chat-after-restart", CHAT, 20 * 60)
    res.check(chat_answered(chat), "chat turn answers after restart + docker restart (key from Vault)", f"{timings(chat).get('chat_s', '?')}s")
    res.data["chat_after_restart_log"] = chat[-1000:]


def cmd_lowdisk(args, res: Results) -> None:
    box = box_for(args)
    script = r"""avail=$(df --output=avail -BM /var/lib/docker | tail -1 | tr -dc 0-9)
fallocate -l $((avail-1500))M /root/fill.bin; df -h /var/lib/docker | tail -1
for c in check status; do echo "=== $c"; timeout 300 openmates server $c --path /root/openmates 2>&1 | tail -20; done
echo "=== start"; timeout 300 openmates server start --path /root/openmates 2>&1 | tail -20
rm -f /root/fill.bin"""
    code, out = box.run(script, 1200)
    warned = any(w in out.lower() for w in ("low disk", "disk space", "free space", "not enough space", "disk is almost full"))
    res.data["output"] = out[-3000:]
    res.check(warned, "clear low-disk warning from check/status/start")
    print(out[-3000:])


def cmd_flaky_pull(args, res: Results) -> None:
    box = box_for(args)
    script = r"""set -o pipefail
IF=$(ip route | awk '/default/{print $5; exit}'); apt-get install -y -q iproute2 >/dev/null 2>&1
docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -i openmates | xargs -r docker image rm -f >/dev/null 2>&1
tc qdisc add dev $IF root netem loss 10% delay 200ms; s=$(date +%s)
timeout 120 openmates server images pull --path /root/openmates 2>&1 | tail -3; echo "interrupted after $(( $(date +%s) - s ))s"
s=$(date +%s); openmates server images pull --path /root/openmates 2>&1 | tail -3; echo "EXIT pull=${PIPESTATUS[0]}"; echo "TIMING pull_resume_s=$(( $(date +%s) - s ))"
tc qdisc del dev $IF root"""
    code, log = box.detached("flaky", script, args.max_install_minutes * 60)
    res.data["timings_s"] = timings(log)
    res.check("EXIT pull=0" in log, "image pull resumes and completes after interruption on lossy network",
              f"{timings(log).get('pull_resume_s', '?')}s")
    print(log[-1500:])


def cmd_offline(args, res: Results) -> None:
    src = box_for(args)
    _, out = src.run("openmates server images export --path /root/openmates --output /root/images.tar 2>&1 | tail -3; ls -la /root/images.tar", 1800)
    if not res.check("images.tar" in out and "No such file" not in out, "images export writes a tar", out.strip()[-200:]):
        return
    local = Path(tempfile.mkdtemp()) / "images.tar"
    local.write_bytes(src.sbx.files.read("/root/images.tar", format="bytes"))
    dst = Box()
    try:
        res.data["offline_sandbox_id"] = dst.id
        install_cli(dst, args, res)
        dst.put(local, "/root/images.tar")
        script = """set -o pipefail
openmates server install --profile minimal --path /root/openmates --no-pull --yes 2>&1 | tail -5
openmates server images import /root/images.tar --path /root/openmates 2>&1 | tail -3
iptables -A OUTPUT -p tcp --dport 443 -j REJECT; iptables -A OUTPUT -p tcp --dport 80 -j REJECT
timeout 3000 openmates server start --path /root/openmates 2>&1 | tail -5; echo "EXIT start=${PIPESTATUS[0]}" """
        code, log = dst.detached("offline", script, args.max_install_minutes * 60)
        res.check("EXIT start=0" in log, "start works with registry access blocked after image import")
        print(log[-1500:])
    finally:
        res.data["offline_sandbox_cost_usd"] = dst.kill()


def cmd_update(args, res: Results) -> None:
    box = box_for(args)
    count = lambda: box.run(PSQL.format(table="directus_users"), 60)[1].strip().splitlines()[-1:] or ["?"]  # noqa: E731
    box.run(CHAT.split("s=$(date +%s)")[0], 600)
    before = count()[0]
    code, log = box.detached("update", f"openmates server update --path /root/openmates --image-tag {args.to_tag} --yes 2>&1 | tail -10\n"
                             f"echo \"EXIT update=${{PIPESTATUS[0]}}\"; {WAIT_HEALTH}", args.max_install_minutes * 60)
    res.check("EXIT update=0" in log, f"update to {args.to_tag} exits 0")
    after = count()[0]
    res.check(before.isdigit() and int(before) > 0 and after == before, "users still present after update", f"{before} -> {after}")


def cmd_add_key(args, res: Results) -> None:
    """Add a Brave key the documented way (.env + `server start`) and check it reaches Vault."""
    key = os.environ.get("OPENMATES_BRAVE_API_KEY")
    if not res.check(bool(key), "OPENMATES_BRAVE_API_KEY set"):
        return
    box = box_for(args)
    box.put_text(f"OPENMATES_BRAVE_API_KEY={key}\n", "/root/.brave-key.env")
    script = f"""set -a; . /root/.brave-key.env; set +a; rm -f /root/.brave-key.env
{SET_ENV_LINE}
set_env_line SECRET__BRAVE__API_KEY "$OPENMATES_BRAVE_API_KEY"
openmates server start --path /root/openmates 2>&1 | tail -5; echo "EXIT start=${{PIPESTATUS[0]}}"; {WAIT_HEALTH}
echo "=== vault-setup"; docker logs vault-setup 2>&1 | grep -i -E 'brave|import' | sed 's/BSA[A-Za-z0-9_-]*/<key>/g' | tail -10
echo "=== env"; grep '^SECRET__BRAVE__API_KEY' /root/openmates/.env | sed 's/=.*BSA.*/=<REDACTED-KEY>/'
echo "=== vault kv"; docker exec api sh -c 'curl -s -o /dev/null -w "kv/data/providers/brave http=%{{http_code}}\\n" -H "X-Vault-Token: $(cat ${{VAULT_TOKEN_FILE:-/vault-data/api.token}} 2>/dev/null || echo $VAULT_TOKEN)" "${{VAULT_URL:-http://vault:8200}}/v1/kv/data/providers/brave"'
"""
    code, log = box.detached("addkey", script, 40 * 60)
    res.data["log"] = log[-2500:]
    res.check("EXIT start=0" in log, "server start applies the new key")
    res.check(bool(__import__("re").search(r"brave", log.split("=== vault-setup")[-1].split("=== env")[0], __import__("re").I)), "vault-setup reports Brave secret imported")
    res.check("SECRET__BRAVE__API_KEY=IMPORTED_TO_VAULT" in log, ".env line turns into IMPORTED_TO_VAULT")
    res.check("http=200" in log, "Vault has kv/data/providers/brave (api container read)")
    print(log[-2500:])


def cmd_cloud_key(args, res: Results) -> None:
    """Self-hosted instance uses an OpenMates API key from the dev cloud (needs OPENMATES_DEV_TEST_APPROVAL)."""
    from selfhost_cloud_key_lib import run_cloud_key
    run_cloud_key(box_for(args), res, chat_script=CHAT, set_env_line=SET_ENV_LINE, wait_health=WAIT_HEALTH)

def cmd_kill(args, res: Results) -> None:
    box = box_for(args)
    res.check(True, "sandbox killed", f"{box.id} cost ~${box.kill():.2f}")
    (STATE / "box.json").unlink(missing_ok=True)


COMMANDS = {"install": cmd_install, "memory": cmd_memory, "restart": cmd_restart, "lowdisk": cmd_lowdisk,
            "flaky-pull": cmd_flaky_pull, "offline-images": cmd_offline, "add-key": cmd_add_key, "cloud-key": cmd_cloud_key, "update": cmd_update, "kill": cmd_kill}


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=sorted(COMMANDS))
    p.add_argument("--cli", choices=("installsh", "npm", "native"), default="installsh")
    p.add_argument("--binary", help="prebuilt native openmates binary to upload instead of building")
    p.add_argument("--image-tag", help="passed to `server install` (default: whatever the docs command resolves)")
    p.add_argument("--from-tag", help="update: release A (use as --image-tag for install)")
    p.add_argument("--to-tag", help="update: release B")
    p.add_argument("--no-ai-key", action="store_true", help="install: add no OpenRouter key (for cloud-key)")
    p.add_argument("--box", help="sandbox id (default: the one `install` created)")
    p.add_argument("--max-install-minutes", type=int, default=30)
    p.add_argument("--peak-gib", type=float, default=3.5)
    p.add_argument("--results", type=Path, default=STATE / "results.json")
    args = p.parse_args()
    res = Results(args.results, args.command)
    try:
        COMMANDS[args.command](args, res)
    except Exception as exc:  # noqa: BLE001 - report any sandbox/SDK failure as a FAIL, never a silent pass
        res.check(False, f"{args.command} aborted", f"{type(exc).__name__}: {exc}")
    return res.finish()


if __name__ == "__main__":
    sys.exit(main())
