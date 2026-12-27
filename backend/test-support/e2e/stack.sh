#!/usr/bin/env bash
# Isolated stack for the MOCK-BASED end-to-end and load tests (GitHub Actions
# Linux runners only: it edits /etc/hosts and uses sudo). Reused by
# .github/workflows/e2e-isolated.yml and load-test.yml.
#
#   bash backend/test-support/e2e/stack.sh <command> [args]
#
#   schema               load bootstrap + frozen baseline + local marker + baseline
#                        migrations + pending migrations + e2e fixture schema and
#                        migrations + schema.ts gap fill (schema-ts-gap-fill.mjs) +
#                        fixture-migrations-after-gap-fill.txt
#   seed                 load the synthetic dataset (seed.sql)
#   mocks                CA + certificate, /etc/hosts entries, start the mock server
#   secrets              generate the test-only secrets for this job (never printed)
#   rest                 grants + PostgREST (Supabase REST) on 127.0.0.1:E2E_REST_PORT (3001)
#   start <backend-dir> <port> <log>   start a backend build (node dist/index.js)
#                        with the mock-based env; waits for /v1/health
#   stop <port>          stop the backend listening on <port>
#
# Env: E2E_DIR (work dir, default $RUNNER_TEMP/e2e), E2E_DB_URL, PG_CONTAINER,
#      E2E_PG_DB (database name for schema/seed, default gatimitra),
#      E2E_REDIS_URL (empty = no REDIS_URL), extra backend env via E2E_TEST_ENV
#      and E2E_EXTRA_ENV ("K=V K=V", applied in that order). Safety: synthetic data, local service containers, mock
#      providers; the secrets are random per job and exist only on the runner.
set -euo pipefail

E2E_DIR="${E2E_DIR:-${RUNNER_TEMP:-/tmp}/e2e}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
mkdir -p "$E2E_DIR"
MOCK_HOSTS="control.msg91.com api.msg91.com api.razorpay.com api.mapbox.com events.mapbox.com exp.host fcm.googleapis.com oauth2.googleapis.com supabase.e2e.test api.open-meteo.com geocoding-api.open-meteo.com"

PG_DB="${E2E_PG_DB:-gatimitra}"
psql_run() { docker exec -i "$PG_CONTAINER" psql -U gatimitra -d "$PG_DB" -v ON_ERROR_STOP=1 -q -o /dev/null "$@"; }

cmd="${1:-}"; shift || true
case "$cmd" in
  schema)
    cat "$REPO/scripts/dev-db/bootstrap.sql" "$REPO/backend/test-support/pg-ci/schema.sql" "$REPO/scripts/dev-db/post-load.sql" | psql_run
    # Supabase resolves unqualified extension functions through the `extensions`
    # schema on the search path (bootstrap.sql installs pgcrypto there). Without it
    # gm_generate_pickup_token() -> gen_random_bytes() fails and no order can be
    # finalised (42883). New sessions (the backend, PostgREST) pick this up.
    psql_run -c "ALTER DATABASE \"$PG_DB\" SET search_path TO \"\$user\", public, extensions"
    # The pg-ci baseline list (bare names and dashboard/drizzle/... entries, and the
    # tables it leaves out on purpose), then the pending migrations.
    PG_DB="$PG_DB" bash "$REPO/backend/test-support/pg-ci/apply-baseline.sh"
    { grep -vE '^\s*(#|$)' "$REPO/backend/test-support/pg-ci/pending-migrations.txt" || true; } | tr -d '\r' | while read -r m; do
      echo "migration $m"; psql_run < "$REPO/backend/drizzle/$m"
    done
    # Tables the frozen baseline lacks but the journeys read: verbatim CREATE
    # TABLE blocks (fixture-schema.sql) plus the real migrations since
    # (fixture-migrations.txt). See the headers of both files.
    echo "e2e fixture schema"; psql_run < "$HERE/fixture-schema.sql"
    { grep -vE '^\s*(#|$)' "$HERE/fixture-migrations.txt" || true; } | tr -d '\r' | while read -r m; do
      echo "fixture migration $m"; psql_run < "$REPO/backend/drizzle/$m"
    done
    # Tables backend/src/db/schema.ts declares that are still missing: created
    # from the backend's own Drizzle model (drizzle-kit export), never edited by
    # hand. Existing tables and enums are left as they are (schema-ts-gap-fill.mjs).
    pgq() { docker exec "$PG_CONTAINER" psql -U gatimitra -d "$PG_DB" -v ON_ERROR_STOP=1 -Atc "$1"; }
    ( cd "$REPO/backend" && "$REPO/node_modules/.bin/drizzle-kit" export --dialect postgresql --schema ./src/db/schema.ts ) > "$E2E_DIR/schema-ts-export.sql"
    pgq "select tablename from pg_tables where schemaname = 'public'" > "$E2E_DIR/have-tables.txt"
    pgq "select t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'public' and t.typtype in ('e', 'd', 'c')" > "$E2E_DIR/have-types.txt"
    node "$HERE/schema-ts-gap-fill.mjs" "$E2E_DIR/schema-ts-export.sql" "$E2E_DIR/have-tables.txt" "$E2E_DIR/have-types.txt" > "$E2E_DIR/schema-ts-gap-fill.sql"
    echo "schema.ts gap fill"; psql_run < "$E2E_DIR/schema-ts-gap-fill.sql"
    # Real migrations that also touch a table the gap fill just created (header of the list).
    { grep -vE '^\s*(#|$)' "$HERE/fixture-migrations-after-gap-fill.txt" || true; } | tr -d '\r' | while read -r m; do
      echo "fixture migration (after gap fill) $m"; psql_run < "$REPO/backend/drizzle/$m"
    done
    docker exec "$PG_CONTAINER" psql -U gatimitra -d "$PG_DB" -Atc \
      "select 'server ' || current_setting('server_version') || ', public tables ' || count(*) from pg_tables where schemaname = 'public'"
    ;;
  seed)
    psql_run < "$HERE/seed.sql"
    docker exec "$PG_CONTAINER" psql -U gatimitra -d "$PG_DB" -Atc \
      "select 'stores ' || (select count(*) from merchant_stores) || ', menu items ' || (select count(*) from merchant_menu_items) || ', riders ' || (select count(*) from riders)"
    ;;
  mocks)
    cd "$E2E_DIR"
    if [ ! -f ca.pem ]; then
      openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=GatiMitra e2e test CA" \
        -keyout ca.key -out ca.pem 2>/dev/null
      san="$(for h in $MOCK_HOSTS; do printf 'DNS:%s,' "$h"; done)IP:127.0.0.1"
      openssl req -newkey rsa:2048 -nodes -subj "/CN=e2e-mock" -keyout server.key -out server.csr 2>/dev/null
      printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$san" > server.ext
      openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 2 \
        -extfile server.ext -out server.pem 2>/dev/null
    fi
    if ! grep -q "e2e mock providers" /etc/hosts; then
      echo "127.0.0.1 $MOCK_HOSTS # e2e mock providers" | sudo tee -a /etc/hosts > /dev/null
    fi
    sudo sysctl -q -w net.ipv4.ip_unprivileged_port_start=443
    nohup node "$HERE/mock-external.mjs" --cert server.pem --key server.key --port 443 --log "$E2E_DIR/mock-calls.jsonl" \
      > "$E2E_DIR/mock.log" 2>&1 &
    echo $! > "$E2E_DIR/mock.pid"
    for _ in $(seq 1 50); do curl -fsS http://127.0.0.1:4011/health > /dev/null 2>&1 && break; sleep 0.2; done
    curl -fsS --cacert ca.pem https://api.razorpay.com/v1/methods > /dev/null && echo "mock providers up (TLS via the job CA)"
    ;;
  secrets)
    umask 077
    jwt_secret="$(openssl rand -hex 32)"
    {
      echo "SUPABASE_JWT_SECRET=$jwt_secret"
      # Supabase-style API keys: HS256 JWTs with the anon / service_role role claim,
      # signed with this job's JWT secret, which is what PostgREST verifies.
      JWT_SECRET="$jwt_secret" node -e '
        const c = require("node:crypto");
        const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
        const now = Math.floor(Date.now() / 1000);
        const sign = (role) => {
          const h = b({ alg: "HS256", typ: "JWT" }) + "." + b({ iss: "supabase", role, iat: now, exp: now + 2 * 86400 });
          return h + "." + c.createHmac("sha256", process.env.JWT_SECRET).update(h).digest("base64url");
        };
        console.log("SUPABASE_ANON_KEY=" + sign("anon"));
        console.log("SUPABASE_SERVICE_ROLE_KEY=" + sign("service_role"));'
      echo "RAZORPAY_KEY_ID=rzp_test_e2e$(openssl rand -hex 6)"
      echo "RAZORPAY_KEY_SECRET=$(openssl rand -hex 16)"
      echo "RAZORPAY_WEBHOOK_SECRET=$(openssl rand -hex 16)"
      echo "INTERNAL_API_TOKEN=$(openssl rand -hex 16)"
      echo "BACKEND_SCHEDULE_TICK_SECRET=$(openssl rand -hex 16)"
    } > "$E2E_DIR/secrets.env"
    # Mask them in the (public) log in case any tool ever echoes one.
    if [ -n "${GITHUB_ACTIONS:-}" ]; then
      cut -d= -f2- "$E2E_DIR/secrets.env" | while read -r v; do echo "::add-mask::$v"; done
    fi
    echo "test-only secrets generated for this job"
    ;;
  start)
    dir="$1"; port="$2"; log="$3"
    set -a
    # shellcheck disable=SC1091
    . "$E2E_DIR/secrets.env"
    set +a
    export NODE_ENV=production PORT="$port" DATABASE_URL="$E2E_DB_URL" DATABASE_POOL_MAX="${DATABASE_POOL_MAX:-10}"
    # SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY come from secrets.env (job-signed JWTs);
    # /rest/v1 reaches the e2e PostgREST through the mock (see `rest`).
    export SUPABASE_URL="https://supabase.e2e.test"
    export MSG91_AUTH_KEY="e2e-msg91-authkey-placeholder" MSG91_TEMPLATE_ID="e2e-template-id"
    export MAPBOX_ACCESS_TOKEN="pk.e2e-mock-mapbox-token-000000000000"
    export DISABLE_BACKGROUND_JOBS=true API_BASE_URL="http://127.0.0.1:$port"
    export NODE_EXTRA_CA_CERTS="$E2E_DIR/ca.pem"
    if [ -n "${E2E_REDIS_URL:-}" ]; then export REDIS_URL="$E2E_REDIS_URL"; else unset REDIS_URL; fi
    for kv in ${E2E_TEST_ENV:-} ${E2E_EXTRA_ENV:-}; do export "${kv?}"; done
    # Nothing may already listen on the port: a leftover backend would answer the
    # health check (and every request) in place of the one started here.
    if [ -n "$(ss -ltnH "sport = :$port" 2>/dev/null)" ]; then
      echo "::error::port $port is already in use before starting $dir"; ss -ltnpH "sport = :$port" | cut -c1-200; exit 1
    fi
    # `nohup node … &` as a simple command, so $! is node's own pid (an `a && b &`
    # list would background a subshell, and killing that pid would orphan node).
    ( cd "$dir" || exit 1; nohup node dist/index.js > "$log" 2>&1 & echo $! > "$E2E_DIR/backend-$port.pid" )
    pid="$(cat "$E2E_DIR/backend-$port.pid")"
    ok=0
    for _ in $(seq 1 180); do
      if ! kill -0 "$pid" 2>/dev/null; then break; fi
      if curl -fsS "http://127.0.0.1:$port/v1/health" > /dev/null 2>&1; then ok=1; break; fi
      sleep 1
    done
    # The listener must be this process, not some other one.
    if [ "$ok" -eq 1 ] && ! ss -ltnpH "sport = :$port" 2>/dev/null | grep -q "pid=$pid,"; then
      echo "::error:::$port answers, but not from the backend started here (pid $pid)"; ok=0
    fi
    if [ "$ok" -ne 1 ]; then
      echo "::error::backend on :$port did not become healthy"
      tail -n 60 "$log" | cut -c1-400
      exit 1
    fi
    echo "backend on :$port healthy (pid $pid, $(readlink "/proc/$pid/cwd" 2>/dev/null | sed "s#^$REPO/##; s#^${RUNNER_TEMP:-/nonexistent}/##"))"
    ;;
  rest)
    # Supabase's REST server (PostgREST) over the e2e database, reached by the backend's
    # supabase-js client through the mock host. Test-local grants: the frozen baseline
    # has none; service_role bypasses RLS as it does on Supabase.
    set -a
    # shellcheck disable=SC1091
    . "$E2E_DIR/secrets.env"
    set +a
    psql_run <<'SQL'
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
ALTER ROLE service_role BYPASSRLS;
SQL
    rest_port="${E2E_REST_PORT:-3001}"
    (
      umask 077
      {
        echo "PGRST_DB_URI=$E2E_DB_URL"
        echo "PGRST_DB_SCHEMAS=public"
        echo "PGRST_DB_ANON_ROLE=anon"
        echo "PGRST_JWT_SECRET=$SUPABASE_JWT_SECRET"
        echo "PGRST_SERVER_HOST=127.0.0.1"
        echo "PGRST_SERVER_PORT=$rest_port"
        echo "PGRST_ADMIN_SERVER_PORT=$((rest_port + 1))"
        echo "PGRST_DB_POOL=10"
      } > "$E2E_DIR/postgrest.env"
    )
    docker rm -f gm-e2e-postgrest > /dev/null 2>&1 || true
    docker run -d --name gm-e2e-postgrest --network host --env-file "$E2E_DIR/postgrest.env" \
      "${E2E_POSTGREST_IMAGE:-postgrest/postgrest:v12.2.3}" > /dev/null
    ok=0
    for _ in $(seq 1 60); do
      if curl -fsS "http://127.0.0.1:$((rest_port + 1))/ready" > /dev/null 2>&1; then ok=1; break; fi
      sleep 1
    done
    if [ "$ok" -ne 1 ]; then
      echo "::error::PostgREST did not become ready"
      docker logs --tail 40 gm-e2e-postgrest 2>&1 | grep -viE 'postgres(ql)?://|secret|password' | cut -c1-300
      exit 1
    fi
    echo "PostgREST ready on 127.0.0.1:$rest_port ($(docker exec gm-e2e-postgrest postgrest --version 2>/dev/null | head -1 || echo version n/a))"
    ;;
  stop)
    port="$1"; pidf="$E2E_DIR/backend-$port.pid"
    if [ -f "$pidf" ]; then
      kill "$(cat "$pidf")" 2>/dev/null || true
      for _ in $(seq 1 30); do kill -0 "$(cat "$pidf")" 2>/dev/null || break; sleep 1; done
      kill -9 "$(cat "$pidf")" 2>/dev/null || true
      rm -f "$pidf"
    fi
    # The port must be free afterwards, or the next start would measure a leftover.
    for _ in $(seq 1 20); do [ -z "$(ss -ltnH "sport = :$port" 2>/dev/null)" ] && break; sleep 0.5; done
    if [ -n "$(ss -ltnH "sport = :$port" 2>/dev/null)" ]; then
      echo "::error::port $port still in use after stop"; ss -ltnpH "sport = :$port" | cut -c1-200; exit 1
    fi
    ;;
  *) echo "usage: stack.sh schema|seed|mocks|secrets|rest|start|stop"; exit 2 ;;
esac
