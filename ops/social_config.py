"""只从私有文件为本次发布补充成对的外部登录凭据，不输出具体值。"""
from pathlib import Path
import os
import re
import stat
import sys
import tempfile

PROVIDERS = ("GITHUB", "GOOGLE", "DISCORD", "TELEGRAM")
KEYS = {f"IOA_{name}_CLIENT_{part}" for name in PROVIDERS for part in ("ID", "SECRET")}


def read_private(path):
    mode = path.lstat()
    if (not stat.S_ISREG(mode.st_mode) or stat.S_IMODE(mode.st_mode) != 0o600
            or mode.st_uid != os.getuid()):
        raise ValueError("expected an owner-only credentials file")
    return path.read_text().splitlines()


def additions(path):
    supplied = {}
    for line in read_private(path):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if not sep or key not in KEYS or key in supplied or not re.fullmatch(r"[A-Za-z0-9._~-]{0,512}",value):
            raise ValueError("unexpected or duplicate login setting")
        supplied[key] = value
    active = {}
    for name in PROVIDERS:
        key = f"IOA_{name}_CLIENT_"
        client, secret = (supplied.get(key + part, "") for part in ("ID", "SECRET"))
        if not client and not secret:
            continue
        if not client or not secret:
            raise ValueError(f"incomplete {name} credentials")
        if name in ("DISCORD", "TELEGRAM") and not re.fullmatch(r"[1-9][0-9]{1,19}",client):
            raise ValueError(f"expected numeric {name} client ID")
        if name == "GOOGLE" and not client.endswith(".apps.googleusercontent.com"):
            raise ValueError("expected a Google Web client ID")
        active[key + "ID"] = client
        active[key + "SECRET"] = secret
    if not active:
        raise ValueError("no login credentials supplied")
    return active


def merge(env, patch):
    incoming = additions(patch)
    keep, seen = [], set()
    for line in read_private(env):
        match = re.match(r"^\s*(?:export\s+)?(IOA_\w+_CLIENT_(?:ID|SECRET))\s*=", line)
        if not match or match[1] not in incoming:
            keep.append(line)
            continue
        key = match[1]
        if key in seen or line not in (key + "=", key + "=" + incoming[key]):
            raise ValueError("existing login settings conflict with the requested addition")
        seen.add(key)
    keep.extend(f"{k}={v}" for k, v in incoming.items())
    with tempfile.NamedTemporaryFile(mode="w", dir=env.parent, delete=False) as out:
        out.write("\n".join(keep) + "\n")
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, env)
    return [name.lower() for name in PROVIDERS if f"IOA_{name}_CLIENT_ID" in incoming]


if __name__ == "__main__":
    print(",".join(merge(*map(Path, sys.argv[1:]))))
