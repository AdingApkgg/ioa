#!/bin/bash
set -Eeuo pipefail
umask 077
host=${IOA_BACKUP_HOST:?}
[[ $host =~ ^[a-z0-9-]+@[a-z0-9.-]+$ ]] || exit 1
root="$HOME/.local/state/ioa-vault/v1"
mkdir -p "$root"
sshopts="ssh -n -o ConnectTimeout=10 -o StrictHostKeyChecking=yes -o BatchMode=yes -o ServerAliveInterval=10 -o ServerAliveCountMax=2"
export RSYNC_RSH="${sshopts/ -n / }"
name=$(timeout 25 $sshopts "$host" 'cat ~/.local/state/ioa-vault/v1/.latest')
[[ $name =~ ^ioa-[0-9]{8}T[0-9]{6}Z-[a-zA-Z0-9]{8}$ ]] || exit 2
stamp=$(date -ud "${name:4:8} ${name:13:2}:${name:15:2}:${name:17:2}" +%s)
age=$(( $(date +%s) - stamp ))
(( age >= -120 && age < 90000 )) || exit 3
if ! test -d "$root/$name"; then
 tmp=$(mktemp -d "$root/.incoming-XXXXXXXX")
 timeout 600 rsync -rt --timeout=45 --chmod=F600 --include='db.gpg' --include='secrets.gpg' --include='SHA256SUMS' --exclude='*' "$host:.local/state/ioa-vault/v1/$name/" "$tmp/"
 mv -T "$tmp" "$root/$name"
fi
python3 "$HOME/.local/lib/ioa/rotate.py" rotate "$name"
timeout 120 $sshopts "$host" "python3 ~/.local/lib/ioa/rotate.py rotate '$name'"
