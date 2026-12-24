#!/bin/bash
set -Eeuo pipefail
umask 077
host=${IOA_BACKUP_HOST:?}
[[ $host =~ ^[a-z0-9-]+@[a-z0-9.-]+$ ]] || exit 1
root="$HOME/.local/state/ioa-vault/v1"
mkdir -p "$root"
exec 9>"$root/.pull.lock"
flock -w 3 9
# 慢链路只建一次连接。私有控制目录不接受外部提供的套接字。
control=$(mktemp -d /tmp/ioa-pull-XXXXXXXX)
opts=(-o ConnectTimeout=38 -o StrictHostKeyChecking=yes -o BatchMode=yes -o ServerAliveInterval=10 -o ServerAliveCountMax=5 -o ControlMaster=auto -o ControlPersist=25 -o ControlPath="$control/socket")
export RSYNC_RSH="ssh ${opts[*]}"
finish(){
  timeout 5 ssh "${opts[@]}" -O exit "$host" >/dev/null 2>&1 || :
  rmdir "$control" 2>/dev/null || :
}
trap finish EXIT
# 只有无副作用的读取可重试。身份验证或主机密钥异常直接终止。
read_latest(){
  local attempt rc
  for attempt in 1 2;do
    if timeout 85 ssh -n "${opts[@]}" "$host" 'cat ~/.local/state/ioa-vault/v1/.latest' 2>"$control/read.err";then
      rm -f -- "$control/read.err"
      return 0
    else
      rc=$?
    fi
    cat "$control/read.err" >&2
    if [[ $rc != 124 ]] && ! grep -Eqi 'timed out|timeout|connection reset|network is unreachable' "$control/read.err";then break;fi
    if [[ $attempt == 1 ]];then sleep 2;fi
  done
  rm -f -- "$control/read.err"
  return "$rc"
}
name=$(read_latest)
[[ $name =~ ^ioa-[0-9]{8}T[0-9]{6}Z-[a-zA-Z0-9]{8}$ ]] || exit 2
stamp=$(date -ud "${name:4:8} ${name:13:2}:${name:15:2}:${name:17:2}" +%s)
age=$(( $(date +%s) - stamp ))
(( age >= -120 && age < 90000 )) || exit 3
if ! test -d "$root/$name"; then
 tmp=$(mktemp -d "$root/.incoming-XXXXXXXX")
 timeout 600 rsync -rt --timeout=90 --chmod=F600 --include='db.gpg' --include='secrets.gpg' --include='SHA256SUMS' --exclude='*' "$host:.local/state/ioa-vault/v1/$name/" "$tmp/"
 (cd "$tmp"; test -s db.gpg && test -s secrets.gpg; sha256sum ./db.gpg ./secrets.gpg | cmp - SHA256SUMS)
 mv -T "$tmp" "$root/$name"
fi
python3 "$HOME/.local/lib/ioa/rotate.py" rotate "$name"
timeout 120 ssh -n "${opts[@]}" "$host" "python3 ~/.local/lib/ioa/rotate.py rotate '$name'"
