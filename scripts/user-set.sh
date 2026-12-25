#!/usr/bin/env bash
# Adds, changes, disables or enables a user of the API (docs/books-app.md,
# section 6.3). Writes app.users on the primary only: the same primary check
# as scripts/journal-prune.sh, in the same transaction as the change. After
# the commit, waits until another node has the change (ops.wait_for_peers).
#
# add and update read a password hash from stdin: the output of
# `npm run -s hash-password`. The hash is never printed and never on the
# command line. disable and enable keep the user row and its password.
#
# Usage:
#   npm run -s hash-password | scripts/user-set.sh add <email> <display name>
#   npm run -s hash-password | scripts/user-set.sh update <email> <display name>
#   scripts/user-set.sh disable <email>
#   scripts/user-set.sh enable <email>

source "$(dirname "$0")/lib.sh"
require_psql_major 15 # \getenv, \if

usage() {
  echo "Usage: $0 add|update <email> <display name>  (password hash on stdin)" >&2
  echo "       $0 disable|enable <email>" >&2
  exit 2
}

fail() {
  echo "$1" >&2
  exit 1
}

op="${1:-}"
case "$op" in
  add|update)
    (( $# == 3 )) || usage
    # Read stdin before anything else can consume it.
    hash="$(cat)"
    hash="${hash%$'\r'}"
    ;;
  disable|enable)
    (( $# == 2 )) || usage
    ;;
  *) usage ;;
esac

# Stored in lower case, as the login looks it up. White space is refused, not
# removed: it is a typing error.
email="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
EMAIL_PATTERN='^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
if (( ${#email} > 254 )) || ! [[ "$email" =~ $EMAIL_PATTERN ]]; then
  fail "Not an email address: $2"
fi

if [[ "$op" == add || "$op" == update ]]; then
  name="$(printf '%s' "$3" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')"
  [[ -n "$name" ]] || fail "The display name must not be blank"
  HASH_PATTERN='^scrypt\$N=[0-9]{1,6}\$r=[0-9]{1,2}\$p=[0-9]{1,2}\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$'
  # Not echoed: the message does not show the input.
  [[ "$hash" =~ $HASH_PATTERN ]] || fail "Standard input must be one password hash (npm run -s hash-password)"
fi

# The primary of the highest epoch among the reachable nodes.
read -r -a nodes <<< "$NODES"
primary=""
epoch=0
for node in "${nodes[@]}"; do
  state="$(psql_admin "$node" -At -F ' ' 2>/dev/null <<'SQL'
SELECT primary_node, epoch FROM ops.cluster_state;
SQL
)" || continue
  [[ -z "$state" ]] && continue
  read -r p e <<< "$state"
  if (( e > epoch )); then
    primary="$p"
    epoch="$e"
  fi
done
if [[ -z "$primary" ]]; then
  fail "No primary found (scripts/switchover.sh)"
fi

# Errors are short (no statement text), so a failing statement never shows
# the hash. The hash reaches psql through \getenv, not the command line.
case "$op" in
  add)
    USER_SET_HASH="$hash" psql_admin "$primary" -v epoch="$epoch" -v email="$email" -v name="$name" <<'SQL'
\set VERBOSITY terse
\getenv user_hash USER_SET_HASH
BEGIN;
SELECT ops.assert_primary(:epoch) \g /dev/null
SELECT count(*) = 0 AS ok FROM app.users WHERE email = :'email' \gset
\if :ok
INSERT INTO app.users (email, display_name, password_hash) VALUES (:'email', :'name', :'user_hash');
\else
DO $$ BEGIN RAISE EXCEPTION 'a user with this email already exists'; END $$;
\endif
COMMIT;
SQL
    ;;
  update)
    USER_SET_HASH="$hash" psql_admin "$primary" -v epoch="$epoch" -v email="$email" -v name="$name" <<'SQL'
\set VERBOSITY terse
\getenv user_hash USER_SET_HASH
BEGIN;
SELECT ops.assert_primary(:epoch) \g /dev/null
SELECT count(*) = 1 AS ok FROM app.users WHERE email = :'email' \gset
\if :ok
UPDATE app.users SET display_name = :'name', password_hash = :'user_hash', updated_at = now() WHERE email = :'email';
\else
DO $$ BEGIN RAISE EXCEPTION 'no user with this email'; END $$;
\endif
COMMIT;
SQL
    ;;
  disable|enable)
    value=$([[ "$op" == disable ]] && echo true || echo false)
    psql_admin "$primary" -v epoch="$epoch" -v email="$email" -v value="$value" <<'SQL'
\set VERBOSITY terse
BEGIN;
SELECT ops.assert_primary(:epoch) \g /dev/null
SELECT count(*) = 1 AS ok FROM app.users WHERE email = :'email' \gset
\if :ok
UPDATE app.users SET disabled = :'value'::boolean, updated_at = now() WHERE email = :'email';
\else
DO $$ BEGIN RAISE EXCEPTION 'no user with this email'; END $$;
\endif
COMMIT;
SQL
    ;;
esac

echo "$op: $email (primary $primary, epoch $epoch)"

# Confirmed by one other node, so that a switchover cannot lose the change.
if (( ${#nodes[@]} > 1 )); then
  confirmed="$(psql_admin "$primary" -At <<'SQL'
SELECT ops.wait_for_peers(1, 5000);
SQL
)"
  if [[ "$confirmed" != "t" ]]; then
    echo "warning: no other node confirmed the change within 5 seconds; it is on $primary, check scripts/replication-status.sh" >&2
  fi
fi
