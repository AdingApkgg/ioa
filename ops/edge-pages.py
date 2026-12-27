#!/usr/bin/env python3
"""从已验收的 iOA 镜像离线准备公开文件。只生成候选目录，不调用 Cloudflare。"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import shlex
import subprocess
import tarfile


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def read_pages(release, pin):
    manifest = (release / "SHA256SUMS").read_bytes()
    require(digest(manifest) == pin, "发布清单不匹配")
    sums = {path: checksum for checksum, path in
            (row.split("  ") for row in manifest.decode().splitlines())}

    def checked(name):
        data = (release / name).read_bytes()
        require(digest(data) == sums["./" + name], name + " 摘要不匹配")
        return data

    version = release.name
    require(re.fullmatch(r"rehearsal-[a-f0-9]{12}", version), "版本号不符")
    require("version=" + version in checked("release.info").decode().splitlines(), "版本不匹配")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(checked("images.tar.gz")), mode="r:gz") as archive:
        images = json.load(archive.extractfile("manifest.json"))
        for target in ("web", "api"):
            tag = f"ioa-{target}:{version}"
            [image] = [i for i in images if tag in (i.get("RepoTags") or [])]
            # 仅接受生产 Dockerfile 直接复制的文件，禁止解包、跟随链接或复制任意目录。
            for key in reversed(image["Layers"]):
                member = archive.getmember(key)
                if not member.isfile() or member.size > 4_000_000:
                    continue
                with tarfile.open(fileobj=io.BytesIO(archive.extractfile(member).read())) as layer:
                    for f in layer:
                        name = f.name.removeprefix("srv/")
                        if f.name != "srv/" + name or name in files:
                            continue
                        if target == "api":
                            if name != "login.html":
                                continue
                        elif name not in ("index.html", "icon.svg", "sky.svg") and not re.fullmatch(
                            r"assets/[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8}\.(?:js|css)", name
                        ):
                            continue
                        require(f.isfile() and 0 < f.size < 1_000_000, "非预期静态文件")
                        files[name] = layer.extractfile(f).read()
                if ("index.html" if target == "web" else "login.html") in files:
                    break
    require({"login.html", "index.html", "icon.svg", "sky.svg"} <= files.keys(), "缺少公开页面")
    return files, checked("Caddyfile.prod").decode()


def prepare(args):
    pages, caddy = read_pages(args.release, args.pin)
    require(digest(pages["index.html"]) == args.index, "首页与源站不一致")
    # 只传公开开关，不读取生产环境变量。最终内容必须与源站逐字节匹配。
    names = args.options.split()
    allowed = {"google", "github", "discord", "telegram", "challenge"}
    require(set(names) <= allowed, "未知入口")
    settings = {key: key in names for key in allowed - {"challenge"}}
    settings["siteKey"] = "enabled" if "challenge" in names else ""
    program = """
import { renderLoginPage } from "./apps/api/login-page.ts";
const {html, settings} = await Bun.stdin.json();
process.stdout.write(renderLoginPage(html, settings));
"""
    pages["login.html"] = subprocess.run(
        ["bun", "--no-env-file", "-e", program], cwd=Path(__file__).resolve().parents[1],
        input=json.dumps(dict(html=pages["login.html"].decode(), settings=settings)).encode(),
        stdout=subprocess.PIPE, timeout=10, check=True,
    ).stdout
    require(digest(pages["login.html"]) == args.login, "登录页与源站不一致")
    for page in ("index.html", "login.html"):
        refs = set(re.findall(r'/assets/([\w.-]+\.(?:js|css))', pages[page].decode()))
        require(refs and all("assets/" + name in pages for name in refs), "缺少页面资源")

    headers = ["/*", "  X-iOA-Edge: " + args.release.name]
    for key in ("Strict-Transport-Security", "Content-Security-Policy", "Referrer-Policy",
                "X-Content-Type-Options", "X-Frame-Options"):
        [line] = re.findall(r'^[ \t]*' + key + r' (.+)$', caddy, re.M)
        [value] = shlex.split(line)
        headers.append(f"  {key}: {value}")
    for path in ("/", "/login", "/index.html", "/login.html"):
        headers.extend([path, "  Cache-Control: no-store, no-transform"])
    headers.extend(["/assets/*", "  Cache-Control: public, max-age=31536000, immutable"])
    for path in ("/icon.svg", "/sky.svg"):
        headers.extend([path, "  Cache-Control: public, max-age=86400"])

    out = args.output
    out.mkdir(mode=0o700)
    (out / "public/assets").mkdir(parents=True)
    for name, data in pages.items():
        (out / "public" / name).write_bytes(data)
    (out / "public/_headers").write_text("\n".join(headers) + "\n")
    (out / "fallback.mjs").write_bytes(Path(__file__).with_name("edge-fallback.mjs").read_bytes())
    (out / "wrangler.json").write_text(json.dumps({
        "name": "ioa-public-pages", "compatibility_date": "2026-01-01",
        "workers_dev": False, "preview_urls": False, "main": "fallback.mjs",
        "observability": {"enabled": False},
        "assets": {"directory": "public", "html_handling": "auto-trailing-slash",
                   "not_found_handling": "none", "run_worker_first": False},
        "routes": ["https://ioa.saop.cc" + path for path in
                   ("/assets/*", "/icon.svg", "/sky.svg", "/", "/login")],
    }, indent=2) + "\n")
    (out / "SHA256SUMS").write_text("".join(
        f"{digest(f.read_bytes())}  {f.relative_to(out)}\n"
        for f in sorted(out.rglob("*")) if f.is_file()))
    print("PASS", args.release.name, len(pages), "public files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    parser.add_argument("output", type=Path)
    for option in ("pin", "index", "login", "options"):
        parser.add_argument("--" + option, required=True)
    prepare(parser.parse_args())
