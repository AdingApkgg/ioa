"""仅处理专用目录内结构完整、摘要匹配且已完成同步的 iOA 密文集。"""
from datetime import datetime, timezone
from pathlib import Path
import hashlib, re, sys, os

ROOT = Path.home() / ".local/state/ioa-vault/v1"
PATTERN = re.compile(r"ioa-(\d{8}T\d{6}Z)-[A-Za-z0-9]{8}")
PAYLOADS = ("db.gpg", "secrets.gpg")

def validate(p):
    if (p.parent != ROOT or not PATTERN.fullmatch(p.name) or p.is_symlink()
            or {x.name for x in p.iterdir()} != {*PAYLOADS, "SHA256SUMS"}
            or any(x.is_symlink() or not x.is_file() or not x.stat().st_size for x in p.iterdir())):
        raise ValueError("unexpected backup format")
    expected = ""
    for f in PAYLOADS:
        digest = hashlib.sha256()
        with (p / f).open("rb") as src:
            for block in iter(lambda: src.read(1048576), b""):
                digest.update(block)
        expected += f"{digest.hexdigest()}  ./{f}\n"
    if (p / "SHA256SUMS").read_text() != expected:
        raise ValueError("backup verification failed")

def retained(names):
    keep = set()
    for fmt, count in (("%Y%m%d", 7), ("%G%V", 4), ("%Y%m", 3)):
        seen = set()
        for name in sorted(names, reverse=True):
            group = datetime.strptime(name[4:20], "%Y%m%dT%H%M%SZ").strftime(fmt)
            if group not in seen:
                keep.add(name)
                seen.add(group)
                if len(seen) == count:
                    break
    return keep

def main(mode, name):
    os.umask(0o077)
    if ROOT.is_symlink() or not PATTERN.fullmatch(name):
        raise ValueError("invalid name")
    validate(ROOT/name)
    if mode == "verify":
        return
    if mode != "rotate":
        raise ValueError("invalid operation")
    names = [p.name for p in ROOT.iterdir() if PATTERN.fullmatch(p.name) and (p / "SHA256SUMS").is_file()]
    if name != max(names):
        raise ValueError("not latest backup")
    # 不足七个不同日期时保留所有副本。异常文件只报错，不跟随链接。
    if len({x[4:12] for x in names}) >= 7:
        for n in names:
            validate(ROOT/n)
        for n in set(names) - retained(names):
            for f in (*PAYLOADS, "SHA256SUMS"):
                (ROOT/n/f).unlink()
            (ROOT/n).rmdir()
    (ROOT / ".verified").write_text(name+"\n")
    print("verified", name, datetime.now(timezone.utc).isoformat())
if __name__ == "__main__":
    main(*sys.argv[1:])
