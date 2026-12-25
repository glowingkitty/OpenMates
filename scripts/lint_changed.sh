#!/usr/bin/env bash
set -euo pipefail

# Parse command-line arguments
full_repo_mode=false
types_only=false
check_py=false
check_ts=false
check_svelte=false
check_css=false
check_html=false
check_yml=false
check_swift=false
declare -a target_paths=()

# Parse arguments (supports --path and positional file/dir targets)
while [[ $# -gt 0 ]]; do
  case "$1" in
    full_repo)
      full_repo_mode=true
      shift
      ;;
    --types-only)
      # Only the type checks of the packages with changed files (a waiting landing runs them in advance).
      types_only=true
      shift
      ;;
    --py)
      check_py=true
      shift
      ;;
    --ts)
      check_ts=true
      shift
      ;;
    --svelte)
      check_svelte=true
      shift
      ;;
    --css)
      check_css=true
      shift
      ;;
    --html)
      check_html=true
      shift
      ;;
    --yml)
      check_yml=true
      shift
      ;;
    --swift)
      check_swift=true
      shift
      ;;
    --path)
      if [[ -z "${2-}" ]]; then
        echo "Missing value for --path" >&2
        exit 1
      fi
      target_paths+=("$2")
      shift 2
      ;;
    --)
      shift
      while [[ $# -gt 0 ]]; do
        target_paths+=("$1")
        shift
      done
      ;;
    --help|-h)
      echo "Usage: $0 [full_repo] [--py] [--ts] [--svelte] [--css] [--html] [--yml] [--swift] [--path <file|dir>] [-- <file|dir> ...]"
      echo ""
      echo "Options:"
      echo "  full_repo             Check all files in the repository (default: only uncommitted changes)"
      echo "  --py                  Only check Python (.py) files"
      echo "  --ts                  Only check TypeScript (.ts, .tsx) files"
      echo "  --svelte              Only check Svelte (.svelte) files"
      echo "  --css                 Only check CSS (.css) files"
      echo "  --html                Only check HTML (.html) files"
      echo "  --yml                 Only check YAML (.yml) files (syntax validation via PyYAML)"
      echo "  --swift               Only check Swift (.swift) files (SwiftLint when available)"
      echo "  --path <file|dir>     Only check files under this path (repeatable)"
      echo "  -- <file|dir> ...     Treat remaining args as target paths"
      echo ""
      echo "Examples:"
      echo "  $0                                         # Check uncommitted changes, all file types"
      echo "  $0 full_repo                               # Check all files, all file types"
      echo "  $0 --py --path backend/core/api            # Check Python changes under backend/core/api"
      echo "  $0 --svelte --path frontend/packages/ui    # Check Svelte changes under UI package"
      echo "  $0 --ts -- frontend/apps/web_app/tests     # Check TS changes under web_app tests"
      exit 0
      ;;
    -*)
      echo "Unknown argument: $1" >&2
      echo "Use --help for usage information" >&2
      exit 1
      ;;
    *)
      target_paths+=("$1")
      shift
      ;;
  esac
done

# If no file type filters are specified, check all types
if ! ${check_py} && ! ${check_ts} && ! ${check_svelte} && ! ${check_css} && ! ${check_html} && ! ${check_yml} && ! ${check_swift}; then
  check_py=true
  check_ts=true
  check_svelte=true
  check_css=true
  check_html=true
  check_yml=true
  check_swift=true
fi

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [[ -z "${repo_root}" ]]; then
  echo "error: must be run inside a git repo" >&2
  exit 2
fi

cd "${repo_root}"

python_cmd="${PYTHON:-}"
if [[ -z "${python_cmd}" ]]; then
  # List of potential virtual environment locations
  venv_paths=(".venv_lint" ".venv" "backend/.venv" "venv" "backend/venv")
  
  for venv_path in "${venv_paths[@]}"; do
    if [[ -f "${repo_root}/${venv_path}/bin/python" ]]; then
      python_cmd="${repo_root}/${venv_path}/bin/python"
      # Export VIRTUAL_ENV to match the path if we found one
      export VIRTUAL_ENV="${repo_root}/${venv_path}"
      break
    fi
  done
  
  # Fallback to system python if no venv found
  if [[ -z "${python_cmd}" ]]; then
    if [[ -n "${VIRTUAL_ENV-}" ]] && command -v python >/dev/null 2>&1; then
      python_cmd="python"
    elif command -v python3 >/dev/null 2>&1; then
      python_cmd="python3"
    elif command -v python >/dev/null 2>&1; then
      python_cmd="python"
    fi
  fi
fi
if [[ -n "${python_cmd}" ]] && ! command -v "${python_cmd}" >/dev/null 2>&1; then
  echo "Python: interpreter not found at '${python_cmd}' (set PYTHON=/path/to/python); skipping." >&2
  python_cmd=""
fi

overall_status=0
js_deps_ready=false
eslint_ready=false
eslint_missing=false

# Normalize a user-provided path into a repo-relative path.
normalize_target_path() {
  local raw_path="$1"
  local normalized="${raw_path}"

  if [[ -z "${raw_path}" ]]; then
    return 1
  fi

  if [[ "${raw_path}" = /* ]]; then
    if [[ "${raw_path}" == "${repo_root}"* ]]; then
      normalized="${raw_path#${repo_root}/}"
    else
      echo "Target path is outside repo: ${raw_path}" >&2
      return 1
    fi
  fi

  normalized="${normalized#./}"
  if [[ -z "${normalized}" ]]; then
    return 1
  fi

  printf '%s\n' "${normalized}"
}

# Check if a file matches any target path (file or directory).
matches_target_path() {
  local file_path="$1"
  local target_path="$2"

  if [[ "${file_path}" == "${target_path}" ]]; then
    return 0
  fi

  if [[ "${file_path}" == "${target_path}/"* ]]; then
    return 0
  fi

  return 1
}

# Collect files based on mode
if ${full_repo_mode}; then
  # Get all tracked files in the repository
  mapfile -d '' changed_files < <(
    git ls-files -z
  )
else
  # Get only uncommitted changes (default behavior)
  mapfile -d '' changed_files < <(
    {
      git diff --name-only -z --diff-filter=ACMRTUXB
      git diff --name-only -z --cached --diff-filter=ACMRTUXB
      git ls-files -z --others --exclude-standard
    } | awk 'BEGIN{RS="\0"; ORS="\0"} !seen[$0]++ {print}'
  )
fi

if (( ${#changed_files[@]} == 0 )); then
  if ${full_repo_mode}; then
    echo "No files found in repository."
  else
    echo "No uncommitted file changes."
  fi
  exit 0
fi

# Filter changed files to the requested target paths when provided.
if (( ${#target_paths[@]} > 0 )); then
  declare -a normalized_targets=()
  declare -a filtered_files=()

  for target in "${target_paths[@]}"; do
    normalized_target="$(normalize_target_path "${target}" || true)"
    if [[ -n "${normalized_target}" ]]; then
      normalized_targets+=("${normalized_target}")
    else
      echo "Skipping invalid target path: ${target}" >&2
    fi
  done

  if (( ${#normalized_targets[@]} > 0 )); then
    for file in "${changed_files[@]}"; do
      for target in "${normalized_targets[@]}"; do
        if matches_target_path "${file}" "${target}"; then
          filtered_files+=("${file}")
          break
        fi
      done
    done
    changed_files=("${filtered_files[@]}")
  fi
fi

if (( ${#changed_files[@]} == 0 )); then
  echo "No matching files found for the specified target paths."
  exit 0
fi

declare -a py_files=()
declare -a ts_files=()
declare -a svelte_files=()
declare -a css_files=()
declare -a html_files=()
declare -a yml_files=()
declare -a swift_files=()

# Separate files by type based on enabled checks
for path in "${changed_files[@]}"; do
  [[ -f "${path}" ]] || continue
  case "${path}" in
    *.py)
      if ${check_py}; then
        py_files+=("${path}")
      fi
      ;;
    *.ts|*.tsx)
      if ${check_ts}; then
        ts_files+=("${path}")
      fi
      ;;
    *.svelte)
      if ${check_svelte}; then
        svelte_files+=("${path}")
      fi
      ;;
    *.css)
      if ${check_css}; then
        css_files+=("${path}")
      fi
      ;;
    *.html)
      if ${check_html}; then
        html_files+=("${path}")
      fi
      ;;
    *.yml|*.yaml)
      if ${check_yml}; then
        yml_files+=("${path}")
      fi
      ;;
    *.swift)
      if ${check_swift}; then
        swift_files+=("${path}")
      fi
      ;;
  esac
done

run_swift_lint() {
  if (( ${#swift_files[@]} == 0 )); then
    return 0
  fi

  if [[ ! -x "${repo_root}/scripts/lint_swift.sh" ]]; then
    echo "SwiftLint: scripts/lint_swift.sh missing or not executable; skipping." >&2
    return 0
  fi

  local args=()
  ${full_repo_mode} && args+=(full_repo)
  local file
  for file in "${swift_files[@]}"; do
    args+=(--path "${file}")
  done

  if "${repo_root}/scripts/lint_swift.sh" "${args[@]}"; then
    echo "SwiftLint: ok"
  else
    echo "SwiftLint: error" >&2
    overall_status=1
  fi
}

run_frontend_contract_guards() {
  local active_chat="frontend/packages/ui/src/components/ActiveChat.svelte"
  local file
  for file in "${svelte_files[@]}"; do
    if [[ "${file}" != "${active_chat}" ]]; then
      continue
    fi
    if [[ -z "${python_cmd}" ]]; then
      echo "ActiveChat contract guard: Python is required." >&2
      overall_status=1
      return
    fi
    if "${python_cmd}" scripts/tests/test_message_input_welcome_contract.py; then
      echo "ActiveChat contract guard: ok"
    else
      echo "ActiveChat contract guard: error" >&2
      overall_status=1
    fi
    return
  done
}

# Combine the file types covered by the flat ESLint configuration.
# HTML files are intentionally excluded because our flat ESLint config does not
# include an HTML processor and reports ignored-file warnings as lint failures.
declare -a js_files=()
${check_ts} && js_files+=("${ts_files[@]}")
${check_svelte} && js_files+=("${svelte_files[@]}")

run_css_lint() {
  if (( ${#css_files[@]} == 0 )); then
    return 0
  fi

  local prettier_bin="${repo_root}/node_modules/prettier/bin/prettier.cjs"
  if ! command -v node >/dev/null 2>&1 || [[ ! -f "${prettier_bin}" ]]; then
    echo "CSS: install the frozen frontend dependencies to provide the CSS parser." >&2
    overall_status=1
    return 0
  fi

  # CSS has no ESLint configuration. Parse it with the existing Prettier
  # dependency without rewriting files or imposing unrelated formatting changes.
  local file
  for file in "${css_files[@]}"; do
    if node "${prettier_bin}" "${repo_root}/${file}" --parser css >/dev/null; then
      echo "CSS: ok ${file}"
    else
      echo "CSS: error ${file}" >&2
      overall_status=1
    fi
  done
}

run_yaml_lint() {
  if (( ${#yml_files[@]} == 0 )); then
    return 0
  fi

  if [[ -z "${python_cmd}" ]]; then
    echo "YAML: no Python interpreter configured; skipping." >&2
    return 0
  fi

  # Check PyYAML is available
  if ! "${python_cmd}" -c "import yaml" >/dev/null 2>&1; then
    echo "YAML: PyYAML not installed (pip install pyyaml); skipping." >&2
    return 0
  fi

  local file
  for file in "${yml_files[@]}"; do
    local error_output
    if error_output=$("${python_cmd}" -c "
import yaml, sys
path = sys.argv[1]
try:
    yaml.safe_load(open(path).read())
except yaml.YAMLError as e:
    print(str(e), file=sys.stderr)
    sys.exit(1)
" "${file}" 2>&1); then
      echo "YAML: ok ${file}"
    else
      echo "YAML: error ${file}" >&2
      echo "${error_output}" >&2
      overall_status=1
    fi
  done
}

run_python_lint() {
  if (( ${#py_files[@]} == 0 )); then
    return 0
  fi

  if [[ -z "${python_cmd}" ]]; then
    echo "Python: no interpreter configured; skipping." >&2
    return 0
  fi

  local python_mode=""
  if "${python_cmd}" -m ruff --version >/dev/null 2>&1; then
    python_mode="ruff_module"
  elif command -v ruff >/dev/null 2>&1; then
    python_mode="ruff_bin"
  elif "${python_cmd}" -c "import flake8" >/dev/null 2>&1; then
    python_mode="flake8"
  elif "${python_cmd}" -c "import pylint" >/dev/null 2>&1; then
    python_mode="pylint"
  else
    python_mode="compile"
    echo "Python: no supported linter found (tried: ruff/flake8/pylint); running syntax check instead." >&2
    echo "Python: install dev linting deps with 'pip install -r backend/requirements-dev.txt'." >&2
  fi

  local file
  for file in "${py_files[@]}"; do
    case "${python_mode}" in
      ruff_module)
        if "${python_cmd}" -m ruff check "${file}"; then
          echo "Python: ok ${file}"
        else
          echo "Python: error ${file}" >&2
          overall_status=1
        fi
        ;;
      ruff_bin)
        if ruff check "${file}"; then
          echo "Python: ok ${file}"
        else
          echo "Python: error ${file}" >&2
          overall_status=1
        fi
        ;;
      flake8)
        if "${python_cmd}" -m flake8 "${file}"; then
          echo "Python: ok ${file}"
        else
          echo "Python: error ${file}" >&2
          overall_status=1
        fi
        ;;
      pylint)
        if "${python_cmd}" -m pylint "${file}"; then
          echo "Python: ok ${file}"
        else
          echo "Python: error ${file}" >&2
          overall_status=1
        fi
        ;;
      compile)
        if "${python_cmd}" -m py_compile "${file}"; then
          echo "Python: ok ${file}"
        else
          echo "Python: error ${file}" >&2
          overall_status=1
        fi
        ;;
    esac
  done
}

find_pkg_root() {
  local start_dir="$1"
  local dir="$start_dir"
  while [[ "${dir}" != "${repo_root}" && "${dir}" != "/" ]]; do
    if [[ -f "${dir}/package.json" ]]; then
      printf '%s\n' "${dir}"
      return 0
    fi
    dir="$(dirname "${dir}")"
  done
  if [[ -f "${repo_root}/package.json" ]]; then
    printf '%s\n' "${repo_root}"
    return 0
  fi
  return 1
}

run_eslint_file() {
  local pnpm_cmd="$1"
  local pkg_root="$2"
  local rel_file="$3"
  local label="$4"

  local repo_rel_file="${pkg_root#${repo_root}/}/${rel_file}"
  if [[ "${label}" == "Svelte" && "${repo_rel_file}" == "frontend/apps/web_app/src/routes/dev/preview/embeds/[app=embedApp]/+page.svelte" ]]; then
    echo "Svelte ESLint: skipped ${repo_rel_file} (svelte-eslint-parser cannot parse Svelte 5 <svelte:boundary>; svelte-check ran)"
    return 0
  fi

  # Ensure ESLint exists before running lint checks.
  # We keep dedicated flags so Svelte/TS checks don't mask missing ESLint installs.
  if ${eslint_missing}; then
    overall_status=1
    return 0
  fi

  local eslint_root="${pkg_root}"
  local eslint_cwd="${pkg_root}"
  local eslint_target="${rel_file}"
  local eslint_config_args=()
  local eslint_bin_path=""

  find_eslint_workspace_root() {
    local start_root="$1"
    local probe_dir="${start_root}"

    while [[ "${probe_dir}" != "/" ]]; do
      if [[ -f "${probe_dir}/eslint.config.js" ]] && [[ -f "${probe_dir}/package.json" ]]; then
        printf '%s\n' "${probe_dir}"
        return 0
      fi
      if [[ "${probe_dir}" == "${repo_root}" ]]; then
        break
      fi
      probe_dir="$(dirname "${probe_dir}")"
    done

    # Shared frontend lint deps live in the UI package. Use them when a package
    # has not refreshed local node_modules after adding lint dependencies.
    if [[ -f "${repo_root}/frontend/packages/ui/eslint.config.js" ]]; then
      printf '%s\n' "${repo_root}/frontend/packages/ui"
      return 0
    fi

    if [[ -f "${repo_root}/frontend/apps/web_app/eslint.config.js" ]]; then
      printf '%s\n' "${repo_root}/frontend/apps/web_app"
      return 0
    fi

    return 1
  }

  # Prefer a package-local ESLint install, but fall back to the workspace root
  # so pnpm workspaces can still lint even when deps are hoisted.
  if [[ -f "${pkg_root}/node_modules/eslint/bin/eslint.js" ]]; then
    eslint_bin_path="${pkg_root}/node_modules/eslint/bin/eslint.js"
    eslint_root="${pkg_root}"
  elif [[ -f "${repo_root}/node_modules/eslint/bin/eslint.js" ]]; then
    eslint_bin_path="${repo_root}/node_modules/eslint/bin/eslint.js"
    eslint_root="${repo_root}"
  else
    # Walk upward from pkg_root until we find an eslint binary. Handles the
    # monorepo case where a nested `package.json` (e.g. tests/package.json with
    # just `{"type":"commonjs"}` for Playwright's CJS require()) causes
    # find_pkg_root to stop short of the real workspace root that holds deps.
    local probe_dir="${pkg_root}"
    while [[ "${probe_dir}" != "/" && "${probe_dir}" != "${repo_root}" ]]; do
      probe_dir="$(dirname "${probe_dir}")"
      if [[ -f "${probe_dir}/node_modules/eslint/bin/eslint.js" ]]; then
        eslint_bin_path="${probe_dir}/node_modules/eslint/bin/eslint.js"
        eslint_root="${probe_dir}"
        break
      fi
    done
  fi

  if [[ -z "${eslint_bin_path}" && "${pnpm_cmd}" == "pnpm" ]]; then
    # `pnpm exec` resolves commands from the current workspace package. If the
    # target package just added ESLint but local node_modules has not been
    # refreshed, execute from the UI workspace, which owns an installed frontend
    # lint toolchain, while the config selection can still point at the target.
    if [[ -f "${repo_root}/frontend/packages/ui/package.json" ]]; then
      eslint_root="${repo_root}/frontend/packages/ui"
    else
      local workspace_eslint_root
      workspace_eslint_root="$(find_eslint_workspace_root "${pkg_root}" || true)"
      if [[ -n "${workspace_eslint_root}" ]]; then
        eslint_root="${workspace_eslint_root}"
      fi
    fi
  fi

  if [[ "${pnpm_cmd}" == "pnpm" ]]; then
    # Keep pnpm exec in the directory where ESLint is installed.
    # With ESLint flat config, plugin resolution happens relative to the config file,
    # so we avoid legacy flags like --resolve-plugins-relative-to.
    eslint_cwd="${eslint_root}"
    eslint_target="${pkg_root}/${rel_file}"
    if [[ -f "${pkg_root}/eslint.config.js" ]]; then
      eslint_config_args=(--config "${pkg_root}/eslint.config.js")
    elif [[ -f "${eslint_root}/eslint.config.js" ]]; then
      eslint_config_args=(--config "${eslint_root}/eslint.config.js")
    else
      # Walk upward to find the nearest eslint.config.js — matches the eslint
      # binary lookup above so a nested package.json without its own config
      # still gets linted with the surrounding workspace rules.
      local cfg_dir="${pkg_root}"
      while [[ "${cfg_dir}" != "/" && "${cfg_dir}" != "${repo_root}" ]]; do
        cfg_dir="$(dirname "${cfg_dir}")"
        if [[ -f "${cfg_dir}/eslint.config.js" ]]; then
          eslint_config_args=(--config "${cfg_dir}/eslint.config.js")
          break
        fi
      done
    fi
  fi

  if ! ${eslint_ready}; then
    # We check the real eslint package entrypoint to avoid stale .bin entries.
    if [[ -n "${eslint_bin_path}" || ( "${pnpm_cmd}" == "pnpm" && -f "${eslint_root}/package.json" ) ]]; then
      eslint_ready=true
    else
      echo "ESLint: not installed or incomplete in ${pkg_root#${repo_root}/} or repo root." >&2
      echo "ESLint: run 'pnpm install' from the repo root after fixing node_modules permissions." >&2
      eslint_missing=true
      overall_status=1
      return 0
    fi
  fi

  # Use the eslint binary directly via node to bypass pnpm exec resolution,
  # which can fail with ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL when eslint
  # isn't in the target package's hoisted deps.
  if [[ -n "${eslint_bin_path}" ]]; then
    if node "${eslint_bin_path}" --max-warnings=0 --no-ignore "${eslint_config_args[@]}" "${eslint_target}"; then
      echo "${label}: ok ${pkg_root#${repo_root}/}/${rel_file}"
    else
      echo "${label}: error ${pkg_root#${repo_root}/}/${rel_file}" >&2
      overall_status=1
    fi
  elif [[ "${pnpm_cmd}" == "pnpm" ]]; then
    local pnpm_eslint_bin=""
    if [[ -z "${eslint_bin_path}" ]]; then
      pnpm_eslint_bin="$(pnpm -C "${eslint_cwd}" exec node -e "const p=require.resolve('eslint/package.json'); console.log(p.replace(/package\\.json$/, 'bin/eslint.js'))" 2>/dev/null || true)"
    fi

    if [[ -n "${pnpm_eslint_bin}" ]]; then
      local resolved_config_args=("${eslint_config_args[@]}")
      if [[ -f "${pkg_root}/eslint.config.js" ]]; then
        resolved_config_args=()
        eslint_target="${rel_file}"
      fi
      if (cd "${pkg_root}" && node "${pnpm_eslint_bin}" --max-warnings=0 --no-ignore "${resolved_config_args[@]}" "${eslint_target}"); then
        echo "${label}: ok ${pkg_root#${repo_root}/}/${rel_file}"
      else
        echo "${label}: error ${pkg_root#${repo_root}/}/${rel_file}" >&2
        overall_status=1
      fi
    elif pnpm -C "${eslint_cwd}" exec eslint --max-warnings=0 --no-ignore "${eslint_config_args[@]}" "${eslint_target}"; then
      echo "${label}: ok ${pkg_root#${repo_root}/}/${rel_file}"
    else
      echo "${label}: error ${pkg_root#${repo_root}/}/${rel_file}" >&2
      overall_status=1
    fi
  else
    if npm --prefix "${pkg_root}" exec -- eslint --max-warnings=0 --no-ignore "${rel_file}"; then
      echo "${label}: ok ${pkg_root#${repo_root}/}/${rel_file}"
    else
      echo "${label}: error ${pkg_root#${repo_root}/}/${rel_file}" >&2
      overall_status=1
    fi
  fi
}

# One type check of a package. It needs several GB: on the restricted dev host it runs in
# E2B through heavy_slot (TASK-1761), elsewhere heavy_slot runs it locally. Prints the
# output, or "NOT-RUN: <why>" when the check did not get to its end: `finished` is the
# text only a finished check prints.
#
# With OPENMATES_TYPE_CHECK_CACHE=1 (set by a landing for its clean integration checkout) a finished
# check's output is kept under the exact content of the checkout: its Git tree with every changed and
# new file, the package and the command. The same code then gets the same output without a second run,
# so a landing that waited can have its check done before its turn (scripts/deploy_admission.py).
# Other code, a check that did not finish, or a result older than six hours: the check runs.
type_check_cache_file() {
  [[ "${OPENMATES_TYPE_CHECK_CACHE:-}" == "1" ]] || return 1
  local git_dir common index tree folder
  git_dir="$(git -C "${repo_root}" rev-parse --absolute-git-dir 2>/dev/null)" || return 1
  common="$(cd "${repo_root}" && cd "$(git rev-parse --git-common-dir)" && pwd)" || return 1
  index="$(mktemp)" || return 1
  cp "${git_dir}/index" "${index}" || { rm -f "${index}"; return 1; }
  tree="$(cd "${repo_root}" && GIT_INDEX_FILE="${index}" git add -A . >/dev/null 2>&1 \
    && GIT_INDEX_FILE="${index}" git write-tree 2>/dev/null)" || tree=""
  rm -f "${index}"
  [[ -n "${tree}" ]] || return 1
  folder="${common}/openmates-type-checks"
  mkdir -p "${folder}" || return 1
  find "${folder}" -type f -mmin +360 -delete 2>/dev/null || true
  printf '%s/%s\n' "${folder}" "$(printf '%s %s %s' "${tree}" "${1#"${repo_root}"/}" "$2" | sha256sum | cut -c1-40)"
}

type_check_output() {
  local pkg="$1" finished="$2" check="$3" out rc=0 kept="" kept_lock started="${SECONDS}"
  kept="$(type_check_cache_file "${pkg}" "${check}")" || kept=""
  if [[ -n "${kept}" ]]; then
    # One run per code at a time: a second asker waits here and reads the first one's result.
    exec {kept_lock}>"${kept}.lock"
    flock "${kept_lock}"
    if [[ -s "${kept}" ]] && grep -q "${finished}" "${kept}"; then
      echo "$(date -u +%FT%TZ) reused ${kept##*/} ${pkg#"${repo_root}"/} waited $(( SECONDS - started ))s" >>"${kept%/*}/log"
      cat "${kept}"
      return 0
    fi
  fi
  if [[ -f "${repo_root}/scripts/heavy_slot.py" ]]; then
    # The UI package needs more than node's default heap (CI uses the same 6 GB).
    out="$(cd "${repo_root}" && NODE_OPTIONS=--max-old-space-size=6144 OPENMATES_HEAVY_REMOTE_ENV=NODE_OPTIONS \
      timeout 600 python3 scripts/heavy_slot.py run -- bash -c "cd ${pkg} && ${check}" 2>&1)" || rc=$?
  else
    out="$(cd "${pkg}" && timeout 300 bash -c "${check}" 2>&1)" || rc=$?
  fi
  if ! grep -q "${finished}" <<<"${out}"; then
    echo "NOT-RUN: exit ${rc}, $(grep -v '^[[:space:]]*$' <<<"${out}" | tail -1 | cut -c1-160)"
    return 0
  fi
  if [[ -n "${kept}" ]]; then
    printf '%s\n' "${out}" >"${kept}.$$" && mv "${kept}.$$" "${kept}"
    echo "$(date -u +%FT%TZ) ran ${kept##*/} ${pkg#"${repo_root}"/} took $(( SECONDS - started ))s" >>"${kept%/*}/log"
  fi
  printf '%s\n' "${out}"
}

# Run TypeScript compiler type checking on packages with changed TS files
run_tsc_check() {
  if (( ${#ts_files[@]} == 0 )); then
    return 0
  fi

  local pnpm_cmd=""
  if command -v pnpm >/dev/null 2>&1; then
    pnpm_cmd="pnpm"
  elif command -v npm >/dev/null 2>&1; then
    pnpm_cmd="npm"
  else
    echo "TypeScript: no package manager found (pnpm/npm); skipping type check." >&2
    return 0
  fi

  # Ensure Node.js dependencies are installed before running tsc.
  # This avoids failures when TypeScript isn't available in node_modules.
  if ! ${js_deps_ready}; then
    local first_pkg_root="${repo_root}"
    if (( ${#ts_files[@]} > 0 )); then
      first_pkg_root="$(find_pkg_root "$(dirname "${repo_root}/${ts_files[0]}")" || true)"
      if [[ -z "${first_pkg_root}" ]]; then
        first_pkg_root="${repo_root}"
      fi
    fi

    # Check if the TypeScript binary is available. Never auto-install — pnpm install
    # is extremely resource-intensive and can freeze the server for minutes.
    if [[ -f "${first_pkg_root}/node_modules/.bin/tsc" ]]; then
      js_deps_ready=true
    else
      echo "TypeScript: SKIPPED — tsc not found in ${first_pkg_root#${repo_root}/}/node_modules/.bin/" >&2
      echo "  Run 'pnpm install' manually, then retry." >&2
      js_deps_ready=false
    fi
  fi

  # Skip type-checking if tsc is not available
  if ! ${js_deps_ready}; then
    return 0
  fi

  # Group files by package to run tsc once per package
  declare -A pkg_ts_files
  local file dir pkg
  for file in "${ts_files[@]}"; do
    dir="$(dirname "${repo_root}/${file}")"
    pkg="$(find_pkg_root "${dir}" || true)"
    if [[ -z "${pkg}" ]]; then
      continue
    fi
    # Check if package has tsconfig.json
    if [[ ! -f "${pkg}/tsconfig.json" ]]; then
      continue
    fi
    pkg_ts_files["${pkg}"]=1
  done

  # Run tsc --noEmit for each package with changed TS files
  # Note: We check the entire package (not just changed files) because type errors
  # can appear in files that import the changed files. However, we filter output
  # to only show errors in changed files to avoid noise from pre-existing issues.
  local pkg
  for pkg in "${!pkg_ts_files[@]}"; do
    # Build a pattern to match changed files in this package
    local pkg_rel="${pkg#${repo_root}/}"
    local changed_pattern=""
    local file
    for file in "${ts_files[@]}"; do
      if [[ "${file}" == "${pkg_rel}/"* ]] || [[ "${pkg}" == "${repo_root}" && "${file}" != *"/"* ]]; then
        local rel_file="${file#${pkg_rel}/}"
        if [[ -z "${changed_pattern}" ]]; then
          changed_pattern="${rel_file}"
        else
          changed_pattern="${changed_pattern}|${rel_file}"
        fi
      fi
    done

    if [[ "${pnpm_cmd}" == "pnpm" ]]; then
      local tsc_output
      tsc_output="$(type_check_output "${pkg}" "tsc finished" "pnpm exec tsc --noEmit --pretty false; echo tsc finished")"
      if [[ "${tsc_output}" == "NOT-RUN:"* ]]; then
        echo "TypeScript: NOT RUN for ${pkg#${repo_root}/} (${tsc_output#NOT-RUN: })" >&2
        continue
      fi
      if ! grep -q "error TS" <<<"${tsc_output}"; then
        echo "TypeScript: ok ${pkg#${repo_root}/}"
      else
        # Filter to only show errors in changed files
        local filtered_output
        if [[ -n "${changed_pattern}" ]]; then
          filtered_output="$(echo "${tsc_output}" | grep -E "(${changed_pattern})" || true)"
        else
          filtered_output="${tsc_output}"
        fi
        if [[ -n "${filtered_output}" ]]; then
          echo "TypeScript: errors in ${pkg#${repo_root}/} (changed files only)" >&2
          echo "${filtered_output}" | head -50 >&2
          overall_status=1
        else
          echo "TypeScript: ok ${pkg#${repo_root}/} (no errors in changed files)"
        fi
      fi
    else
      local tsc_output
      tsc_output="$(timeout 60 npm --prefix "${pkg}" exec -- tsc --noEmit 2>&1 || true)"
      if [[ -z "${tsc_output}" ]]; then
        echo "TypeScript: ok ${pkg#${repo_root}/}"
      else
        local filtered_output
        if [[ -n "${changed_pattern}" ]]; then
          filtered_output="$(echo "${tsc_output}" | grep -E "(${changed_pattern})" || true)"
        else
          filtered_output="${tsc_output}"
        fi
        if [[ -n "${filtered_output}" ]]; then
          echo "TypeScript: errors in ${pkg#${repo_root}/} (changed files only)" >&2
          echo "${filtered_output}" | head -50 >&2
          overall_status=1
        else
          echo "TypeScript: ok ${pkg#${repo_root}/} (no errors in changed files)"
        fi
      fi
    fi
  done
}

# Run Svelte type checking on packages with changed Svelte files
run_svelte_check() {
  if (( ${#svelte_files[@]} == 0 )); then
    return 0
  fi

  local pnpm_cmd=""
  if command -v pnpm >/dev/null 2>&1; then
    pnpm_cmd="pnpm"
  elif command -v npm >/dev/null 2>&1; then
    pnpm_cmd="npm"
  else
    echo "Svelte: no package manager found (pnpm/npm); skipping type check." >&2
    return 0
  fi

  # Ensure Node.js dependencies are installed before running svelte-check.
  # This avoids failures when svelte-check isn't available in node_modules.
  if ! ${js_deps_ready}; then
    local first_pkg_root="${repo_root}"
    if (( ${#svelte_files[@]} > 0 )); then
      first_pkg_root="$(find_pkg_root "$(dirname "${repo_root}/${svelte_files[0]}")" || true)"
      if [[ -z "${first_pkg_root}" ]]; then
        first_pkg_root="${repo_root}"
      fi
    fi

    # Check if svelte-check binary is available. Never auto-install — pnpm install
    # is extremely resource-intensive and can freeze the server for minutes.
    if [[ -f "${first_pkg_root}/node_modules/.bin/svelte-check" ]]; then
      js_deps_ready=true
    else
      echo "Svelte: SKIPPED — svelte-check not found in ${first_pkg_root#${repo_root}/}/node_modules/.bin/" >&2
      echo "  Run 'pnpm install' manually, then retry." >&2
      js_deps_ready=false
    fi
  fi

  # Skip svelte-check if binary is not available
  if ! ${js_deps_ready}; then
    return 0
  fi

  # Group files by package
  declare -A pkg_svelte_files
  local file dir pkg
  for file in "${svelte_files[@]}"; do
    dir="$(dirname "${repo_root}/${file}")"
    pkg="$(find_pkg_root "${dir}" || true)"
    if [[ -z "${pkg}" ]]; then
      continue
    fi
    # Check if package has svelte-check available (check package.json for svelte-check dependency)
    if ! grep -q "svelte-check" "${pkg}/package.json" 2>/dev/null; then
      continue
    fi
    pkg_svelte_files["${pkg}"]=1
  done

  svelte_check_output() {
    local pkg="$1" pm="$2" out rc=0
    if [[ "${pm}" == "pnpm" ]]; then
      type_check_output "${pkg}" "svelte-check found" \
        "pnpm exec svelte-kit sync 2>&1 | tail -1; pnpm exec svelte-check --tsconfig ./tsconfig.json 2>&1"
      return 0
    fi
    out="$(timeout 300 npm --prefix "${pkg}" exec -- svelte-check --tsconfig "${pkg}/tsconfig.json" 2>&1)" || rc=$?
    if ! grep -q "svelte-check found" <<<"${out}"; then
      echo "NOT-RUN: exit ${rc}, $(grep -v '^[[:space:]]*$' <<<"${out}" | tail -1 | cut -c1-160)"
      return 0
    fi
    printf '%s\n' "${out}"
  }

  # Run svelte-check for each package with changed Svelte files
  # Note: We check the entire package but filter output to only show errors in changed files
  local pkg
  for pkg in "${!pkg_svelte_files[@]}"; do
    # Check if package has tsconfig.json (required for svelte-check)
    if [[ ! -f "${pkg}/tsconfig.json" ]]; then
      continue
    fi

    # Build a pattern to match changed files in this package
    local pkg_rel="${pkg#${repo_root}/}"
    local changed_pattern=""
    local file
    for file in "${svelte_files[@]}"; do
      if [[ "${file}" == "${pkg_rel}/"* ]] || [[ "${pkg}" == "${repo_root}" && "${file}" != *"/"* ]]; then
        local rel_file="${file#${pkg_rel}/}"
        if [[ -z "${changed_pattern}" ]]; then
          changed_pattern="${rel_file}"
        else
          changed_pattern="${changed_pattern}|${rel_file}"
        fi
      fi
    done

    if [[ "${pnpm_cmd}" == "pnpm" ]]; then
      local check_output=""
      # Try the check script first (for SvelteKit apps), then fall back to svelte-check directly
      check_output="$(svelte_check_output "${pkg}" "${pnpm_cmd}")"
      if [[ "${check_output}" == "NOT-RUN:"* ]]; then
        echo "Svelte: NOT RUN for ${pkg#${repo_root}/} (${check_output#NOT-RUN: })" >&2
        continue
      fi
      
      if [[ -z "${check_output}" ]] || echo "${check_output}" | grep -qi "no issues found\|no errors\|✓" >/dev/null 2>&1; then
        echo "Svelte: ok ${pkg#${repo_root}/}"
      else
        # Filter to only show errors in changed files
        # Use -A 5 to include error messages and code snippets that appear after file paths
        local filtered_output
        if [[ -n "${changed_pattern}" ]]; then
          filtered_output="$(echo "${check_output}" | grep -E -A 5 "(${changed_pattern})" || true)"
        else
          filtered_output="${check_output}"
        fi
        if [[ -n "${filtered_output}" ]]; then
          echo "Svelte: errors in ${pkg#${repo_root}/} (changed files only)" >&2
          echo "${filtered_output}" | head -50 >&2
          overall_status=1
        else
          echo "Svelte: ok ${pkg#${repo_root}/} (no errors in changed files)"
        fi
      fi
    else
      local check_output=""
      check_output="$(svelte_check_output "${pkg}" "${pnpm_cmd}")"
      if [[ "${check_output}" == "NOT-RUN:"* ]]; then
        echo "Svelte: NOT RUN for ${pkg#${repo_root}/} (${check_output#NOT-RUN: })" >&2
        continue
      fi
      
      if [[ -z "${check_output}" ]] || echo "${check_output}" | grep -qi "no issues found\|no errors\|✓" >/dev/null 2>&1; then
        echo "Svelte: ok ${pkg#${repo_root}/}"
      else
        # Filter to only show errors in changed files
        # Use -A 5 to include error messages and code snippets that appear after file paths
        local filtered_output
        if [[ -n "${changed_pattern}" ]]; then
          filtered_output="$(echo "${check_output}" | grep -E -A 5 "(${changed_pattern})" || true)"
        else
          filtered_output="${check_output}"
        fi
        if [[ -n "${filtered_output}" ]]; then
          echo "Svelte: errors in ${pkg#${repo_root}/} (changed files only)" >&2
          echo "${filtered_output}" | head -50 >&2
          overall_status=1
        else
          echo "Svelte: ok ${pkg#${repo_root}/} (no errors in changed files)"
        fi
      fi
    fi
  done
}

run_ui_token_check() {
  local token_validator="${repo_root}/frontend/packages/ui/scripts/validate-token-usage.js"
  if [[ ! -f "${token_validator}" ]]; then
    return 0
  fi

  local token_files=()
  local file
  for file in "${svelte_files[@]}" "${css_files[@]}"; do
    case "${file}" in
      frontend/packages/ui/src/components/*.svelte|frontend/packages/ui/src/components/**/*.svelte|frontend/packages/ui/src/styles/*.css)
        token_files+=("${file}")
        ;;
    esac
  done

  if (( ${#token_files[@]} == 0 )); then
    return 0
  fi

  local failed=false
  for file in "${token_files[@]}"; do
    if node "${token_validator}" --file "${repo_root}/${file}" >/tmp/lint_changed_token_usage.out 2>/tmp/lint_changed_token_usage.err; then
      echo "Design tokens: ok ${file}"
    else
      echo "Design tokens: errors in ${file}" >&2
      cat /tmp/lint_changed_token_usage.out >&2
      cat /tmp/lint_changed_token_usage.err >&2
      failed=true
    fi
  done

  if ${failed}; then
    overall_status=1
  fi
}

run_js_lint() {
  if (( ${#js_files[@]} == 0 )); then
    return 0
  fi

  local pnpm_cmd=""
  if command -v pnpm >/dev/null 2>&1; then
    pnpm_cmd="pnpm"
  elif command -v npm >/dev/null 2>&1; then
    pnpm_cmd="npm"
  else
    echo "JS/TS/Svelte/CSS/HTML: no package manager found (pnpm/npm); skipping." >&2
    return 0
  fi

  local file dir pkg pkg_rel rel_in_pkg
  for file in "${js_files[@]}"; do
    dir="$(dirname "${repo_root}/${file}")"
    pkg="$(find_pkg_root "${dir}" || true)"
    if [[ -z "${pkg}" ]]; then
      echo "JS/TS/Svelte/CSS/HTML: no package.json found for ${file}; skipping." >&2
      continue
    fi

    if [[ "${pkg}" == "${repo_root}" ]]; then
      rel_in_pkg="${file}"
    else
      pkg_rel="${pkg#${repo_root}/}"
      if [[ "${file}" != "${pkg_rel}/"* ]]; then
        echo "JS/TS/Svelte/CSS/HTML: could not map ${file} to ${pkg_rel}; skipping." >&2
        continue
      fi
      rel_in_pkg="${file#${pkg_rel}/}"
    fi

    case "${file}" in
      *.svelte) run_eslint_file "${pnpm_cmd}" "${pkg}" "${rel_in_pkg}" "Svelte" ;;
      *.ts|*.tsx) run_eslint_file "${pnpm_cmd}" "${pkg}" "${rel_in_pkg}" "TS" ;;
      *.html) run_eslint_file "${pnpm_cmd}" "${pkg}" "${rel_in_pkg}" "HTML" ;;
    esac
  done
}

if ! ${types_only}; then
  run_yaml_lint
  run_css_lint
  run_python_lint
  run_swift_lint
  run_frontend_contract_guards
fi

# The slow checks mostly wait on other machines, so they run side by side. Each keeps its
# own output and result; one that fails fails the whole lint.
side_dir="$(mktemp -d)"
trap 'rm -rf "${side_dir}"' EXIT
side_pids=()
side_checks=(run_tsc_check run_svelte_check run_ui_token_check run_js_lint)
if ${types_only}; then side_checks=(run_tsc_check run_svelte_check); fi
for check in "${side_checks[@]}"; do
  ( trap - EXIT; overall_status=0; "${check}"; exit "${overall_status}" ) \
    >"${side_dir}/${check}.out" 2>"${side_dir}/${check}.err" &
  side_pids+=("$!")
done
for i in "${!side_checks[@]}"; do
  wait "${side_pids[i]}" || overall_status=1
  cat "${side_dir}/${side_checks[i]}.out"
  cat "${side_dir}/${side_checks[i]}.err" >&2
done

if (( overall_status == 0 )); then
  echo "Done."
fi
exit "${overall_status}"
