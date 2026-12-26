#!/usr/bin/env bash
# Run each real-PostgreSQL test file on its own and record the outcome.
#
#   bash scripts/ci/run-pg-files.sh <phase> <list-file>
#
# <list-file> holds repo-relative paths (backend/src/... or services/<svc>/src/...).
# Writes test-results/pg-<phase>/<name>.{xml,ndjson,log}, files.md (one row per file:
# result, duration, results reported, the first failure, and the missing schema
# objects the log names) and status.tsv. Exit code 1 if any file failed or timed
# out. Each file gets PG_FILE_TIMEOUT_S seconds (default 90; the slowest file
# takes about 17 s on a runner) and is killed, and recorded as failed, past that.
# A file with a test that never finishes, or whose tests have all reported but
# whose process stays alive (an open pool or socket left by a failed before/after
# hook), is therefore recorded within the timeout as TIMEOUT with the tests that
# did report and the first failure, not as a silent hang.
# Never prints environment variables.
set -uo pipefail

phase="$1"
list="$2"
out="test-results/pg-${phase}"
mkdir -p "$out"
root="$(pwd)"
timeout_s="${PG_FILE_TIMEOUT_S:-90}"

printf '| file | result | seconds | results (pass/fail/skip) | first failure | missing schema named in the log (first 3) |\n|---|---|---:|---|---|---|\n' > "$out/files.md"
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
  counts="$(node -e '
    const fs = require("fs"); let p = 0, f = 0, s = 0, first = "";
    try {
      for (const l of fs.readFileSync(process.argv[1], "utf8").split("\n")) {
        if (!l.trim()) continue; const r = JSON.parse(l);
        if (r.r === "hook") { if (!first || /cancelled/.test(first)) first = `${r.name} (${r.kind}): ${r.error || ""}`; continue; }
        if (r.r === "pass") p++; else if (r.r === "fail") { f++; if (!first || (/cancelled/.test(first) && r.kind !== "cancelledByParent")) first = `${r.name}: ${r.error || ""}`; } else s++;
      }
    } catch {}
    process.stdout.write(`${p}/${f}/${s}\t${first.replace(/[|\r\n]+/g, " ").slice(0, 200)}`);
  ' "$out/$name.ndjson")"
  rcounts="${counts%%$'\t'*}"; firstfail="${counts#*$'\t'}"
  if [ "$code" -eq 124 ] || [ "$code" -eq 137 ]; then
    # The reporter only sees finished tests: either a test was still running when the
    # file was killed (a hang) or every test finished and an open handle kept it alive.
    [ "$rcounts" != "0/0/0" ] && firstfail="killed at ${timeout_s}s with ${rcounts} (pass/fail/skip) reported: a test still running, or an open handle after the last one; ${firstfail}"
  fi
  printf '| `%s` | %s | %s | %s | %s | %s |\n' "$path" "$result" "$secs" "$rcounts" "${firstfail:-}" "${missing:-}" >> "$out/files.md"
  printf '%s\t%s\t%s\t%s\n' "$path" "$code" "$secs" "${missing:-}" >> "$out/status.tsv"
  echo "[$phase] $path -> $result in ${secs}s, results $rcounts ${firstfail:+(first failure: $firstfail)} ${missing:+(missing: $missing)}"
done < <(tr -d '\r' < "$list")

cat "$out/files.md"
exit "$failed"
