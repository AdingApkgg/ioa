"""独立于 Web 与任务队列的告警。连续三次失败才发信，稳定恢复后再通知一次。"""
from pathlib import Path
from datetime import datetime, timezone
import http.client, json, time, os, shutil, re, subprocess, sys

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

def counters(raw):
    requests = failed = limited = waiting = 0
    for line in raw.splitlines():
        if line.startswith("ioa_pool_waiting "):
            waiting = int(line.split()[-1])
        match = re.fullmatch(r'ioa_request_ms_count\{action="[a-z]+",status="(\d{3})"\} (\d+)', line)
        if match:
            status, n = map(int, match.groups())
            requests += n
            failed += n if status >= 500 else 0
            limited += n if status == 429 else 0
    if not requests:
        raise ValueError("missing samples")
    return dict(requests=requests, failed=failed, limited=limited, waiting=waiting)

def assess(prev, current):
    issues = ["数据库连接排队"] if current["waiting"] >= 3 else []
    if not prev or any(current[k] < prev[k] for k in ("requests","failed","limited")):
        return issues
    delta = current["requests"] - prev["requests"]
    if current["failed"] - prev["failed"] >= max(5, delta * .02):
        issues.append("接口错误率")
    if current["limited"] - prev["limited"] >= max(20, delta * .2):
        issues.append("请求限流")
    return issues

def sample():
    code="""const r=await fetch('http://127.0.0.1:3000/metrics',{signal:AbortSignal.timeout(5000)});
    if(!r.ok)process.exit(1);console.log(await r.text())"""
    output=subprocess.run(["docker","compose","exec","-T","api","bun","-e",code],
        cwd=HOME/"ioa",capture_output=True,text=True,check=True,timeout=15)
    return counters(output.stdout)

def send(issues, drill=""):

    addr = os.environ["IOA_ALERT_TO"]
    if not re.fullmatch(r"[\w.+-]+@[\w.-]+",addr):
        raise ValueError("invalid recipient")
    subject = "iOA 运行异常" if issues else "iOA 服务已恢复"
    text="请核查 " + "、".join(issues) + "。" if issues else "监控项已连续两次恢复正常。"
    if drill:
        subject="【演练】"+subject
        text="这是 iOA 监控演练，未影响真实服务，无需操作。"+text
    # 监控脚本不读取生产凭据。由临时 worker 直接告警，不依赖数据库与队列。
    body=json.dumps({"to":[addr],"subject":subject,"text":text})
    code="""const {body,key}=JSON.parse(await Bun.stdin.text());
    const res=await fetch('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{
    'Authorization':'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json',
    'Idempotency-Key':'ioa-monitor-'+(key||Math.floor(Date.now()/1800000))+'-'+encodeURIComponent(body.subject)},
    body:JSON.stringify({...body,from:process.env.SMTP_FROM})});
    if(!res.ok)process.exit(1)"""
    subprocess.run(["docker","compose","run","--rm","-T","--no-deps","worker","bun","-e",code],
        cwd=HOME/"ioa",input=json.dumps(dict(body=json.loads(body),key=drill)),text=True,check=True,timeout=60)

def exercise(run, deliver):
    if not re.fullmatch(r"[0-9a-f]{16}",run):
        raise ValueError("drill ID required")
    state={"alerted":False,"count":0}
    for issues in ([["模拟公网异常"]]*4 + [[]]*3):
        state,changed=advance(state,issues)
        if changed:
            deliver(issues, run)
            print("drill accepted", "failure" if issues else "recovery", flush=True)

def main():
    os.umask(0o077)
    if len(sys.argv)==3 and sys.argv[1]=="--drill":
        exercise(sys.argv[2], send)
        return
    if len(sys.argv)!=1:
        raise ValueError("unexpected arguments")
    prev = json.loads(STATE_FILE.read_text()) if STATE_FILE.exists() else {"alerted":False,"count":0}
    issues=check()
    metrics=None
    try:
        metrics=sample()
        issues.extend(assess(prev.get("metrics"), metrics))
    except Exception:
        issues.append("内部指标")
    current,changed=advance(prev,issues)
    current["metrics"]=metrics
    if changed:
        send(issues)
    temp=STATE_FILE.with_suffix(".tmp")
    temp.write_text(json.dumps(current))
    temp.replace(STATE_FILE)
    print("issues",len(issues),"changed",changed)
if __name__ == "__main__":
    main()
