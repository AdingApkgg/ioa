"""独立于 Web 与任务队列的告警。连续三次失败才发信，稳定恢复后再通知一次。"""
from pathlib import Path
from datetime import datetime, timezone
import http.client, json, time, os, shutil, re, subprocess

HOME = Path.home()
STATE = HOME / ".local/state/ioa-vault/v1"
STATE_FILE = STATE / ".monitor.json"

def check():
    issues = []
    try:
        c = http.client.HTTPSConnection("ioa.saop.cc", timeout=10)
        c.request("GET", "/api/v1/status", headers={"Cache-Control":"no-cache"})
        response = c.getresponse()
        sample = json.loads(response.read(4096))
        if response.status != 200 or abs(time.time()-sample["at"]/1000)>180:
            raise ValueError("stale")
        issues += [title for key, title in (("identity","账号"),("mail","发信队列"),("worker","后台任务")) if sample.get(key) is not True]
    except Exception:
        issues.append("公网状态检查")
    try:
        name = (STATE / ".verified").read_text().strip()
        stamp = datetime.strptime(name[4:20], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
        if not -120 <= time.time()-stamp.timestamp() < 27*3600:
            raise ValueError("stale")
    except Exception:
        issues.append("离机备份")
    usage = shutil.disk_usage(HOME / "ioa")
    if usage.free < max(usage.total * .05, 8*1024**3):
        issues.append("磁盘空间")
    return issues

def advance(last, issues):
    unhealthy = bool(issues)
    count = 0 if last["alerted"] == unhealthy else last["count"] + 1
    changed = count >= (3 if unhealthy else 2)
    return {"alerted": unhealthy if changed else last["alerted"],"count":0 if changed else count},changed

def send(issues):
    addr = os.environ["IOA_ALERT_TO"]
    if not re.fullmatch(r"[\w.+-]+@[\w.-]+",addr):
        raise ValueError("invalid recipient")
    subject = "iOA 运行异常" if issues else "iOA 服务已恢复"
    text="请核查 " + "、".join(issues) + "。" if issues else "监控项已连续两次恢复正常。"
    # 监控脚本不读取生产凭据。由临时 worker 直接告警，不依赖数据库与队列。
    body=json.dumps({"to":[addr],"subject":subject,"text":text})
    code="""const body=JSON.parse(await Bun.stdin.text());
    const res=await fetch('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{
    'Authorization':'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json',
    'Idempotency-Key':'ioa-monitor-'+Math.floor(Date.now()/1800000)+'-'+encodeURIComponent(body.subject)},
    body:JSON.stringify({...body,from:process.env.SMTP_FROM})});
    if(!res.ok)process.exit(1)"""
    subprocess.run(["docker","compose","run","--rm","-T","--no-deps","worker","bun","-e",code],
        cwd=HOME/"ioa",input=body,text=True,check=True,timeout=60)

def main():
    os.umask(0o077)
    prev = json.loads(STATE_FILE.read_text()) if STATE_FILE.exists() else {"alerted":False,"count":0}
    issues=check()
    current,changed=advance(prev,issues)
    if changed:
        send(issues)
    temp=STATE_FILE.with_suffix(".tmp")
    temp.write_text(json.dumps(current))
    temp.replace(STATE_FILE)
    print("issues",len(issues),"changed",changed)
if __name__ == "__main__":
    main()
