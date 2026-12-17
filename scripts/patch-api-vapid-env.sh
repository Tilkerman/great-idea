#!/usr/bin/env bash
set -euo pipefail

# Add VAPID_* to the API host so api.tili.su can send Web Push from Postgres.
# Copy the **same** key pair as in the PWA build and Yandex tili-push function.
#
# Required env (never commit these):
#   TILI_MONITOR_SSH or TILI_API_SSH — SSH host for /opt/tili
#   VAPID_PUBLIC, VAPID_PRIVATE, VAPID_SUBJECT (default mailto:hello@tili.su)
#
# Example:
#   TILI_API_SSH=root@191.101.223.146 \
#   VAPID_PUBLIC='BO3e…' VAPID_PRIVATE='…' \
#     ./scripts/patch-api-vapid-env.sh

API_SSH="${TILI_API_SSH:-${TILI_MONITOR_SSH:-}}"
: "${API_SSH:?Set TILI_API_SSH or TILI_MONITOR_SSH}"
: "${VAPID_PUBLIC:?Set VAPID_PUBLIC (same as VITE_VAPID_PUBLIC_KEY in .env.production)}"
: "${VAPID_PRIVATE:?Set VAPID_PRIVATE (from Yandex function env or Lockbox)}"
VAPID_SUBJECT="${VAPID_SUBJECT:-mailto:hello@tili.su}"

ssh_args=(-o BatchMode=yes -o ConnectTimeout=10)
if [[ -n "${TILI_MONITOR_SSH_KEY:-}" ]]; then
  ssh_args+=(-i "$TILI_MONITOR_SSH_KEY")
fi

remote_script=$(cat <<'REMOTE'
set -euo pipefail
cd /opt/tili
env_file=.env.local
touch "$env_file"
for key in VAPID_PUBLIC VAPID_PRIVATE VAPID_SUBJECT; do
  val="${!key}"
  if grep -q "^${key}=" "$env_file"; then
    sed -i.bak "s|^${key}=.*|${key}=${val}|" "$env_file"
  else
    printf '%s=%s\n' "$key" "$val" >> "$env_file"
  fi
done
docker compose --env-file "$env_file" up -d --force-recreate api
sleep 3
curl -fsS http://127.0.0.1:8080/v1/push?action=health | head -c 200
echo
curl -fsS -X POST http://127.0.0.1:8080/v1/push -H 'Content-Type: application/json' -d '{"action":"tick"}' | head -c 200
echo
REMOTE
)

ssh "${ssh_args[@]}" "$API_SSH" "VAPID_PUBLIC=$(printf '%q' "$VAPID_PUBLIC") VAPID_PRIVATE=$(printf '%q' "$VAPID_PRIVATE") VAPID_SUBJECT=$(printf '%q' "$VAPID_SUBJECT") bash -s" <<< "$remote_script"

echo "VAPID patched. Public check:"
curl -fsS https://api.tili.su/v1/push?action=health
echo