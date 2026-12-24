#!/bin/bash
set -Eeuo pipefail
umask 077
dir="$HOME/.config/systemd/user"
mkdir -p "$dir"
cd "$(dirname "$0")"
for task in "$@";do
 case "$task" in
 backup) schedule='OnCalendar=*-*-* 03:10:00';exec='/usr/bin/bash %h/.local/lib/ioa/backup.sh';;
 pull) schedule='OnCalendar=*-*-* 03:40:00';exec='/usr/bin/bash %h/.local/lib/ioa/pull.sh';;
 monitor) schedule=$'OnBootSec=120\nOnUnitActiveSec=5min'; exec='/usr/bin/python3 %h/.local/lib/ioa/monitor.py';;
 *) exit 2;;
 esac
 cat >"$dir/ioa-$task.service" <<UNIT
[Unit]
Description=iOA $task
[Service]
Type=oneshot
UMask=0077
TimeoutStartSec=25min
EnvironmentFile=-%h/.config/ioa/$task.env
ExecStart=$exec
UNIT
 cat >"$dir/ioa-$task.timer" <<UNIT
[Unit]
Description=iOA $task timer
[Timer]
$schedule
Persistent=true
[Install]
WantedBy=timers.target
UNIT
 systemctl --user daemon-reload
 systemctl --user enable --now "ioa-$task.timer"
done
