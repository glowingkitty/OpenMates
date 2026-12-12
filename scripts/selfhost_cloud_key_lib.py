"""Proof flow for a self-hosted instance that uses an OpenMates API key from the dev cloud.

Used by `selfhost_workshop_e2b.py cloud-key`. A throwaway DEV account owns the key; the box (an
E2B sandbox created by `install --no-ai-key`) is the self-hosted instance. The billing cloud is
https://api.dev.openmates.org only; the flow refuses to start without OPENMATES_DEV_TEST_APPROVAL
and never targets production. The key lives only in memory and in a 0600 file inside the box
(deleted right after use); every log, result and recording is redacted for `sk-api-...`.

The in-box steps run as one script under `script(1)` so they form a real terminal recording. The
host steps that must happen in between (device approval, balance read, key revoke) synchronise
with the recorded script through marker files in /root/ck. The CLI can only create full-access
keys, so the key carries all scopes (ai:inference, ai:decide and app skills).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

import dev_test_account as dta

API_URL = dta.API_URL  # https://api.dev.openmates.org; never production
KEY_RE = re.compile(r"sk-api-[A-Za-z0-9_-]+")
CLOUD_URL_ENV = "OPENMATES_CLOUD_API_URL"  # backend/shared/providers/openmates_cloud/client.py
KEY_NAME = "Selfhost cloud-key proof"
INVALID_KEY_TEXT = "The OpenMates API key was rejected"  # OpenMatesCloudError('invalid_key').user_message
INVALID_KEY_HINT = "openmates server ai key openmates"
APPROVAL_ENV = "OPENMATES_DEV_TEST_APPROVAL"
CK = "/root/ck"
CHAT_ASK = 'unlocked openmates chats new "{q}" | tail -40'
CHAT_ERROR = "The AI service encountered an error"
Q_MATH, Q_SEARCH = "What is 17 times 23?", "Search the web for the current population of Berlin and cite a source"
APPROVE_JS = """import { OpenMatesClient } from '%s';
const client = new OpenMatesClient({ apiUrl: process.env.OPENMATES_API_URL });
if (!client.hasSession()) throw new Error('owner session missing');
const keys = (await client.listApiKeys()).api_keys || [];
const mine = keys.filter(k => k.name === process.env.KEY_NAME);
if (mine.length !== 1) throw new Error('proof key not unique: ' + mine.length);
if (process.env.ACTION === 'id') { console.log(JSON.stringify({ id: mine[0].id })); process.exit(0); }
const devs = (await client.settingsGet('api-key-devices')).devices || [];
const match = devs.filter(d => d.api_key_id === mine[0].id && d.access_type === process.env.ACCESS);
if (!match.length) { console.log(JSON.stringify({ found: false })); process.exit(0); }
for (const d of match) if (!d.approved_at) await client.settingsPost('api-key-devices/' + d.id + '/approve', {});
console.log(JSON.stringify({ found: true, approved: true }));"""


def redact(text: str) -> str:
    return KEY_RE.sub("sk-api-<redacted>", text)


def _dist() -> Path:
    """The OpenMatesClient module: the repo build if present, else the installed npm CLI package."""
    candidates = [root / "frontend/packages/openmates-cli/dist/cli-internal-client.js"
                  for root in (dta.ROOT, Path.home() / "projects/OpenMates")]
    candidates.append(Path.home() / ".npm-global/lib/node_modules/openmates/dist/index.js")
    for path in candidates:
        if path.exists():
            return path
    raise RuntimeError("no OpenMatesClient module found (build frontend/packages/openmates-cli or install the npm CLI)")


class Owner:
    """Host-side view of the throwaway account: CLI state dir, key create/revoke, device approval, balance."""

    def __init__(self, state: Path):
        self.state, self.key, self.key_id = state, "", ""
        self.relogin = None
        self.cli = os.environ.get("OPENMATES_CLI", "openmates")

    def _env(self, **extra: str) -> dict[str, str]:
        return {**os.environ, "OPENMATES_STATE_DIR": str(self.state), "NO_COLOR": "1", **extra}

    def cli_run(self, *args: str) -> str:
        done = subprocess.run([self.cli, "--api-url", API_URL, *args], env=self._env(), capture_output=True,
                              text=True, timeout=180, check=False)
        if done.returncode:
            raise RuntimeError(f"openmates {' '.join(args[:4])} failed: {redact(done.stderr or done.stdout)[-300:]}")
        return done.stdout

    def create_key(self) -> None:
        out = self.cli_run("settings", "developers", "api-keys", "create", KEY_NAME, "--yes", "--json")
        self.key = json.loads(out)["api_key"]
        self.key_id = self.node("id").get("id", "")

    def node(self, action: str, access: str = "") -> dict:
        env = self._env(OPENMATES_API_URL=API_URL, KEY_NAME=KEY_NAME, ACTION=action, ACCESS=access)
        done = subprocess.run(["node", "--input-type=module", "-e", APPROVE_JS % _dist()], cwd=dta.ROOT, env=env,
                              capture_output=True, text=True, timeout=120, check=False)
        if done.returncode:
            # Keep the error lines, not the stack frames: the message names the refusal.
            lines = [line for line in redact(done.stderr).splitlines() if line.strip() and not line.strip().startswith("at ")]
            # Node prints the source excerpt before the message: lead with the Error line.
            lines.sort(key=lambda line: not line.lstrip().startswith("Error"))
            raise RuntimeError(f"owner node step {action!r} failed: {' | '.join(lines)[:600]}")
        return json.loads(done.stdout.strip().splitlines()[-1])

    def approve(self, access: str, wait_s: int = 300) -> bool:
        end = time.time() + wait_s
        relogged = False
        while time.time() < end:
            try:
                if self.node("approve", access).get("found"):
                    return True
            except RuntimeError as exc:
                # Approving a device needs a strong login from the last 5 minutes
                # (STRONG_PROOF_SECONDS); the self-host start can take longer, so log in again once.
                if "HTTP 401" not in str(exc) or self.relogin is None or relogged:
                    raise
                self.relogin()
                relogged = True
                continue
            time.sleep(5)
        return False

    def credits(self) -> int:
        """Owner balance through GET /v1/api-key/status (approves the host's rest_api device when asked)."""
        for _ in range(2):
            req = urllib.request.Request(f"{API_URL}/v1/api-key/status", headers={
                "Authorization": f"Bearer {self.key.split('.')[0]}", "X-OpenMates-SDK": "rest_api"})
            try:
                with urllib.request.urlopen(req, timeout=60) as resp:  # noqa: S310 - fixed https dev URL
                    return int(json.load(resp)["credits"])
            except urllib.error.HTTPError as exc:
                if exc.code != 403 or not self.approve("rest_api", 60):
                    raise RuntimeError(f"api-key/status HTTP {exc.code}") from exc
        raise RuntimeError("api-key/status never approved")

    def revoke(self) -> None:
        try:
            self.cli_run("settings", "developers", "api-keys", "revoke", self.key_id, "--yes")
        except RuntimeError as exc:
            # The host CLI session can be refused after the device-approval client ran; log in again once.
            if "401" not in str(exc) or self.relogin is None:
                raise
            self.relogin()
            self.cli_run("settings", "developers", "api-keys", "revoke", self.key_id, "--yes")


def recorded_script(chat_setup: str, set_env_line: str, wait_health: str) -> str:
    """The in-box steps 4 to 8 as one script; waits for host markers between phases."""
    sync = lambda name: f'touch {CK}/{name}.ready; while [ ! -f {CK}/{name}.go ]; do sleep 2; done'  # noqa: E731
    return f"""cd /root; export PATH=/root/.local/bin:$PATH
# The runtime monitor runs every minute and must never block server commands (TASK-702):
# start one monitor run and run `server check` while it is still going.
echo '$ openmates server check (while the runtime monitor runs)'
systemctl start --no-block openmates-core-runtime-monitor.service 2>/dev/null; sleep 1
openmates server check --path /root/openmates > {CK}/check-during-monitor.txt 2>&1; echo "exit=$?" >> {CK}/check-during-monitor.txt
tail -4 {CK}/check-during-monitor.txt
# Two CLI commands can briefly share the local client store; retry only that refusal.
unlocked() {{ for i in $(seq 1 20); do out=$("$@" 2>&1); grep -q 'already in use by another native client' <<<"$out" || {{ echo "$out"; return; }}; sleep 3; done; echo "$out"; }}
echo '$ openmates server ai key openmates --key <saved key> --path /root/openmates --no-wait'
openmates server ai key openmates --key "$(cat {CK}/key)" --path /root/openmates --no-wait | grep -v 'sk-api' | tee {CK}/key-saved.txt
rm -f {CK}/key
{set_env_line}
set_env_line {CLOUD_URL_ENV} {API_URL}
echo '$ openmates server start'; openmates server start --path /root/openmates | tail -5 | tee {CK}/restart.txt
{wait_health}
echo '$ openmates server ai status (registers this server as a device)'; openmates server ai status --path /root/openmates 2>&1 | tail -12
{sync("approve")}
echo '$ openmates server ai status'; openmates server ai status --path /root/openmates 2>&1 | tail -12 | tee {CK}/status-ok.txt
{chat_setup}
echo '$ openmates chats new "{Q_MATH}"'; {CHAT_ASK.format(q=Q_MATH)} | tee {CK}/chat-math.txt
echo '$ openmates chats new "{Q_SEARCH}"'; {CHAT_ASK.format(q=Q_SEARCH)} | tee {CK}/chat-search.txt
touch {CK}/chats.done
{sync("revoke")}
echo '$ openmates chats new "What is 2 plus 2?" (key revoked)'; {CHAT_ASK.format(q="What is 2 plus 2?")} | tee {CK}/chat-revoked.txt
echo '$ openmates server ai status'; openmates server ai status --path /root/openmates 2>&1 | tail -12 | tee {CK}/status-revoked.txt
touch {CK}/finished
"""


def cast_from_script(typescript: bytes, timing: str) -> str:
    """Convert util-linux `script -T` (classic timing) output into an asciicast v2 file."""
    body = typescript.split(b"\n", 1)[1] if b"\n" in typescript else b""
    events, clock, pos = [], 0.0, 0
    for line in timing.splitlines():
        parts = line.split()
        if len(parts) != 2:
            continue
        clock += float(parts[0])
        size = int(parts[1])
        events.append([round(clock, 3), "o", redact(body[pos:pos + size].decode("utf-8", "replace"))])
        pos += size
    header = {"version": 2, "width": 160, "height": 48, "timestamp": int(time.time()), "title": "self-host OpenMates key"}
    return "\n".join([json.dumps(header)] + [json.dumps(e) for e in events]) + "\n"


def render_video(cast: Path) -> str:
    """Render the cast with agg + ffmpeg when available; returns a short status string."""
    if not shutil.which("agg") or not shutil.which("ffmpeg"):
        return "cast only: install `agg` (asciinema-agg) and ffmpeg to render video"
    gif = cast.with_suffix(".gif")
    subprocess.run(["agg", str(cast), str(gif)], check=True, timeout=600)
    mp4 = cast.with_suffix(".mp4")
    subprocess.run(["ffmpeg", "-y", "-i", str(gif), "-movflags", "faststart", "-pix_fmt", "yuv420p",
                    "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", str(mp4)], check=True, capture_output=True, timeout=600)
    gif.unlink(missing_ok=True)
    return str(mp4)


def run_cloud_key(box, res, *, chat_script: str, set_env_line: str, wait_health: str) -> None:
    """Steps 1 to 9; see the module docstring. `box` is a selfhost_workshop_lib.Box with a running instance."""
    if not os.environ.get(APPROVAL_ENV):
        res.check(False, f"{APPROVAL_ENV} set (owner approval for the dev API)")
        return
    assert "dev." in API_URL, "cloud-key must never target production"
    out_dir = dta.ROOT / "test-results/ci-runs/selfhost-cloud-key" / datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    out_dir.mkdir(parents=True, exist_ok=True)
    res.data["output_dir"] = str(out_dir)
    created = datetime.now(UTC).isoformat()
    test_name, creds = "selfhost-cloud-key", None
    state = Path(tempfile.mkdtemp(prefix="ck-owner-"))
    os.chmod(state, 0o700)
    try:
        # The CLI login helper imports repo TypeScript, which needs installed node deps; a fresh
        # worktree has none, so run the helper from a checkout that has them.
        if not (dta.ROOT / "frontend/packages/ui/node_modules").exists():
            dta.ROOT = Path(os.environ.get("OPENMATES_NODE_CHECKOUT", str(Path.home() / "projects/OpenMates")))
        creds = dta.provision_throwaway(test_name)
        dta.login_state(creds, state)
        owner = Owner(state)
        owner.relogin = lambda: dta.login_state(creds, state)
        res.check(True, "1. throwaway dev account provisioned, CLI logged in")
        owner.create_key()
        res.check(bool(owner.key.startswith("sk-api-") and owner.key_id), "2. API key created (never printed)")
        before = owner.credits()
        res.check(before > 0, "3. balance before read", f"{before} credits")
        _run_box(box, res, owner, out_dir, before, chat_script, set_env_line, wait_health)
    except Exception as exc:  # noqa: BLE001 - any host-side failure is a FAIL line, cleanup still runs
        res.check(False, "cloud-key host flow", redact(f"{type(exc).__name__}: {exc}"))
    finally:
        box.run(f"rm -f {CK}/key", 30)
        receipt = dta.finish_throwaway(creds["OPENMATES_TEST_ACCOUNT_EMAIL"], test_name, created, creds) if creds else {}
        shutil.rmtree(state, ignore_errors=True)
        res.data["throwaway_receipt"] = {k: v.get("status") if isinstance(v, dict) else v for k, v in receipt.items()}


def _wait_marker(box, name: str, seconds: int) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if box.run(f"test -f {CK}/{name}", 30)[0] == 0:
            return True
        time.sleep(5)
    return False


def _run_box(box, res, owner: Owner, out_dir: Path, before: int, chat_script: str, set_env_line: str, wait_health: str) -> None:
    box.run(f"rm -rf {CK}; mkdir -p {CK}; chmod 700 {CK}", 30)
    box.put_text(owner.key, f"{CK}/key")
    setup = chat_script.split("s=$(date +%s)")[0]  # signup part of the CHAT snippet (account creation only)
    box.put_text(recorded_script(setup, set_env_line, wait_health), f"{CK}/steps.sh", 0o700)
    box.run(f"nohup script -q -f -T {CK}/timing -m classic -c 'bash {CK}/steps.sh' {CK}/typescript >/dev/null 2>&1 &", 30)
    ready = _wait_marker(box, "approve.ready", 900)
    saved = box.run(f"cat {CK}/key-saved.txt {CK}/restart.txt", 30)[1]
    during = box.run(f"cat {CK}/check-during-monitor.txt", 30)[1]
    res.check("exit=0" in during and "server command is running" not in during and "credential store" not in during,
              "4a. `server check` succeeds while the runtime monitor runs (no lock refusal)", redact(during.strip()[-200:]))
    if not res.check(ready and "Saved your OpenMates API key" in saved,
                     "4. key saved, cloud URL set, restarted, device registered", redact(saved.strip()[-300:])):
        return
    res.check(owner.approve("selfhost"), "5a. host approved the server device (access_type selfhost)")
    box.run(f"touch {CK}/approve.go", 30)
    ok_chats = _wait_marker(box, "chats.done", 1500)
    status = box.run(f"cat {CK}/status-ok.txt", 30)[1]
    res.check(bool(re.search(r"\bok\b", status)), "5b. `server ai status` shows state ok", redact(status.strip()[-200:]))
    math = redact(box.run(f"cat {CK}/chat-math.txt", 30)[1])
    # An answer counts only when the turn finished: the skill embed alone is not an answer.
    math_answer = math.split("```")[-1]
    # Each answer is printed once: the streamed text is never repeated after the turn ends.
    res.check("391" in math_answer and CHAT_ERROR not in math and math.count("391") == math_answer.count("391"),
              "6a. chat '17 times 23' answers 391 via the cloud key", math_answer.strip()[-200:])
    search = redact(box.run(f"cat {CK}/chat-search.txt", 30)[1])
    search_answer = search.split("```")[-1]
    # The embed reference may be spaced or compact JSON.
    search_lines = [line for line in search.splitlines() if len(line) > 40 and "```" not in line and '"type"' not in line]
    res.check(ok_chats and re.search(r'"skill_id":\s*"search"', search) is not None and "Berlin" in search_answer
              and all(search.count(line) == 1 for line in search_lines)
              and CHAT_ERROR not in search,
              "6b. web-search chat runs the search skill and answers about Berlin", search_answer.strip()[-200:])
    _, logs = box.run("for c in $(docker ps --format '{{.Names}}' | grep -E '^(api|.*worker)'); do docker logs $c 2>&1 | "
                      "grep -i -E 'OpenMatesCloud|openmates_cloud|decide' | tail -40; done", 120)
    logs = redact(logs)
    (out_dir / "box-cloud-log-lines.txt").write_text(logs)
    res.data["decision_log_lines"] = len(logs.splitlines())
    # A decide call that reached the cloud but was refused is not proof: require an answered one.
    answered = [line for line in logs.splitlines()
                if "openmates/decide" in line and '"success": true' in line]
    res.check(bool(answered), "6c. a preprocessing decision was answered by the cloud decide endpoint",
              f"{len(answered)} answered of {len(logs.splitlines())} lines; see box-cloud-log-lines.txt")
    after = owner.credits()
    res.data.update(credits_before=before, credits_after=after, credits_delta=before - after)
    res.check(after < before, "7. owner balance dropped (billed to key owner)", f"{before} -> {after} (delta {before - after})")
    owner.revoke()
    box.run(f"touch {CK}/revoke.go", 30)
    done = _wait_marker(box, "finished", 600)
    revoked = redact(box.run(f"cat {CK}/chat-revoked.txt", 30)[1])
    res.check(done and INVALID_KEY_TEXT in revoked and INVALID_KEY_HINT in revoked,
              "8a. revoked key: chat shows the standard error plus the admin hint", revoked.strip()[-200:])
    st = box.run(f"cat {CK}/status-revoked.txt", 30)[1]
    res.check("invalid_key" in st, "8b. `server ai status` shows invalid_key", redact(st.strip()[-150:]))
    _save_recording(box, res, out_dir)


def _save_recording(box, res, out_dir: Path) -> None:
    typescript = box.sbx.files.read(f"{CK}/typescript", format="bytes")
    timing = box.sbx.files.read(f"{CK}/timing")
    cast = out_dir / "selfhost-cloud-key.cast"
    cast.write_text(cast_from_script(bytes(typescript), timing))
    clean = not KEY_RE.search(cast.read_text())
    status = render_video(cast) if clean else "not rendered: key pattern found"
    res.check(clean and cast.stat().st_size > 1000, "9. terminal recording saved (script -> asciicast)", f"{cast}; {status}")
