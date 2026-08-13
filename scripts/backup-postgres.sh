#!/bin/sh
set -eu

app_dir="${TELE_API_APP_DIR:-/opt/tele-api-relay}"
backup_dir="$app_dir/backups/postgres"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
target="$backup_dir/tele-api-$timestamp.dump"
partial="$target.partial"

umask 077
mkdir -p "$backup_dir"
cd "$app_dir"
trap 'rm -f "$partial"' EXIT INT TERM

docker compose exec -T database sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-privileges' \
  > "$partial"
mv "$partial" "$target"
find "$backup_dir" -type f -name 'tele-api-*.dump' -mtime +14 -delete
printf '%s\n' "$target"
