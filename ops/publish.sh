#!/bin/bash
# 只在生产用户的项目目录中执行。上线前须完成上版兼容演练，禁止用旧库覆盖线上写入。
set -Eeuo pipefail
umask 077
base=$(cd "$(dirname "$0")" && pwd)
cd "$HOME/ioa"
test "$(pwd -P)" = /home/i/ioa
version=${1:?version}
pin=${2:?manifest}
previous=${3:?previous}
[[ $version =~ ^rehearsal-[0-9a-f]{12}$ && $pin =~ ^[0-9a-f]{64}$ && $previous =~ ^rehearsal-[0-9a-f]{12}$ ]]
rel=releases/$version
envfile=secrets/production.env
test -e "$HOME/.local/state/ioa-vault/v1/.verified"
test "$(stat -c %a "$envfile")" = 600
test "$(readlink current)" = "releases/$previous"
test "$(readlink current.images.env)" = "releases/$previous.arch.env"
test -f "$rel/SHA256SUMS" && test ! -L "$rel"
printf '%s  %s\n' "$pin" "$rel/SHA256SUMS" | sha256sum --check --strict --status
(cd "$rel"; sha256sum --check --strict --status SHA256SUMS)
test "$(grep '^version=' "$rel/release.info")" = "version=$version"
# 仅核对运维明确指定的模式。发布本身无权改模式或取消暂停。
expected=${4:-invite}
[[ "$expected" == invite || "$expected" == public ]]
check_mode(){ test "$(grep -E '^[[:space:]]*(export[[:space:]]+)?IOA_REGISTRATION[[:space:]]*=' "$envfile")" = "IOA_REGISTRATION=$expected"; }
check_mode
test ! -e "$rel.arch.env"
timeout 180 docker image load -i "$rel/images.tar.gz"
timeout 140 python3 "$base/resolve-images.py" "$rel" "$pin" >"$rel.arch.env.new"
mv "$rel.arch.env.new" "$rel.arch.env"
timeout 750 bash "$HOME/.local/lib/ioa/backup.sh"
exec 9>deploy.lock
flock -w 60 9
check_mode
test "$(readlink current)" = "releases/$previous"
test "$(readlink current.images.env)" = "releases/$previous.arch.env"
test "$(stat -c %Y "$HOME/.local/state/ioa-vault/v1/.verified")" -gt "$(($(date +%s)-97200))"
compare(){
  timeout 80 docker compose "$@"
}
switch(){
  ln -s "releases/$1" ".current-$version";mv -Tf ".current-$version" current
  ln -s "releases/$1.arch.env" ".images-$version";mv -Tf ".images-$version" current.images.env
}
old=$(mktemp secrets/.prior-XXXXXXXX)
cp "$envfile" "$old"
restore(){
  local rc=$?
  trap - EXIT
  if ((rc));then
    cp -p "$old" "$envfile"
    switch "$previous"
    compare up -d --no-deps --wait api worker caddy || echo 'ROLLBACK FAILURE'
    echo "rollback $previous"
  fi
  exit "$rc"
}
trap restore EXIT
social=""
if [[ -n ${IOA_SOCIAL_FILE:-} ]]; then
  unset IOA_{GITHUB,GOOGLE,DISCORD,TELEGRAM}_CLIENT_{ID,SECRET}
  social=$(python3 -B "$base/social_config.py" "$envfile" "$IOA_SOCIAL_FILE")
fi
if [[ -n ${IOA_LAUNCH_FILE:-} ]];then
 python3 - "$envfile" "$IOA_LAUNCH_FILE" <<'PY'
import sys, os, re
from pathlib import Path
env,patch=map(Path,sys.argv[1:])
assert patch.stat().st_mode&511==384
values=dict(line.split("=",1) for line in patch.read_text().splitlines())
assert set(values)=={"IOA_TURNSTILE_SITE_KEY","IOA_TURNSTILE_SECRET","IOA_INVITE_EMAILS","IOA_OPERATOR_NAME","IOA_SUPPORT_EMAIL"}
assert re.fullmatch(r"[\w.+-]+@[\w.-]+", values["IOA_INVITE_EMAILS"])
assert all(re.fullmatch(r"[\w.\-@+]+",v) for v in values.values())
out=[]
for l in env.read_text().splitlines():
 k,_,v=l.partition("=")
 if k not in values:out.append(l)
 elif v.strip() and values[k]!=v:raise ValueError("conflicting settings")
out.extend(f"{k}={v}" for k,v in values.items())
tmp=env.with_suffix(".next")
with tmp.open("x") as f:f.write("\n".join(out)+"\n")
tmp.replace(env)
PY
fi
if [[ -n ${IOA_ADD_INVITE_FILE:-} ]];then
  [[ "$expected" == invite ]]
  python3 - "$envfile" "$IOA_ADD_INVITE_FILE" <<'PYADD'
from pathlib import Path
import re,sys
env,invite=map(Path,sys.argv[1:])
if invite.is_symlink() or invite.stat().st_mode & 511 != 384:
    raise ValueError("private invitation file required")
address=invite.read_text().strip().lower()
if not re.fullmatch(r"[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]{2,}",address):
    raise ValueError("single address required")
lines=env.read_text().splitlines()
[index]=[n for n,line in enumerate(lines) if line.startswith("IOA_INVITE_EMAILS=")]
existing=lines[index].partition("=")[2]
if not re.fullmatch(r"[a-zA-Z0-9_.+@,-]*",existing):
    raise ValueError("unknown invite format")
lines[index]="IOA_INVITE_EMAILS="+",".join(dict.fromkeys([*filter(None,existing.split(",")),address]))
tmp=env.with_suffix(".next")
with tmp.open("x") as out:
    out.write("\n".join(lines)+"\n")
tmp.replace(env)
PYADD
fi
check_mode
switch "$version"
compare config --quiet
compare run --no-deps --rm -T migrate
compare exec -T postgres psql -U ioa -d ioa -X -q -v ON_ERROR_STOP=1 < current/permissions.sql
compare up -d --wait --no-deps api worker caddy
for attempt in {1..10}; do
 if python3 - "$expected" "$social" <<'PY'
import http.client,json,sys
def get(endpoint):
 c=http.client.HTTPConnection("127.0.0.1",18180,timeout=4)
 c.request("GET","/api/v1/"+endpoint, headers={"Host":"ioa.saop.cc"})
 r=c.getresponse()
 if r.status!=200:raise ValueError("health check")
 return json.loads(r.read())
s=get("status")
r=get("registration")
mode=sys.argv[1]
if any(r.get(name) is not True for name in sys.argv[2].split(",") if name):
 raise SystemExit(1)
if r["mode"]!=mode or type(r["paused"]) is not bool or r["open"] is not (mode=="public" and not r["paused"]):
 raise SystemExit(1)
if mode=="invite" and r["invitations"] is not (not r["paused"]):
 raise SystemExit(1)
if not (r["mailAvailable"] and r["siteKey"] and all(s[k] for k in ("identity","worker","mail"))):
 raise SystemExit(1)
PY
 then
 trap - EXIT
 echo "PASS $version ($pin), mode=$expected"
 exit 0
 fi
 sleep 3
done
exit 1
