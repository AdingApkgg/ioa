declare global {
  interface Window {
    __ioaTake?: (url: string) => Promise<Response> | undefined;
    __ioaPreload?: (route: string) => void;
  }
}

const forms = new Set(["/login", "/recover", "/register"]);
const pages = new Set([
  "/",
  ...forms,
  "/status",
  "/docs",
  "/info/privacy",
  "/info/terms",
  "/info/changelog",
]);
const flags = "/api/v1/registration";
const login = "/api/v1/login-options";
export function formEndpoint(path: string) {
  return path === "/login" ? login : flags;
}

// 预取项的存活时间和网络时限相互独立，接手后仍可中止响应体读取。
export function readInitial(url: string, preview?: AbortSignal) {
  const deadline = AbortSignal.timeout(url.startsWith("/api/v1/workspace/") ? 15000 : 6500);
  return fetch(url, {
    cache: "no-store",
    signal: preview ? AbortSignal.any([preview, deadline]) : deadline,
    ...(preview
      ? ({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" } as const)
      : {}),
  });
}
const homeLinks = ["/login", "/docs"];
const neighbors = new Map([
  ["/", [...homeLinks, "/info/:topic"]],
  ["/login", ["/recover", "/register"]],
  ["/register", ["/login"]],
  ["/recover", ["/login"]],
  ["/docs", ["/info/:topic"]],
]);
let preview:
  | {
      to: string;
      until: number;
      promise: Promise<Response>;
      timer: number;
      controller: AbortController;
    }
  | undefined;

function discard() {
  if (!preview) return;
  clearTimeout(preview.timer);
  preview.controller.abort();
  preview = undefined;
}

function allowed() {
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  return (
    document.visibilityState === "visible" &&
    !connection?.saveData &&
    !connection?.effectiveType?.endsWith("2g")
  );
}

// 首页要等待会话才能显示入口。在此期间只加载静态模块，不访问目标页接口。
export function prepareHome() {
  if (location.pathname !== "/" || location.search || location.hash || !allowed()) return;
  for (const route of homeLinks) window.__ioaPreload?.(route);
}

// 已点击登录时让账号中心的静态模块与本人验证并行。资料仍等登录成功后读取。
export function prepareWorkspace() {
  if (!location.search && allowed())
    window.__ioaPreload?.(location.hash === "#admin" ? "/admin" : "/account");
}

// 只有访客主动靠近表单入口才提前读取公开配置。绝不提前检查会话或访问工作区。
function prepare(to: string) {
  if (!allowed()) return;
  window.__ioaPreload?.(to.startsWith("/info/") ? "/info/:topic" : to);
  if (!forms.has(to) || (preview?.to === to && preview.until > performance.now())) return;
  discard();
  const controller = new AbortController();
  const promise = readInitial(formEndpoint(to), controller.signal);
  // 未进入页面时可以直接丢弃，接手后保留原请求的错误和时限。
  void promise.catch(() => {});
  preview = {
    to,
    until: performance.now() + 5000,
    timer: window.setTimeout(discard, 5000),
    controller,
    promise,
  };
}

export function preparePublicLinks(path: string) {
  if (!pages.has(path)) return;
  // 手机没有悬停。先低优先级加载相邻入口的静态脚本，接口仍等用户表明意图。
  const idle = window.setTimeout(() => {
    if (!allowed()) return;
    for (const route of neighbors.get(path) ?? []) window.__ioaPreload?.(route);
  }, 300);
  let hover: number | undefined;
  function intent(event: Event) {
    const a = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!(a instanceof HTMLAnchorElement) || a.target || a.hasAttribute("download")) return;
    if (
      event instanceof MouseEvent &&
      (event.button > 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
    )
      return;
    const to = a.getAttribute("href");
    if (!to || !pages.has(to) || to === path || a.origin !== location.origin) return;
    clearTimeout(hover);
    if (event.type === "pointerover") {
      hover = window.setTimeout(() => {
        if (a.matches(":hover")) prepare(to);
      }, 65);
    } else prepare(to);
  }
  const controller = new AbortController();
  const opts = { signal: controller.signal };
  for (const name of ["pointerover", "focusin", "pointerdown"])
    document.addEventListener(name, intent, opts);
  document.addEventListener("visibilitychange", discard, opts);
  window.addEventListener("pagehide", discard, opts);
  window.addEventListener("popstate", discard, opts);
  return () => {
    clearTimeout(hover);
    clearTimeout(idle);
    controller.abort();
    // 表单在挂载后才读取配置。保留本次跳转的请求，供新页面一次性接手。
    if (preview?.to !== location.pathname || location.search || location.hash) discard();
  };
}

// 首屏请求和下一页的公开配置都只能消费一次。重新验证必须回源。
export async function initialGet(url: string) {
  const pending = window.__ioaTake?.(url);
  if ((url === login || url === flags) && preview) {
    if (
      !pending &&
      url === formEndpoint(preview.to) &&
      !location.search &&
      !location.hash &&
      location.pathname === preview.to &&
      preview.until > performance.now() &&
      allowed()
    ) {
      const request = preview.promise;
      clearTimeout(preview.timer);
      preview = undefined;
      return request;
    } else discard();
  }
  return pending ?? readInitial(url);
}
