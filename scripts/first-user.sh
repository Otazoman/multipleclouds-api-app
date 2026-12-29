#!/usr/bin/env bash
# Creates the first user of the API when the database has none (called at the
# end of scripts/cluster-setup.sh and scripts/node-setup.sh; docs/getting-started.md).
#
# If app.users already has a user, it prints one line and ends. Otherwise it
# asks for the email and the display name, then the password (twice, by
# `node dist/hash-password.js`), and adds the user with scripts/user-set.sh.
# The password and its hash are never printed, written to a file or put on a
# command line: the hash is passed to user-set.sh through a pipe.
#
# Needs Node.js 24 or later on this VM. When it is missing or too old, the
# database setup is not failed: the command to run afterwards is shown.
# An empty email skips the step with the same hint.
#
# Usage: scripts/first-user.sh [command to run later]
#   The optional argument is only shown in the hints (default: scripts/first-user.sh).
#   Reads the node settings from NODES_FILE and the admin passwords from
#   NODE_<NODE>_ADMIN_PASSWORD, as set by the calling script.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$SCRIPT_DIR")"
LATER="${1:-scripts/first-user.sh}"

# Same primary lookup as scripts/user-set.sh: the highest epoch among the nodes
source "$SCRIPT_DIR/lib.sh"
require_psql_major 15 # used by user-set.sh

read -r -a nodes <<< "$NODES"
primary=""
epoch=0
for node in "${nodes[@]}"; do
  state="$(psql_admin "$node" -At -F ' ' 2> /dev/null <<'SQL'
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
  echo "No primary found: the first user cannot be added (scripts/switchover.sh)" >&2
  exit 1
fi

users="$(psql_admin "$primary" -At -c "SELECT count(*) FROM app.users")"
if (( users > 0 )); then
  echo "== First user: $users user(s) exist, nothing to do"
  exit 0
fi

echo
echo "== First user (the API's login; no user exists yet on the primary $primary)"

# Node.js 24 or later with the compiled hash tool. Quiet; failures only tell the user what to do.
node_ok() {
  command -v node > /dev/null 2>&1 || return 1
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2> /dev/null || echo 0)"
  (( major >= 24 ))
}
if ! node_ok; then
  echo "   Node.js 24 or later is needed on this VM to create the first user"
  echo "   (found: $(command -v node > /dev/null 2>&1 && node -v || echo none))."
  echo "   The database setup is complete. Install Node.js 24 on this VM, then run: $LATER"
  exit 0
fi

# The questions need a terminal
if [[ ! -t 0 ]]; then
  echo "   not on a terminal: skipped. Create the first user later with: $LATER"
  exit 0
fi

# The database setup has succeeded: a failure here only skips the user
not_prepared() {
  echo "   $1 failed: see the messages above. The database setup is complete." >&2
  echo "   Create the first user later with: $LATER" >&2
  exit 0
}
cd "$REPO_DIR"
if [[ ! -d node_modules || package-lock.json -nt node_modules/.package-lock.json ]]; then
  echo "   installing the packages (npm ci)..."
  npm ci --no-audit --no-fund --loglevel=error > /dev/null || not_prepared "npm ci"
fi
if [[ ! -f dist/hash-password.js ]] || [[ -n "$(find src -name '*.ts' -newer dist/hash-password.js -print -quit)" ]]; then
  echo "   building (npm run build)..."
  npm run -s build || not_prepared "npm run build"
fi

read_email() {
  local email
  while true; do
    read -r -p "Email of the first user (Enter: skip): " email
    email="$(printf '%s' "$email" | tr '[:upper:]' '[:lower:]')"
    if [[ -z "$email" ]]; then
      echo "   skipped. Create the first user later with: $LATER"
      return 1
    fi
    # Same rules as scripts/user-set.sh
    local pattern='^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    if (( ${#email} <= 254 )) && [[ "$email" =~ $pattern ]]; then
      EMAIL="$email"
      return 0
    fi
    echo "   Not an email address. Try again (Enter: skip)." >&2
  done
}

read_name() {
  local name
  while true; do
    read -r -p "Display name: " name
    name="$(printf '%s' "$name" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')"
    if [[ -n "$name" ]]; then
      NAME="$name"
      return 0
    fi
    echo "   The display name must not be blank. Try again." >&2
  done
}

if ! read_email; then
  exit 0
fi
read_name

# node asks for the password twice on the terminal and fails (exit 1) on a
# short or mismatched password: ask again. Ctrl-C (exit 130) ends the step.
hash=""
while true; do
  set +e
  hash="$(node dist/hash-password.js)"
  rc=$?
  set -e
  if (( rc == 0 )); then
    break
  fi
  if (( rc == 130 )); then
    echo "   cancelled. Create the first user later with: $LATER" >&2
    exit 0
  fi
  echo "   Please enter the password again." >&2
done

printf '%s\n' "$hash" | "$SCRIPT_DIR/user-set.sh" add "$EMAIL" "$NAME"
unset hash
echo "   The first user can now sign in to the API (login with the email and this password)."
