#!/usr/bin/env python3
"""只在断网的 Linux 网络命名空间中运行。使用临时 CA 和模拟源站。"""
import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time


def check(ok, message):
    if not ok:
        raise SystemExit(message)


class Origin(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.received.append((self.command, self.path, self.headers))
        self.send_response(200)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b"origin")

    do_POST = do_GET


def verify(caddy, root, tmp):
    config = (root / "Caddyfile").read_text()
    env = dict(os.environ, HOME=str(tmp), XDG_DATA_HOME=str(tmp), XDG_CONFIG_HOME=str(tmp))
    test = tmp / "Caddyfile"
    test.write_text(config.replace("admin off", """admin off
    auto_https disable_redirects
    skip_install_trust""").replace("ioa.saop.cc {", """https://ioa.saop.cc:18443 {
    bind 127.0.0.1
    tls internal"""))
    ca = tmp / "caddy/pki/authorities/local/root.crt"
    subprocess.run([caddy, "validate", "--config", "Caddyfile"], check=True, env=env,
                   cwd=root, timeout=10)
    with ThreadingHTTPServer(("127.0.0.1", 18180), Origin) as server:
        server.received = []
        threading.Thread(target=server.serve_forever, daemon=True).start()
        gateway = subprocess.Popen([caddy, "run", "--config", str(test)], cwd=root, env=env)
        try:
            for _ in range(100):
                if ca.is_file() or gateway.poll() is not None:
                    break
                time.sleep(.05)
            check(ca.is_file(), "未加载本次隔离证书")

            def request(path, *opts):
                result = subprocess.run([
                    "curl", "-q", "--silent", "--show-error", "--fail", "--noproxy", "*",
                    "--cacert", str(ca), "--resolve", "ioa.saop.cc:18443:127.0.0.1",
                    "--max-time", "4", "-D", str(tmp / "headers"),
                    "-H", "Cookie: session=fixture", "-H", "CF-Connecting-IP: 192.0.2.7",
                    "-H", "X-Ioa-Peer: 192.0.2.8", *opts, "https://ioa.saop.cc:18443" + path,
                ], check=True, stdout=subprocess.PIPE, timeout=6)
                return (tmp / "headers").read_text().lower(), result.stdout

            for path, name in (("/", "index.html"), ("/login", "login.html")):
                doc = root / "public" / name
                for encoding in ("br", "gzip", "identity"):
                    headers, body = request(path, "-H", "Accept-Encoding: " + encoding)
                    check("cache-control: no-store, no-transform" in headers, "页面缓存策略错误")
                    check("content-security-policy:" in headers and "set-cookie:" not in headers,
                          "安全响应头错误")
                    if encoding != "identity":
                        check("content-encoding: " + encoding in headers, "未使用预压缩文件")
                    if encoding == "br":
                        check(body == Path(str(doc) + ".br").read_bytes(), "Brotli 内容错误")
                    else:
                        check((gzip.decompress(body) if encoding == "gzip" else body)
                              == doc.read_bytes(), "页面内容不匹配")
            head, _ = request("/login", "--head")
            check("no-store" in head, "HEAD 缓存策略错误")
            for f in (root / "public").rglob("*"):
                if f.suffix in (".js", ".css", ".svg"):
                    headers, body = request("/" + f.relative_to(root / "public").as_posix())
                    check(body == f.read_bytes(), "资源不匹配")
                    check("max-age=" in headers and ("immutable" in headers) == (f.suffix != ".svg"),
                          "资源缓存策略错误")
            check(not server.received, "公开路径意外回源")
            for path in ("/login?prompt=login", "/?q=test", "/login/", "/login.html",
                         "/assets/missing.js", "/account", "/api/auth/get-session",
                         "/api/auth/callback/github?code=fixture", "/.well-known/test", "/open/v1/me"):
                _, body = request(path)
                check(body == b"origin" and server.received[-1][1] == path, "动态请求未原样回源")
            request("/login", "-X", "POST")
            check(server.received[-1][:2] == ("POST", "/login"), "POST 路由错误")
            for _, _, h in server.received:
                check(h["Host"] == "ioa.saop.cc" and h["Cookie"] == "session=fixture", "源站请求错误")
                check(h.get_all("CF-Connecting-IP") == ["127.0.0.1"] and not h["X-Ioa-Peer"],
                      "客户端 IP 未按连接覆盖")
            print("PASS 本地 TLS、静态零回源、预压缩、动态请求、来源地址")
        finally:
            gateway.terminate()
            gateway.wait(timeout=8)
            server.shutdown()


if __name__ == "__main__":
    check({name for _, name in socket.if_nameindex()} == {"lo"}, "需要仅有 lo 的隔离环境")
    with tempfile.TemporaryDirectory() as tmp:
        verify(str(Path(sys.argv[1]).resolve(strict=True)), Path(sys.argv[2]).resolve(strict=True),
               Path(tmp))
