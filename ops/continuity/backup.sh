#!/bin/bash
set -Eeuo pipefail
umask 077
root="$HOME/.local/state/ioa-vault/v1"
tool="$HOME/.local/lib/ioa"
mkdir -p "$root"
cd "$HOME/ioa"
exec 9>deploy.lock
flock -w 120 9
export IOA_BACKUP_KEY_FILE="$PWD/secrets/backup.key" IOA_RECOVERY_FILE="$PWD/secrets/production.env" COMPOSE_PROJECT_NAME=ioa
dest=$(timeout 600 bash current/database.sh backup "$root")
python3 "$tool/rotate.py" verify "${dest##*/}"
# 源端检查解密及归档目录，备份机只收到密文。
export GNUPGHOME
GNUPGHOME=$(mktemp -d)
trap 'gpgconf --kill gpg-agent >/dev/null 2>&1 || :; rm -rf -- "$GNUPGHOME"' EXIT
decrypt(){ timeout 300 gpg --batch --no-symkey-cache --pinentry-mode loopback --passphrase-file "$IOA_BACKUP_KEY_FILE" -d "$dest/$1.gpg"; }
decrypt db | timeout 300 docker compose exec -T postgres pg_restore --list >/dev/null
decrypt secrets | cmp - "$IOA_RECOVERY_FILE"
printf '%s\n' "${dest##*/}" > "$root/.latest.tmp"
mv "$root/.latest.tmp" "$root/.latest"
echo "backup verified ${dest##*/}"
