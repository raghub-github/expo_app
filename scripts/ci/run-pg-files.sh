#!/usr/bin/env bash
# Run each real-PostgreSQL test file on its own and record the outcome.
#
#   bash scripts/ci/run-pg-files.sh <phase> <list-file>
#
# <list-file> holds repo-relative paths (backend/src/... or services/<svc>/src/...).
# Writes test-results/pg-<phase>/<name>.{xml,ndjson,log}, files.md (one row per file:
# result, duration, and for a failure the missing schema objects the log names)
# and status.tsv. Exit code 1 if any file failed or timed out. Each file gets
# PG_FILE_TIMEOUT_S seconds (default 900) and is killed, and recorded as failed,
# past that. Never prints environment variables.
set -uo pipefail

phase="$1"
list="$2"
out="test-results/pg-${phase}"
mkdir -p "$out"
root="$(pwd)"
timeout_s="${PG_FILE_TIMEOUT_S:-900}"

printf '| file | result | seconds | missing schema named in the log (first 3) |\n|---|---|---:|---|\n' > "$out/files.md"
: > "$out/status.tsv"
failed=0

while read -r path; do
  [ -z "$path" ] && continue
  name="$(echo "$path" | sed 's#[/.]#_#g')"
  case "$path" in
    backend/*)
      dir="backend"; rel="${path#backend/}"
      loader=(--import tsx/esm --experimental-test-module-mocks) ;;
    services/*)
      svc="$(echo "$path" | cut -d/ -f2)"; dir="services/$svc"; rel="${path#services/$svc/}"
      loader=(--import tsx) ;;
    *) echo "unknown path $path"; continue ;;
  esac
  echo "::group::[$phase] $path"
  start=$(date +%s)
  (
    cd "$root/$dir" && timeout --signal=TERM --kill-after=30 "$timeout_s" \
      node "${loader[@]}" --test --test-concurrency=1 \
        --test-reporter=spec --test-reporter-destination=stdout \
        --test-reporter=junit --test-reporter-destination="$root/$out/$name.xml" \
        --test-reporter="$root/scripts/ci/node-test-ndjson-reporter.mjs" --test-reporter-destination="$root/$out/$name.ndjson" \
        "$rel"
  ) > "$out/$name.log" 2>&1
  code=$?
  secs=$(( $(date +%s) - start ))
  tail -n 60 "$out/$name.log"
  echo "::endgroup::"
  if [ "$code" -eq 0 ]; then
    result="pass"
  elif [ "$code" -eq 124 ] || [ "$code" -eq 137 ]; then
    result="TIMEOUT (${timeout_s}s)"; failed=1
  else
    result="FAIL (exit $code)"; failed=1
  fi
  missing=""
  if [ "$code" -ne 0 ]; then
    missing="$(grep -oE '(relation|function|column|type|table) "?[A-Za-z0-9_.()", ]+"? does not exist' "$out/$name.log" \
      | sort | uniq -c | sort -rn | head -3 | sed -E 's/^ *[0-9]+ //' | paste -sd ';' - | sed 's/|/\\|/g')"
  fi
  printf '| `%s` | %s | %s | %s |\n' "$path" "$result" "$secs" "${missing:-}" >> "$out/files.md"
  printf '%s\t%s\t%s\t%s\n' "$path" "$code" "$secs" "${missing:-}" >> "$out/status.tsv"
  echo "[$phase] $path -> $result in ${secs}s ${missing:+(missing: $missing)}"
done < <(tr -d '\r' < "$list")

cat "$out/files.md"
exit "$failed"
