#!/usr/bin/env bash
# scripts/apple_real_app_start.sh
#
# The real-app start check (owner, 22 Dec 2026; required before every TestFlight
# build): installs the REAL Debug app in the iOS simulator on the GitHub macOS
# runner and measures, from the tap on its Home Screen icon to a usable start
# screen (composer can be tapped, page not shifted):
#   before   the previous build (REAL_START_PREV_COMMIT) with its own web app:
#            fresh install, then a normal second start
#   update   this build installed over the previous one, keeping its saved
#            files (service worker cache, launch picture), with this web app
#   fresh    this build on a clean install
# each followed by a normal second start. The web app of each version is built
# here and served on the runner under the app's own host name (/etc/hosts),
# so no traffic reaches a real server; a signed-out start needs no backend.
#
# Runs in the subject checkout after scripts/ci_apple.py built the UI products
# (isolated-tests.yml, apple job, when specs name WebShellRealStartUITests).
# Writes test-results/apple-ui/real-start/{summary.json,summary.md,<label>/...}
# and exits non-zero when a start is not usable or too slow.
set -uo pipefail

OUT="$PWD/test-results/apple-ui/real-start"
# A run for several devices builds in one folder per device; this check uses the iPhone's.
for part in DerivedData SourcePackages; do
  if [ ! -e "test-results/apple-ui/$part" ] && [ -d "test-results/apple-ui/iphone/$part" ]; then
    ln -s "iphone/$part" "test-results/apple-ui/$part"
  fi
done
PRODUCTS="$PWD/test-results/apple-ui/DerivedData/Build/Products"
PREV="${REAL_START_PREV_COMMIT:?REAL_START_PREV_COMMIT names the previous build}"
SIM_NAME="${REAL_START_SIMULATOR:-iPhone 17}"
SERVER="$(cd "$(dirname "$0")" && pwd)/apple_real_app_start_server.mjs"
# Owner-granted known open points for ONE exact source commit (never a general
# waiver), next to this script: CI's tooling checkout holds only scripts/.
KNOWN_OPEN_FILE="$(cd "$(dirname "$0")" && pwd)/apple_real_app_start_known_open.json"
HOSTS=(app.dev.openmates.org api.dev.openmates.org dev.openmates.org openmates.org app.openmates.org api.openmates.org)
# Owner limits: a normal start about one second, the others not several seconds.
SECOND_LIMIT_MS="${REAL_START_SECOND_LIMIT_MS:-1200}"
FIRST_LIMIT_MS="${REAL_START_FIRST_LIMIT_MS:-3000}"
[ "${1:-}" = web ] && OUT="$RUNNER_TEMP/real-start-web-logs"
mkdir -p "$OUT"
log() { printf '[real-start] %s\n' "$*"; }
die() { log "FAILED: $*"; printf '{"status":"error","error":"%s"}\n' "$*" > "$OUT/summary.json"; exit 1; }

# --- 1. The two web apps -------------------------------------------------------
has_rust_core() { # <web build>: a build without the core file is not the app people run
  [ -n "$(find "$1/_app" -name 'openmates_browser_bg*.wasm' -size +100k -print -quit 2>/dev/null)" ]
}

build_web() { # <checkout> <commit> <dest>
  local dir="$1" sha="$2" dest="$3"
  log "web build for ${sha:0:10}"
  (
    cd "$dir" || exit 1
    pnpm install --frozen-lockfile > "$OUT/web-install-${sha:0:10}.log" 2>&1 || exit 1
    cp frontend/apps/web_app/svelte.config.docker.js frontend/apps/web_app/svelte.config.js
    printf '\nconfig.kit.version = { ...config.kit.version, name: %s };\n' "'$sha'" >> frontend/apps/web_app/svelte.config.js
    # The Vercel build itself, so the check runs what people get: with the shared Rust core.
    VERCEL_GIT_COMMIT_REF=dev OPENMATES_CI_PRECOMPRESS=0 CARGO_TARGET_DIR="$RUNNER_TEMP/real-start-cargo" \
      node frontend/apps/web_app/scripts/vercel-build.mjs > "$OUT/web-build-${sha:0:10}.log" 2>&1 || exit 1
  ) || { tail -40 "$OUT/web-build-${sha:0:10}.log" 2>/dev/null; return 1; }
  has_rust_core "$dir/frontend/apps/web_app/build" || { log "web build for ${sha:0:10} has no Rust core file"; return 1; }
  rm -rf "$dest" && cp -R "$dir/frontend/apps/web_app/build" "$dest"
}

checkout() { # <commit> <dir>: a clean copy, so earlier lane steps (linked helper packages) never leak in
  rm -rf "$2"; git worktree prune
  git cat-file -e "$1^{commit}" 2>/dev/null || git fetch --quiet --depth=1 origin "$1" || return 1
  git worktree add --force --detach "$2" "$1" > /dev/null
}

NEW_SHA="$(git rev-parse HEAD)"
PREV_DIR="$RUNNER_TEMP/real-start-prev"
WEB_STATUS="$RUNNER_TEMP/real-start-web.status"

# Web phase (`... web`): runs in the Linux job apple-real-start-web while the Mac
# compiles, and uploads both builds. The Mac run downloads them (REAL_START_WEB_ARTIFACT)
# or, without that job, builds them itself. A cached previous web build is reused.
web_phase() {
  rm -f "$WEB_STATUS"
  if [ -f "$RUNNER_TEMP/web-prev/index.html" ] && has_rust_core "$RUNNER_TEMP/web-prev"; then log "web build for ${PREV:0:10} restored from cache"
  else
    checkout "$PREV" "$PREV_DIR" || { echo "checkout previous build $PREV" > "$WEB_STATUS"; return 1; }
    build_web "$PREV_DIR" "$PREV" "$RUNNER_TEMP/web-prev" || { echo "web build of the previous version" > "$WEB_STATUS"; return 1; }
  fi
  checkout "$NEW_SHA" "$RUNNER_TEMP/real-start-head" || { echo "checkout this version" > "$WEB_STATUS"; return 1; }
  build_web "$RUNNER_TEMP/real-start-head" "$NEW_SHA" "$RUNNER_TEMP/web-new" || { echo "web build of this version" > "$WEB_STATUS"; return 1; }
  echo ok > "$WEB_STATUS"
}
if [ "${1:-}" = web ]; then web_phase; code=$?; cat "$WEB_STATUS"; exit $code; fi

fetch_web() { # wait for the Linux job's artifact, at most 30 min
  local name="$REAL_START_WEB_ARTIFACT" run="$GITHUB_RUN_ID" job state
  log "waiting for the web builds from the Linux job"
  for _ in $(seq 1 180); do
    if gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run/artifacts?name=$name" --jq '.total_count' 2>/dev/null | grep -qx '[1-9][0-9]*'; then
      gh run download "$run" -R "$GITHUB_REPOSITORY" -n "$name" -D "$RUNNER_TEMP/real-start-web-in" > /dev/null || return 1
      rm -rf "$RUNNER_TEMP/web-prev" "$RUNNER_TEMP/web-new"
      mv "$RUNNER_TEMP/real-start-web-in/web-prev" "$RUNNER_TEMP/web-prev" && mv "$RUNNER_TEMP/real-start-web-in/web-new" "$RUNNER_TEMP/web-new" || return 1
      cp "$RUNNER_TEMP/real-start-web-in/real-start-web-logs/"*.log "$OUT/" 2>/dev/null || true
      echo ok > "$WEB_STATUS"; return 0
    fi
    state="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run/jobs" --jq '.jobs[]|select(.name=="apple-real-start-web")|.conclusion // ""' 2>/dev/null)"
    case "$state" in failure|cancelled|timed_out) echo "web builds failed in the Linux job apple-real-start-web" > "$WEB_STATUS"; return 1;; esac
    sleep 10
  done
  echo "web builds from the Linux job did not arrive within 30 min" > "$WEB_STATUS"; return 1
}

if [ -n "${REAL_START_WEB_ARTIFACT:-}" ]; then fetch_web; else web_phase; fi
[ "$(cat "$WEB_STATUS" 2>/dev/null)" = ok ] || die "$(cat "$WEB_STATUS" 2>/dev/null || echo 'web builds did not report')"
# --- 3. This build's test run file ------------------------------------------
XCTESTRUN="$(find "$PRODUCTS" -maxdepth 1 -name '*.xctestrun' ! -name 'OpenMates_recorded.xctestrun' ! -name 'OpenMates_real_start_prev.xctestrun' | head -1)"
test -f "$XCTESTRUN" || die "no built .xctestrun under $PRODUCTS"

# --- 4. Local hosts, certificate and server ------------------------------------
OPENSSL="$(brew --prefix openssl@3 2>/dev/null)/bin/openssl"; [ -x "$OPENSSL" ] || OPENSSL="$(command -v openssl)"
CERTS="$RUNNER_TEMP/real-start-certs"; mkdir -p "$CERTS"
san="$(printf 'DNS:%s,' "${HOSTS[@]}")"; san="${san%,}"
"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=OpenMates real-start CI root" \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign \
  -keyout "$CERTS/ca.key" -out "$CERTS/ca.pem" 2>/dev/null || die "make the CI root certificate"
"$OPENSSL" req -newkey rsa:2048 -nodes -subj "/CN=app.dev.openmates.org" \
  -keyout "$CERTS/site.key" -out "$CERTS/site.csr" 2>/dev/null || die "make the site key"
printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' "$san" > "$CERTS/site.ext"
"$OPENSSL" x509 -req -in "$CERTS/site.csr" -CA "$CERTS/ca.pem" -CAkey "$CERTS/ca.key" -CAcreateserial \
  -days 2 -extfile "$CERTS/site.ext" -out "$CERTS/site.pem" 2>/dev/null || die "sign the site certificate"
for h in "${HOSTS[@]}"; do printf '127.0.0.1 %s\n::1 %s\n' "$h" "$h" | sudo tee -a /etc/hosts > /dev/null; done
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder 2>/dev/null || true

SITE="$RUNNER_TEMP/real-start-site"
ln -sfn "$RUNNER_TEMP/web-new" "$SITE"
sudo "$(command -v node)" "$SERVER" "$SITE" "$CERTS/site.pem" "$CERTS/site.key" 443 > "$OUT/server.log" 2>&1 &
SERVER_PID=$!
trap 'sudo kill "$SERVER_PID" 2>/dev/null' EXIT
for _ in $(seq 1 50); do curl -s --cacert "$CERTS/ca.pem" -o /dev/null https://app.dev.openmates.org/ && break; sleep 0.2; done
curl -sf --cacert "$CERTS/ca.pem" -o /dev/null https://app.dev.openmates.org/ || die "local web app server not reachable"

# --- 5. Simulator --------------------------------------------------------------
UDID="$(xcrun simctl list devices available -j | SIM="$SIM_NAME" node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{ const all=Object.entries(JSON.parse(s).devices);
  const d=all.filter(([k])=>k.includes("iOS")).flatMap(([,v])=>v).find(x=>x.name===process.env.SIM);
  if(!d) process.exit(1); console.log(d.udid); });')" || die "no $SIM_NAME simulator"
xcrun simctl boot "$UDID" 2>/dev/null; xcrun simctl bootstatus "$UDID" -b > /dev/null || die "simulator boot"
xcrun simctl keychain "$UDID" add-root-cert "$CERTS/ca.pem" || die "trust the CI root in the simulator"
BUNDLE=org.openmates.app
NEW_APP="$(find "$PRODUCTS" -maxdepth 2 -name 'OpenMates.app' -path '*iphonesimulator*' | head -1)"
test -d "$NEW_APP" || die "built OpenMates.app not found under $PRODUCTS"

run_case() { # <label> <xctestrun> <OpenMates.app>
  local label="$1" run="$2" app="$3" dir="$OUT/$1"
  mkdir -p "$dir"
  log "case $label"
  # test-without-building does not install the target app before a test that only taps
  # its icon (run 51360275337: no OpenMates icon on the Home Screen), so the check
  # installs it like the App Store or TestFlight does: over an existing copy, data kept.
  if ! xcrun simctl install "$UDID" "$app" > "$dir/install.log" 2>&1; then
    printf '%s exit=1 install-failed\n' "$label" >> "$OUT/rows.txt"; return
  fi
  # This Debug build starts the native interface unless told otherwise; release builds
  # (TestFlight, App Store) start the web interface. Store the release default in the
  # app's own preferences so every case measures what people run (runs up to 51415797283
  # measured the native interface by mistake). Read back, never assumed.
  local data_dir prefs
  data_dir="$(xcrun simctl get_app_container "$UDID" "$BUNDLE" data 2>/dev/null)"
  prefs="$data_dir/Library/Preferences/$BUNDLE"
  if [ -z "$data_dir" ] \
    || ! xcrun simctl spawn "$UDID" defaults write "$prefs" openmates.appInterface.mode.v1 -string web > "$dir/interface.log" 2>&1 \
    || [ "$(xcrun simctl spawn "$UDID" defaults read "$prefs" openmates.appInterface.mode.v1 2>>"$dir/interface.log")" != "web" ]; then
    printf '%s exit=1 why=web interface could not be selected (interface.log)\n' "$label" >> "$OUT/rows.txt"; return
  fi
  local since; since="$(date '+%Y-%m-%d %H:%M:%S')"
  printf 'case %s from %s\n' "$label" "$since" >> "$OUT/marks.txt"
  # The app's info lines (page ready, start guard) are kept only in memory unless
  # persisted: run 51429913393 lost them for every start but the last.
  xcrun simctl spawn "$UDID" log config --subsystem org.openmates.app --mode "level:info,persist:info" > /dev/null 2>&1 || true
  # Runner load next to the start times: is the Mac or the app slow?
  ( while :; do printf '%s %s\n' "$(date '+%H:%M:%S')" "$(uptime | sed 's/.*load averages*: //')"; sleep 5; done ) > "$dir/load.log" 2>&1 &
  local load_pid=$!
  TEST_RUNNER_OPENMATES_REAL_START_LABEL="$label" xcodebuild test-without-building \
    -xctestrun "$run" -destination "id=$UDID" \
    -only-testing:OpenMatesUITests/WebShellRealStartUITests/testRealAppStartsUsableFromTheIcon \
    -resultBundlePath "$dir/result.xcresult" > "$dir/xcode.log" 2>&1
  local code=$?
  kill "$load_pid" 2>/dev/null
  xcrun xcresulttool export attachments --path "$dir/result.xcresult" --output-path "$dir/attachments" > /dev/null 2>&1 || true
  # The app's own log (page ready time, start guard, routing) for this case.
  xcrun simctl spawn "$UDID" log show --info --debug --style compact --start "$since" \
    --predicate 'subsystem == "org.openmates.app" OR process == "OpenMates"' > "$dir/app.log" 2>&1 || true
  # The page's own requests run in WebKit's network process, not in the app.
  xcrun simctl spawn "$UDID" log show --info --style compact --start "$since" \
    --predicate 'process == "com.apple.WebKit.Networking" AND (category == "Network" OR category == "Loading" OR category == "ResourceLoading" OR category == "connection")' \
    > "$dir/webkit-net.log" 2>&1 || true
  local line; line="$(grep -hoE 'REAL_APP_START label=[^ ]* first_ms=[0-9]* second_ms=[0-9]*( link_ms=[0-9]*)?' "$dir/xcode.log" | tail -1)"
  # Without a measurement, the test's first failure says what was on the screen.
  local why; why="$(grep -hoE 'error: .*' "$dir/xcode.log" | head -1 | sed -E 's/^error: -\[[^]]*\] : //' | tr -d '\r' | cut -c1-200)"
  # Every failed assertion of this case, so the verdict can tell which check failed.
  grep -hoE 'error: .*' "$dir/xcode.log" | sed -E 's/^error: -\[[^]]*\] : //' | tr -d '\r' | cut -c1-300 > "$dir/errors.txt" || true
  printf '%s exit=%s %s\n' "$label" "$code" "${line:-no-measurement why=${why:-unknown}}" >> "$OUT/rows.txt"
}


# --- 6. The previous build (only the update case needs it) -------------------
# Its preparation runs after the new-app case has reported, and a failure here is
# recorded as the update case's problem instead of erasing the new-app results.
prep_fail() { log "FAILED (previous build): $*"; PREP_ERR="$*"; return 1; }
prepare_previous() {
  # The previous app build needs the previous source with its packages.
  if [ ! -d "$RUNNER_TEMP/real-start-prev-app/OpenMates.app" ]; then
    checkout "$PREV" "$PREV_DIR" || { prep_fail "checkout previous build $PREV"; return 1; }
    (cd "$PREV_DIR" && pnpm install --frozen-lockfile > "$OUT/prev-install.log" 2>&1) || { prep_fail "install of the previous version (log: prev-install.log)"; return 1; }
  fi

  PREV_APP_CACHE="$RUNNER_TEMP/real-start-prev-app/OpenMates.app"
  if [ -d "$PREV_APP_CACHE" ]; then
    log "app build for ${PREV:0:10} restored from cache"; PREV_APP="$PREV_APP_CACHE"
  else
    log "app build for ${PREV:0:10}"
    (
      cd "$PREV_DIR" || exit 1
      (cd frontend/packages/ui && node scripts/build-tokens.js && node scripts/build-translations.js) > "$OUT/prev-prereq.log" 2>&1 || exit 1
      # The job restored the pinned Whistle assets into its own checkout; the clean copy
      # gets a real copy (prepare-build.py refuses symlinks), --fetch fills any pin that differs.
      mkdir -p .runtime && { [ -d "$OLDPWD/.runtime/whistle-assets" ] && cp -R "$OLDPWD/.runtime/whistle-assets" .runtime/ || true; }
      python3 apple/WhistleBridge/prepare-build.py --fetch >> "$OUT/prev-prereq.log" 2>&1 || exit 1
      CARGO_HOME="$OLDPWD/.tmp/apple-core-cargo" RUSTUP_HOME="$OLDPWD/.tmp/apple-core-rustup" \
      OPENMATES_CORE_TARGET_DIR="$OLDPWD/target/apple-core/cargo" \
      xcodebuild build -project apple/OpenMates.xcodeproj -scheme OpenMates_iOS \
        -destination "platform=iOS Simulator,name=$SIM_NAME" \
        -derivedDataPath "$RUNNER_TEMP/real-start-prev-dd" \
        -clonedSourcePackagesDirPath "$OLDPWD/test-results/apple-ui/SourcePackages" \
        -skipPackagePluginValidation -skipMacroValidation \
        CODE_SIGNING_ALLOWED=NO CODE_SIGN_IDENTITY= ENABLE_USER_SCRIPT_SANDBOXING=NO EXCLUDED_ARCHS=x86_64 \
        OPENMATES_CORE_TEST_SUPPORT=YES 'OTHER_SWIFT_FLAGS=$(inherited) -DOPENMATES_CORE_TEST_SUPPORT' \
        > "$OUT/prev-app-build.log" 2>&1 || exit 1
    ) || { prep_fail "app build of the previous version (log: prev-app-build.log)"; return 1; }
    PREV_APP="$(find "$RUNNER_TEMP/real-start-prev-dd/Build/Products" -maxdepth 2 -name 'OpenMates.app' -path '*iphonesimulator*' | head -1)"
    if [ -d "$PREV_APP" ]; then mkdir -p "$(dirname "$PREV_APP_CACHE")"; cp -R "$PREV_APP" "$PREV_APP_CACHE"; fi
  fi
  test -d "$PREV_APP" || { prep_fail "previous OpenMates.app not found"; return 1; }

  # --- 3. This build's test run file, and a copy aimed at the previous app ------
  PREV_RUN="$PRODUCTS/OpenMates_real_start_prev.xctestrun"
  plutil -convert json -o - "$XCTESTRUN" | PREV_APP="$PREV_APP" node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      const run = JSON.parse(s); let changed = 0;
      // Same target test as scripts/ci_apple.py keep_recordings: IsUITestBundle, in
      // format 2 (TestConfigurations) or format 1 (one top-level entry per target).
      const visit = t => { if (t && t.IsUITestBundle) { t.UITargetAppPath = process.env.PREV_APP; changed++; } };
      const targets = run.TestConfigurations
        ? run.TestConfigurations.flatMap(c => c.TestTargets || [])
        : Object.values(run).filter(v => v && typeof v === "object" && "TestBundlePath" in v);
      targets.forEach(visit);
      if (!changed) { console.error("no UI test target in the .xctestrun; targets: " + targets.map(t => (t.BlueprintName || "?") + " keys=" + Object.keys(t).sort().join(",")).join(" | ")); process.exit(1); }
      process.stdout.write(JSON.stringify(run));
    });' > "$OUT/prev-run.json" || { prep_fail "patch the .xctestrun for the previous app"; return 1; }
  plutil -convert xml1 -o "$PREV_RUN" "$OUT/prev-run.json" || { prep_fail "write the previous-app .xctestrun"; return 1; }

}

# --- Verdict (written after every case) ------------------------------------------------------------------
verdict() { # writes summary.json/.md from rows.txt; exit code 1 when a case fails
KNOWN_OPEN_FILE="$KNOWN_OPEN_FILE" FIRST_LIMIT_MS="$FIRST_LIMIT_MS" SECOND_LIMIT_MS="$SECOND_LIMIT_MS" NEW_SHA="$NEW_SHA" PREV="$PREV" PREP_ERR="${PREP_ERR:-}" EXPECT="$1" node -e '
  const fs=require("fs"); const out=process.argv[1];
  const rows=fs.readFileSync(out+"/rows.txt","utf8").trim().split("\n").map(l=>{
    const m=l.match(/^(\S+) exit=(\d+).*?first_ms=(\d+) second_ms=(\d+)(?: link_ms=(\d+))?/); const label=l.split(" ")[0];
    const why=(l.match(/why=(.*)$/)||[])[1]||(l.includes("install-failed")?"app install failed":null);
    return m?{label,exit:+m[2],first_ms:+m[3],second_ms:+m[4],link_ms:m[5]?+m[5]:null}:{label,exit:+(l.match(/exit=(\d+)/)||[0,1])[1],first_ms:null,second_ms:null,why};});
  const F=+process.env.FIRST_LIMIT_MS, S=+process.env.SECOND_LIMIT_MS; const problems=[];
  if (process.env.PREP_ERR) problems.push("update: previous build not prepared: "+process.env.PREP_ERR);
  for (const want of process.env.EXPECT.split(",")) if (!rows.some(r=>r.label===want)) problems.push(want+": not run yet");
  // Known open points apply only to the exact source commit the owner named.
  let grant=null; if (fs.existsSync(process.env.KNOWN_OPEN_FILE)) {
    grant=(JSON.parse(fs.readFileSync(process.env.KNOWN_OPEN_FILE,"utf8")).entries||[]).find(e=>e.source===process.env.NEW_SHA)||null; }
  const known=new Set(grant?grant.checks:[]); const knownOpen=[];
  const flag=(check,text)=>{ if (known.has(check)) knownOpen.push(text); else problems.push(text); };
  for (const r of rows.filter(r=>r.label!=="before")) {
    const errs=fs.existsSync(out+"/"+r.label+"/errors.txt")?fs.readFileSync(out+"/"+r.label+"/errors.txt","utf8").split("\n").filter(Boolean):[];
    // Only failed chat-link assertions may be a known open point; any other failed assertion fails the case.
    const otherErrs=errs.filter(e=>!e.includes(" chat link: "));
    // The measured start must be the web interface: the shell logs its page-ready time.
    const appLog=fs.existsSync(out+"/"+r.label+"/app.log")?fs.readFileSync(out+"/"+r.label+"/app.log","utf8"):"";
    if (r.first_ms!==null&&!appLog.includes("Web shell page ready")) problems.push(r.label+": the web interface did not start (no page-ready line in app.log); this run measured something else");
    if (r.first_ms===null) problems.push(r.label+": not measured: "+(r.why||"no usable start screen"));
    else if (r.exit!==0&&(otherErrs.length||!errs.length)) problems.push(r.label+": "+(otherErrs[0]||r.why||"test failed (exit "+r.exit+")"));
    else { if (r.first_ms>F) flag("start_speed",r.label+": first start "+r.first_ms+" ms > "+F);
           if (r.second_ms>S) flag("start_speed",r.label+": second start "+r.second_ms+" ms > "+S);
           if (r.exit!==0||r.link_ms===null||r.link_ms>F) flag("chat_link",r.label+": chat link cold start "+(r.exit!==0?"chat not shown":(r.link_ms??"not shown")+" ms > "+F)); }
  }
  const summary={status:problems.length?"failed":"passed",source:process.env.NEW_SHA,previous:process.env.PREV,
    limits_ms:{first:F,second:S},rows,problems,known_open:knownOpen,known_open_grant:grant,note:"Real Debug app in the web interface (the release default) in the iOS simulator on the GitHub macOS runner, signed out; icon tap to tappable composer."};
  fs.writeFileSync(out+"/summary.json",JSON.stringify(summary,null,2));
  const md=["| case | first start | normal second start | chat link cold start | result |","|---|---|---|---|---|",
    ...rows.map(r=>`| ${r.label} | ${r.first_ms??"not usable"} ms | ${r.second_ms??"-"} ms | ${r.link_ms??"-"} ms | ${r.exit===0?"usable":"failed"+(r.why?": "+r.why:"")} |`)];
  fs.writeFileSync(out+"/summary.md",md.join("\n")+"\n"); console.log(md.join("\n"));
  if (knownOpen.length) console.log("Known open for this build only ("+grant.owner_receipt+"):\n"+knownOpen.join("\n"));
  if (problems.length) { console.log(problems.join("\n")); process.exit(1); }' "$OUT"
}

verdict_now() { verdict "$1" > "$OUT/verdict.log" 2>&1; local c=$?; cat "$OUT/verdict.log"; return $c; }
: > "$OUT/rows.txt"
# Baseline: Safari on the same simulator opens the same site cold. If Safari is as
# slow as the app, the runner is; if Safari is fast, the app is.
safari_baseline() {
  local since; since="$(date '+%H:%M:%S')"
  printf 'safari baseline from %s\n' "$since" >> "$OUT/marks.txt"
  xcrun simctl openurl "$UDID" "https://app.dev.openmates.org/" > "$OUT/safari.log" 2>&1 || true
  sleep 30
  xcrun simctl io "$UDID" screenshot "$OUT/safari-30s.png" >> "$OUT/safari.log" 2>&1 || true
  xcrun simctl terminate "$UDID" com.apple.mobilesafari >> "$OUT/safari.log" 2>&1 || true
  printf 'safari opened at %s; requests and times are in server.log from that time on\n' "$since" >> "$OUT/safari.log"
}
safari_baseline
# New app only: clean install, normal second start, chat link. Reported at once.
xcrun simctl uninstall "$UDID" "$BUNDLE" 2>/dev/null
run_case fresh "$XCTESTRUN" "$NEW_APP"
verdict_now fresh; FRESH_CODE=$?
log "fresh-install case reported (exit $FRESH_CODE); preparing the previous build for the update case"
cp "$OUT/server.log" "$OUT/server-fresh.log" 2>/dev/null || true
# Update: previous app + previous web on a clean install, then this app over it.
if prepare_previous; then
  ln -sfn "$RUNNER_TEMP/web-prev" "$SITE"
  xcrun simctl uninstall "$UDID" "$BUNDLE" 2>/dev/null
  run_case before "$PREV_RUN" "$PREV_APP"
  ln -sfn "$RUNNER_TEMP/web-new" "$SITE"
  run_case update "$XCTESTRUN" "$NEW_APP"
fi
cp "$OUT/server.log" "$OUT/server-copy.log" 2>/dev/null || true
verdict_now fresh,update
