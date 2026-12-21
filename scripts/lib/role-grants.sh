#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Back up a role's grants before a teardown drops it, and replay them after a re-install. Source after log.sh and
# snow.sh; sets no shell options. The backup is SQL, one statement per line, with no secret grants, no OWNERSHIP and
# nothing in the host's own database except its endpoint service role (the install re-creates the rest). Keep backups in a gitignored apps/<host>/.teardown/.

# save_role_grants ROLE FILE [EXCLUDE_DB] — writes FILE (mode 600). Returns 1 if the role does not exist.
save_role_grants() {
  local role="$1" file="$2" exclude="${3:-}" to of
  [[ "$role" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { warn "save_role_grants: bad role ${role}"; return 1; }
  to="$(snow_sql --format json -q "SHOW GRANTS TO ROLE ${role}" 2>/dev/null)" || { warn "role ${role} not found; no grants saved"; return 1; }
  of="$(snow_sql --format json -q "SHOW GRANTS OF ROLE ${role}" 2>/dev/null || echo '[]')"
  mkdir -p "$(dirname "$file")"
  ( umask 077
    GRANTS_TO="$to" GRANTS_OF="$of" ROLE="$role" EXCLUDE_DB="$exclude" python3 - > "$file" <<'PY'
import json, os, re, sys

role = os.environ["ROLE"].upper()
exclude = os.environ.get("EXCLUDE_DB", "").upper()
TYPES = {
    "CORTEX_AGENT": "AGENT",
    "CORTEX_AGENT_SERVER": "MCP SERVER",
    "CORTEX_SEARCH_SERVICE": "CORTEX SEARCH SERVICE",
}
SKIP_TYPES = {"SECRET", "ACCOUNT"}

def db_of(name):
    return name.split(".", 1)[0].strip('"').upper()

def callable_sig(name):
    # SHOW GRANTS prints DB.SCH."FN(ARG VARCHAR, N NUMBER):RETURN TYPE"; GRANT wants DB.SCH.FN(VARCHAR, NUMBER).
    m = re.match(r'^(.*)\."?([^."(]+)\((.*)\):.*?"?$', name)
    if not m:
        return name
    args = [a.strip().split(" ")[-1] if " " in a.strip() else a.strip() for a in m.group(3).split(",") if a.strip()]
    return f"{m.group(1)}.{m.group(2)}({', '.join(args)})"

out = [f"CREATE ROLE IF NOT EXISTS {role}"]
skipped = 0
for r in json.loads(os.environ.get("GRANTS_TO") or "[]"):
    priv = str(r.get("privilege", "")).upper()
    # SHOW GRANTS spells some kinds with a space ("SERVICE ROLE"); normalise to underscores.
    kind = str(r.get("granted_on", "")).upper().replace(" ", "_")
    name = str(r.get("name", ""))
    # The endpoint grant (SERVICE_ROLE) is kept even in the host DB: the re-created service has the same name. Teardowns
    # that drop the service first no longer see it, which is fine: every deploy-spcs.sh re-grants the endpoint.
    if not name or priv == "OWNERSHIP" or kind in SKIP_TYPES or (exclude and db_of(name) == exclude and kind != "SERVICE_ROLE"):
        skipped += 1
        continue
    if kind == "ROLE":
        out.append(f"GRANT ROLE {name} TO ROLE {role}")
    elif kind == "SERVICE_ROLE":
        # Listed as DB.SCHEMA.SERVICE.ROLE_NAME; GRANT wants DB.SCHEMA.SERVICE!ROLE_NAME.
        svc, _, sr = name.replace("!", ".").rpartition(".")
        out.append(f"GRANT SERVICE ROLE {svc}!{sr} TO ROLE {role}")
    elif kind == "DATABASE_ROLE":
        out.append(f"GRANT DATABASE ROLE {name} TO ROLE {role}")
    elif kind in ("FUNCTION", "PROCEDURE"):
        out.append(f"GRANT {priv} ON {kind} {callable_sig(name)} TO ROLE {role}")
    else:
        out.append(f"GRANT {priv} ON {TYPES.get(kind, kind.replace('_', ' '))} {name} TO ROLE {role}")
for r in json.loads(os.environ.get("GRANTS_OF") or "[]"):
    to = str(r.get("granted_to", "")).upper()
    who = str(r.get("grantee_name", ""))
    if to in ("USER", "ROLE") and who:
        out.append(f"GRANT ROLE {role} TO {to} {who}")
seen = set()
for s in out:
    if s not in seen:
        seen.add(s)
        print(s + ";")
print(f"saved {len(seen)} statement(s), skipped {skipped}", file=sys.stderr)
PY
  ) || { warn "could not write ${file}"; return 1; }
  info "role ${role} grants saved to ${file}"
}

# replay_role_grants FILE — runs each statement; a missing object is reported and the rest still run. Returns 1 if any failed.
replay_role_grants() {
  local file="$1" line failed=0 n=0
  [[ -f "$file" ]] || { warn "no grant backup at ${file}"; return 1; }
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -n "${line// }" && "$line" != --* ]] || continue
    [[ "$line" =~ ^(CREATE\ ROLE\ IF\ NOT\ EXISTS|GRANT)\  ]] || { warn "skipping a line that is not a grant: ${line:0:60}"; failed=$((failed + 1)); continue; }
    n=$((n + 1))
    snow_sql -q "${line%;}" >/dev/null 2>&1 || { warn "failed: ${line%;}"; failed=$((failed + 1)); }
  done < "$file"
  info "replayed ${n} statement(s) from ${file}, ${failed} failed"
  [[ "$failed" == 0 ]]
}
