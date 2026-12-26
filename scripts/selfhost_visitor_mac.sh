#!/bin/zsh
# Visitor test of "install your own server" on a throwaway macOS CI runner
# (.github/workflows/cli-release.yml, input visitor_test). It types the public
# commands into fresh zsh terminals with the PATH a new Mac has, and checks what
# a visitor sees without Docker, with Docker stopped, with too little memory and
# with everything in place. Never run it on a personal Mac: it installs Docker
# tools and starts containers.
#   selfhost_visitor_mac.sh terminal   -> installer and Docker messages only
#   selfhost_visitor_mac.sh full       -> also Colima, install, sign-up, one answer
set -u
MODE=$1
FAILED=0
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "CI runners only"; exit 2; }

ENV_ARGS=()
# A terminal as macOS opens it: only the system PATH, plus an optional addition.
# Extra variables reach the commands through ENV_ARGS.
terminal() {
  local extra=$1; shift
  local base; base=$(env -i PATH= /usr/libexec/path_helper -s | sed 's/^PATH="\([^"]*\)".*/\1/')
  printf '%s\n' "$@" | env -i HOME="$HOME" USER="$USER" SHELL=/bin/zsh TERM=xterm \
    PATH="${extra}${base}" OPENMATES_VERSION="$VERSION" \
    OPENMATES_DOWNLOAD_BASE="file://$RELEASE_DIR" "${ENV_ARGS[@]}" /bin/zsh -f -s 2>&1
}
expect() { # <name> <output> <wanted text>
  if [[ "$2" == *"$3"* ]]; then echo "PASS $1"; else echo "FAIL $1 (wanted: $3)"; FAILED=1; fi
}
LINE1="sh '$GITHUB_WORKSPACE/frontend/apps/website/static/install.sh'"

echo "== Machine: $(sw_vers -productVersion) $(uname -m), $(( $(sysctl -n hw.memsize) / 1000000000 )) GB memory"
out=$(terminal "" "$LINE1"); echo "$out"
last=$(print -r -- "$out" | tail -n 1 | sed 's/^ *//')
expect "the last printed line is the install command" "$last" "openmates server install"

echo "== Line 1, then the printed line, in one terminal, without Docker"
rm -f "$HOME/.local/bin/openmates" /usr/local/bin/openmates /opt/homebrew/bin/openmates 2>/dev/null
out=$(terminal "" "$LINE1" "$last"); echo "$out"
[[ "$out" == *"command not found"* ]] && { echo "FAIL command not found"; FAILED=1; }
expect "missing Docker is explained" "$out" "install and start Docker first"
if [ -d /opt/homebrew/bin ]; then
  echo "== The same with Homebrew on the PATH"
  out=$(terminal "/opt/homebrew/bin:" "$LINE1" "openmates --version" "command -v openmates"); echo "$out"
  expect "openmates works in the same terminal" "$out" "/opt/homebrew/bin/openmates"
fi
[ "$MODE" = full ] || exit $FAILED

echo "== Docker tools"
brew install --quiet colima docker docker-compose || exit 1
mkdir -p "$HOME/.docker/cli-plugins"
ln -sfn "$(brew --prefix)/opt/docker-compose/bin/docker-compose" "$HOME/.docker/cli-plugins/docker-compose"
INSTALL="openmates server install --image-tag $IMAGE_TAG"
BREW="$(brew --prefix)/bin:"
out=$(terminal "$BREW" "$INSTALL"); echo "$out"
expect "stopped Docker is explained" "$out" "Docker is not ready"

echo "== Too little memory"
colima start --cpu 4 --memory 3 --disk 60 || exit 1
out=$(terminal "$BREW" "$INSTALL"); echo "$out"
expect "too little memory is explained" "$out" "Not enough memory"
[[ "$out" == *Downloading* ]] && { echo "FAIL download started before the memory message"; FAILED=1; }
colima stop && colima start --cpu 4 --memory 8 || exit 1

echo "== Line 2 with everything in place"
ENV_ARGS=("OPENMATES_OPENROUTER_API_KEY=$OPENROUTER_KEY")
start=$SECONDS
out=$(terminal "$BREW" "$INSTALL" 'echo "install exit $?"' | tee /dev/stderr)
ENV_ARGS=()
echo "TIMING install_s=$((SECONDS - start))"
expect "install succeeds" "$out" "install exit 0"
expect "install ends with a running server" "$out" "OpenMates is running."
docker ps --format '{{.Names}} {{.Status}}'

echo "== Sign up with the invite code and ask one question"
export OPENMATES_API_URL=http://localhost:8000 OPENMATES_APP_URL=http://localhost:5173
export PATH="$HOME/.local/bin:$PATH"
setting() { grep "^$1=" "$HOME/openmates/.env" | head -1 | cut -d= -f2-; }
email=visitor@example.org
export OPENMATES_CLI_SIGNUP_PASSWORD="Vs-$(openssl rand -hex 12)-Aa1!"
export REDISCLI_AUTH="$(setting DRAGONFLY_PASSWORD)"
fifo=$RUNNER_TEMP/code.fifo; mkfifo "$fifo"
openmates signup --email $email --username visitor --invite-code "$(setting SELF_HOST_FIRST_INVITE_CODE)" \
  --skip-2fa true --skip-recovery-key true --yes --json < "$fifo" > "$RUNNER_TEMP/signup.out" 2>&1 &
signup=$!
exec 3> "$fifo"
code=
for i in {1..60}; do
  code=$(docker exec -e REDISCLI_AUTH cache redis-cli --no-auth-warning get "email_verification:$email" 2>/dev/null | tr -dc 0-9)
  [ ${#code} = 6 ] && break
  sleep 2
done
print -u3 -- "$code"; exec 3>&-
wait $signup; echo "signup exit $?"
start=$SECONDS
out=$(openmates chats new "What is 17 times 23?" 2>&1); print -r -- "$out" | tail -15
echo "TIMING first_answer_s=$((SECONDS - start))"
expect "the first question is answered" "$out" "391"
exit $FAILED
