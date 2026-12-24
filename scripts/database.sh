#!/usr/bin/env bash
# 使用当前 Compose 项目。只恢复到独立隔离栈中的新库，绝不覆盖运行库。
set -euo pipefail
umask 077
: "${IOA_BACKUP_KEY_FILE:?set path to offline password file}"
test -f "$IOA_BACKUP_KEY_FILE" && test -s "$IOA_BACKUP_KEY_FILE" || exit 2
[[ $(stat -c '%a' "$IOA_BACKUP_KEY_FILE") =~ ^[46]00$ ]] || exit 2
export GNUPGHOME
GNUPGHOME=$(mktemp -d)
trap 'gpgconf --kill gpg-agent >/dev/null 2>&1 || true; rm -rf -- "$GNUPGHOME"' EXIT
crypt(){ timeout 300 gpg --batch --no-symkey-cache --pinentry-mode loopback --passphrase-file "$IOA_BACKUP_KEY_FILE" "$@"; }
pg(){ timeout 300 docker compose exec -T postgres "$@"; }
case "${1:-}" in
  backup)
    root="${2:?backup directory}"
    mkdir -p "$root"
    dest=$(mktemp -d "$root/ioa-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
    pg pg_dump -U ioa -d ioa -Fc --no-acl | crypt --cipher-algo AES256 --symmetric --output "$dest/db.gpg"
    if [[ -n "${IOA_RECOVERY_FILE:-}" ]]; then
      test -s "$IOA_RECOVERY_FILE"
      [[ $(stat -c '%a' "$IOA_RECOVERY_FILE") =~ ^[46]00$ ]] || exit 2
      crypt --cipher-algo AES256 --symmetric --output "$dest/secrets.gpg" < "$IOA_RECOVERY_FILE"
    elif [[ "${COMPOSE_PROJECT_NAME:-}" == ioa ]]; then
      echo 'Missing IOA_RECOVERY_FILE' >&2
      exit 2
    fi
    (cd "$dest" && sha256sum ./*.gpg > SHA256SUMS)
    echo "$dest"
    ;;
  restore)
    [[ ${COMPOSE_PROJECT_NAME:-} =~ ^ioa(p0|restore)[a-z0-9]+$ ]] || exit 2
    dest="${2:?backup set}"
    (
      cd "$dest"
      files=(./db.gpg)
      if [[ -e ./secrets.gpg ]]; then files+=(./secrets.gpg); fi
      for file in SHA256SUMS "${files[@]}"; do [[ -f "$file" && ! -L "$file" && -s "$file" ]]; done
      sha256sum "${files[@]}" | cmp - SHA256SUMS
    )
    if [[ -f "$dest/secrets.gpg" ]]; then
      crypt --decrypt "$dest/secrets.gpg" >/dev/null
    fi
    target=ioa_restore_$(openssl rand -hex 8)
    pg createdb -U ioa "$target"
    crypt --decrypt "$dest/db.gpg" | pg pg_restore --single-transaction --no-acl --no-owner --exit-on-error -U ioa -d "$target"
    echo "$target"
    ;;
  *) echo 'database.sh backup DIRECTORY | restore BACKUP_SET' >&2; exit 2 ;;
esac
