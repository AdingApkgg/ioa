import { formEndpoint, prepareHome, readInitial } from "./app/lib/initial";
import { preloadChallenge } from "./app/lib/login-options";

// 构建时内联在页面头部。只在白名单页面预取固定的同源接口，不转发查询参数或片段。
declare const IOA_MODULES: Record<string, string[]>;
declare const IOA_PRODUCTION: boolean;

const path = location.pathname.replace(/\/$/, "") || "/";
const workspace = ["/account", "/security", "/developer", "/admin"].includes(path);
const form = ["/login", "/register", "/recover"].includes(path);
const key = /^\/info\/[^/]+$/.test(path) ? "/info/:topic" : path;
function hint(rel: string, href: string, low = false) {
  const link = document.createElement("link");
  link.rel = rel;
  link.href = href;
  if (rel === "preload") link.as = "style";
  if (low) link.fetchPriority = "low";
  document.head.append(link);
}
const modules = IOA_MODULES;
const hinted = new Set<string>();
function preload(route: string, low: boolean) {
  if (!Object.hasOwn(modules, route)) return;
  for (const url of modules[route] ?? []) {
    if (hinted.has(url)) continue;
    hinted.add(url);
    hint(url.endsWith(".css") ? "preload" : "modulepreload", url, low);
  }
}
if (!document.querySelector('meta[name="ioa-login"]')) preload(key, false);
// 只接受构建清单中的路由名，不接受外部 URL。后续导航也复用当前文档的模块表。
window.__ioaPreload = (route) => preload(route, true);
if (path === "/" && !location.search && !location.hash)
  window.addEventListener("load", prepareHome, { once: true });
if (form && IOA_PRODUCTION) hint("preconnect", "https://challenges.cloudflare.com");
if (path === "/login" && IOA_PRODUCTION && !location.search) preloadChallenge();

const pending = new Map<string, Promise<Response>>();
function start(url: string) {
  const request = readInitial(url);
  // 水合前就可能失败。保留原始拒绝供页面显示重试，不自动补发。
  void request.catch(() => {});
  pending.set(url, request);
}
if (workspace) start(`/api/v1/workspace${path}`);
if (form) start(formEndpoint(path));
if (path === "/" || path === "/device" || (path === "/login" && !location.search))
  start("/api/auth/get-session");

if (pending.size) {
  const entry = location.href;
  const timer = setTimeout(clear, 15000);
  function clear() {
    pending.clear();
    delete window.__ioaTake;
    clearTimeout(timer);
    window.removeEventListener("pagehide", clear);
    document.removeEventListener("visibilitychange", clear);
  }
  window.addEventListener("pagehide", clear);
  document.addEventListener("visibilitychange", clear);
  window.__ioaTake = (url) => {
    const value = entry === location.href ? pending.get(url) : undefined;
    pending.delete(url);
    if (!pending.size || entry !== location.href) clear();
    return value;
  };
}
