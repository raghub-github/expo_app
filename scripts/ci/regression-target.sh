#!/usr/bin/env bash
# One regression-matrix target: typecheck, lint (where a lint script exists),
# unit tests and a production-compatible build, each recorded as its own row.
# A failing step does not stop the later ones, so one job reports everything;
# the job fails if any step failed.
#
#   bash scripts/ci/regression-target.sh <target>
#
# Targets: backend packages workers customer-app rider-app merchant-app dashboard
#          partnersite cxsite rider-web coredash
#
# Logs go to test-results/regression/<target>/<n>-<step>.log; the table goes to
# $GITHUB_STEP_SUMMARY and test-results/regression/<target>/summary.md.
# Never prints environment variables; every external value used by a build is a
# placeholder (no secrets exist in this workflow).
set -uo pipefail

target="$1"
root="$(pwd)"
out="$root/test-results/regression/$target"
mkdir -p "$out"
n=0
failed=0
rows=()

step() { # step <label> <dir> <command...>
  local label="$1" dir="$2"; shift 2
  n=$((n + 1))
  local slug; slug="$(printf '%02d-%s' "$n" "$label" | tr -c 'A-Za-z0-9_.-' '-')"
  local log="$out/$slug.log"
  echo "::group::[$target] $label"
  local start; start=$(date +%s)
  ( cd "$root/$dir" && "$@" ) > "$log" 2>&1
  local code=$?
  local secs=$(( $(date +%s) - start ))
  tail -n 80 "$log"
  echo "::endgroup::"
  local result="pass"
  if [ "$code" -ne 0 ]; then result="FAIL (exit $code)"; failed=1; fi
  local detail=""
  if [ "$code" -ne 0 ]; then
    detail="$(grep -m3 -E 'error TS[0-9]+|Error:|ERR!|✖|failed|Failed to compile|Type error' "$log" \
      | sed -E 's/\x1b\[[0-9;]*m//g' | cut -c1-220 | paste -sd ' ' - | sed 's/|/\\|/g')"
  fi
  rows+=("| $label | $result | $secs | ${detail} |")
  echo "[$target] $label -> $result (${secs}s)"
}

note() { rows+=("| $1 | n/a | 0 | $2 |"); }

build_backend_packages() {
  npm run build \
    --workspace=@gatimitra/contracts --workspace=@gatimitra/merchant-payout \
    --workspace=@gatimitra/redis --workspace=@gatimitra/rider-availability \
    --workspace=@gatimitra/event-contracts --workspace=@gatimitra/financial-rules \
    --workspace=@gatimitra/slab-pricing --workspace=@gatimitra/store-status \
    --workspace=@gatimitra/bill-print --workspace=@gatimitra/logger --workspace=@gatimitra/queue &&
  node_modules/.bin/esbuild packages/bill-print/src/index.ts --bundle --format=esm --platform=node \
    --outfile=packages/bill-print/dist/index.js --log-level=warning
}

# Lint as a ratchet: run the site's own lint script with ESLint's JSON formatter,
# then fail only if a rule's error count rose above scripts/ci/lint-baseline/<target>.json.
# ESLint (and next lint) exit 1 when they report errors, which is the existing debt
# the ratchet compares; exit 2 or more is a crash and fails the step.
lint_ratchet() { # lint_ratchet <site dir>
  local dir="$1" report="$out/eslint.json" code=0
  rm -f "$report"
  ( cd "$root/$dir" && npm run lint -- --format json --output-file "$report" ) || code=$?
  if [ "$code" -gt 1 ]; then echo "lint crashed (exit $code)"; return "$code"; fi
  node "$root/scripts/ci/lint-ratchet.mjs" --target "$target" --report "$report" \
    --baseline "$root/scripts/ci/lint-baseline/$target.json" --out "$out"
}

has_script() { node -e "const s=require('./$1/package.json').scripts||{};process.exit(s['$2']&&!/^(echo|node -e)/.test(s['$2'])?0:1)"; }

expo_export() { # expo_export <app dir>
  rm -rf "/tmp/expo-export-$target"
  CI=1 EXPO_NO_TELEMETRY=1 NODE_OPTIONS=--max-old-space-size=6144 \
    npx expo export --platform android --output-dir "/tmp/expo-export-$target" &&
  { du -sh "/tmp/expo-export-$target" | sed 's/^/bundle size: /'; find "/tmp/expo-export-$target" -name '*.hbc' -o -name '*.js' | head -5; }
}

# Public, non-secret placeholders for NEXT_PUBLIC_* values the Next apps bake in.
export NEXT_TELEMETRY_DISABLED=1
export NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:54321"
export NEXT_PUBLIC_SUPABASE_ANON_KEY="ci-placeholder-anon-key"
export NEXT_PUBLIC_APP_URL="http://127.0.0.1:3000"
export NEXT_PUBLIC_API_URL="http://127.0.0.1:3000"
export NEXT_PUBLIC_MAPBOX_TOKEN="pk.ci-placeholder"
export NEXT_PUBLIC_MERCHANT_ATTACHMENT_PROXY="http://127.0.0.1:3000"
export NEXT_PUBLIC_MERCHANT_R2_BASE_URL="http://127.0.0.1:9000"
export NEXT_PUBLIC_R2_PUBLIC_BASE_URL="http://127.0.0.1:9000"
export NEXT_PUBLIC_DISABLE_CURRENT_LOCATION="false"
export NEXT_PUBLIC_ENABLE_PHONE_OTP_LOGIN="false"
export NEXT_PUBLIC_ENABLE_PHONE_OTP_REGISTER="false"
export NEXT_PUBLIC_APP_DOWNLOAD_URL="http://127.0.0.1/app"
export NEXT_PUBLIC_IOS_APP_DOWNLOAD_URL="http://127.0.0.1/app"

case "$target" in
  backend)
    step "build shared packages" . build_backend_packages
    step "typecheck" backend npx tsc -p tsconfig.json --noEmit
    step "build (tsc -p tsconfig.build.json)" backend npm run build
    note "unit + PostgreSQL tests" "run in backend-full-suite.yml"
    ;;
  packages)
    step "build shared packages" . build_backend_packages
    for p in packages/*/; do
      p="${p%/}"
      if has_script "$p" typecheck; then step "typecheck $(basename "$p")" "$p" npm run typecheck; fi
      if has_script "$p" lint; then step "lint $(basename "$p")" "$p" npm run lint; fi
      if has_script "$p" test; then step "test $(basename "$p")" "$p" npm test; fi
    done
    note "lint (all packages)" "no package has a real lint script (all are echo placeholders)"
    note "redis/queue integration (*.itest.ts)" "run in integration.yml"
    ;;
  workers)
    step "build shared packages" . build_backend_packages
    for s in services/*/; do
      s="${s%/}"
      step "typecheck $(basename "$s")" "$s" npm run typecheck
    done
    note "tests" "financial-rule-worker src/outbox.pg.test.ts (real PostgreSQL): backend-full-suite.yml; ws-gateway src/app.test.ts (real Redis): integration.yml"
    note "build (all workers)" "build scripts are 'consumed as TS source' echoes; typecheck is the gate"
    note "lint (all workers)" "lint scripts are TODO echoes"
    ;;
  customer-app)
    step "typecheck" apps/customer_app npx tsc -p tsconfig.json --noEmit
    step "unit tests" apps/customer_app npm test
    step "expo export --platform android" apps/customer_app expo_export
    note "lint" "no lint script"
    ;;
  rider-app)
    step "typecheck" apps/gatimitra-riderApp npx tsc -p tsconfig.json --noEmit
    step "unit tests" apps/gatimitra-riderApp npm test
    step "expo export --platform android" apps/gatimitra-riderApp expo_export
    note "lint" "no lint script"
    ;;
  merchant-app)
    step "typecheck" apps/merchant_app npx tsc -p tsconfig.json --noEmit
    step "expo export --platform android" apps/merchant_app expo_export
    note "unit tests" "no test script"
    note "lint" "no lint script"
    ;;
  dashboard)
    step "build print packages (Dockerfile order)" . bash -c '
      node_modules/.bin/esbuild packages/bill-print/src/index.ts --bundle --format=esm --platform=node \
        --outfile=packages/bill-print/dist/index.js --log-level=warning &&
      npm run build --workspace=@gatimitra/contracts --workspace=@gatimitra/financial-rules \
        --workspace=@gatimitra/rider-availability --workspace=@gatimitra/slab-pricing \
        --workspace=@gatimitra/bill-print --workspace=@gatimitra/print-utils --workspace=@gatimitra/kot-print'
    step "lint (ratchet: errors per rule may not rise)" . lint_ratchet dashboard
    step "unit tests" dashboard npm test
    step "next build (includes typecheck)" dashboard env NODE_OPTIONS=--max-old-space-size=8192 npm run build
    ;;
  partnersite)
    step "build print packages (Dockerfile order)" . bash -c '
      node_modules/.bin/esbuild packages/bill-print/src/index.ts --bundle --format=esm --platform=node \
        --outfile=packages/bill-print/dist/index.js --log-level=warning &&
      npm run build --workspace=@gatimitra/contracts --workspace=@gatimitra/merchant-payout \
        --workspace=@gatimitra/financial-rules --workspace=@gatimitra/store-status \
        --workspace=@gatimitra/print-utils --workspace=@gatimitra/bill-print --workspace=@gatimitra/kot-print'
    step "lint (ratchet: errors per rule may not rise)" . lint_ratchet partnersite
    step "next build --webpack (includes typecheck)" partnersite env NODE_OPTIONS=--max-old-space-size=6144 npm run build
    note "unit tests" "no test script"
    ;;
  cxsite)
    # cxsite/lib/supabase.ts swaps in a mock client unless the URL is https and has no
    # "placeholder"; the mock cannot chain .select().eq(), so prerendering crashes without
    # a real-looking URL. A reserved .invalid host never resolves: build-time reads fail
    # as network errors, the way an unreachable Supabase would.
    export NEXT_PUBLIC_SUPABASE_URL="https://ci-build.invalid"
    step "install (own lockfile)" cxsite npm ci --no-audit --no-fund --ignore-scripts
    step "next build (prebuild generates lib/legal/bundle.generated.ts)" cxsite npm run build
    step "typecheck (next build skips type errors here: ignoreBuildErrors)" cxsite npx tsc -p tsconfig.json --noEmit
    step "lint (next lint; ratchet: errors per rule may not rise)" . lint_ratchet cxsite
    note "unit tests" "no test script"
    ;;
  rider-web)
    step "install (own lockfile)" rider-web npm ci --no-audit --no-fund --ignore-scripts
    step "next build" rider-web npm run build
    note "typecheck" "JavaScript project (jsconfig.json)"
    note "lint" "no ESLint config or dependency; next lint would prompt"
    note "unit tests" "no test script"
    ;;
  coredash)
    step "install (own lockfile)" Coredash npm ci --no-audit --no-fund --ignore-scripts
    step "lint (ratchet: errors per rule may not rise)" . lint_ratchet Coredash
    # The test script runs `node --import tsx`, but tsx is not in Coredash/package.json:
    # on developer machines and in deploys it resolves from the monorepo root's
    # node_modules. The run with the root install is the gate; the gap is a note.
    note "unit tests (Coredash install only)" "not run: tsx is not a Coredash devDependency (resolves from the root install); gap reported"
    step "root install (provides tsx, as on developer machines)" . npm ci --no-audit --no-fund --ignore-scripts
    step "patch postgres.js (U-31/U-33, after every root install)" . node scripts/patches/apply-postgres-js-patch.mjs
    step "unit tests (with the root install)" Coredash npm test
    step "next build (its only typecheck gate)" Coredash npm run build
    ;;
  *) echo "unknown target $target"; exit 2 ;;
esac

{
  echo "### regression: $target"
  echo
  echo "| step | result | seconds | first error lines (failures only) |"
  echo "|---|---|---:|---|"
  printf '%s\n' "${rows[@]}"
  echo
  if [ -f "$out/lint-ratchet.md" ]; then cat "$out/lint-ratchet.md"; echo; fi
} | tee "$out/summary.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
cat "$out/summary.md"
exit "$failed"
