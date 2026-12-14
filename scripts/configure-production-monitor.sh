#!/usr/bin/env bash
set -euo pipefail

# Creates/rotates the synthetic probe account on the API host and writes GitHub
# Actions secrets for owner-only production alerts. Credentials are never
# written into the working tree or printed.
#
# Required env:
#   TILI_MONITOR_SSH     SSH host/alias for the TiLi API box
#   TILI_MONITOR_OWNER   Owner email that receives Unisender alerts
#
# Optional env:
#   TILI_MONITOR_SSH_KEY
#   TILI_MONITOR_TELEGRAM_BOT_TOKEN
#   TILI_MONITOR_TELEGRAM_CHAT_ID
#
# Example:
#   TILI_MONITOR_SSH=tili-api TILI_MONITOR_OWNER='you@example.com' \
#     ./scripts/configure-production-monitor.sh

: "${TILI_MONITOR_SSH:?Set TILI_MONITOR_SSH to the SSH host or alias for the TiLi API}"
: "${TILI_MONITOR_OWNER:?Set TILI_MONITOR_OWNER to the owner's private email}"
ssh_args=(-o BatchMode=yes -o ConnectTimeout=8)
if [[ -n "${TILI_MONITOR_SSH_KEY:-}" ]]; then
  ssh_args+=(-i "$TILI_MONITOR_SSH_KEY")
fi

ssh "${ssh_args[@]}" "$TILI_MONITOR_SSH" 'cd /opt/tili && docker compose --env-file .env.local exec -T api node --input-type=module' <<'JS' | python3 -c '
import json, os, subprocess, sys

values = json.load(sys.stdin)
values["TILI_MONITOR_OWNER"] = os.environ["TILI_MONITOR_OWNER"]
for optional in ("TILI_MONITOR_TELEGRAM_BOT_TOKEN", "TILI_MONITOR_TELEGRAM_CHAT_ID"):
    value = os.environ.get(optional, "").strip()
    if value:
        values[optional] = value

required = ("TILI_MONITOR_OWNER", "TILI_MONITOR_SENDER", "TILI_MONITOR_MAIL_KEY", "TILI_MONITOR_PASSWORD")
for key in required:
    value = values.get(key)
    if not isinstance(value, str) or not value.strip():
        sys.exit(f"Missing monitor setting: {key}")

for key, value in values.items():
    subprocess.run(
        ["gh", "secret", "set", key, "--repo", "Tilkerman/great-idea"],
        input=value,
        text=True,
        check=True,
    )
    print(f"Configured {key}")
'
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { hashPassword } from './dist/auth.js';
import { readConfig } from './dist/config.js';

const config = readConfig();
if (!config.UNISENDER_API_KEY || !config.MAIL_FROM) throw new Error('Production mail is not configured');
const db = new pg.Pool({ connectionString: config.DATABASE_URL });
const email = 'tili-monitor@probe.invalid';
const displayName = 'TiLi Synthetic Monitor';
const password = randomBytes(32).toString('base64url');
try {
  const row = await db.query(
    `insert into users (email, display_name, password_hash, email_verified_at)
     values ($1, $2, $3, now())
     on conflict (email) do update set password_hash = excluded.password_hash, updated_at = now()
       where users.display_name = excluded.display_name and users.deleted_at is null
     returning id`,
    [email, displayName, await hashPassword(password)],
  );
  if (row.rowCount !== 1) throw new Error('Monitor account name conflict; no user account was changed');
} finally {
  await db.end();
}
process.stdout.write(JSON.stringify({
  TILI_MONITOR_PASSWORD: password,
  TILI_MONITOR_MAIL_KEY: config.UNISENDER_API_KEY,
  TILI_MONITOR_SENDER: config.MAIL_FROM,
}));
JS

echo "Secrets are on GitHub. Trigger a verification run:"
echo "  gh workflow run \"TiLi production monitor\" --repo Tilkerman/great-idea -f test_mail=true"
echo "Optional Telegram: set TILI_MONITOR_TELEGRAM_BOT_TOKEN and TILI_MONITOR_TELEGRAM_CHAT_ID before re-running."
