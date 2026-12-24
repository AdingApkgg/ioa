import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { validAppIcon } from "./app-icons";
import { allowedScopes, machineScopes } from "./policy";

export class Problem extends Error {
  constructor(
    message: string,
    public status: 400 | 401 | 403 | 404 | 409 | 429 | 503 = 400,
  ) {
    super(message);
  }
}
export function field(value: unknown, max = 100) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > max ||
    /[\p{Cc}\p{Cf}]/u.test(value)
  )
    throw new Problem("invalid_input");
  return value.trim();
}
export function email(value: unknown) {
  const address = field(value, 254).toLowerCase();
  if (
    !/^[a-z0-9_+.-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(address) ||
    address.includes("..") ||
    address.startsWith(".") ||
    address.includes(".@")
  )
    throw new Problem("invalid_email");
  return address;
}
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const proof = (appId: string, host: string) => `ioa-${hash(`${appId}|${host}`)}`;
export function configuration(body: Record<string, unknown>, demo: string) {
  const { environment, kind, scopes, icon = "blocks" } = body;
  if (!validAppIcon(icon)) throw new Problem("invalid_icon");
  if (environment !== "test" && environment !== "production")
    throw new Problem("invalid_environment");
  if (
    kind !== "web" &&
    kind !== "public" &&
    kind !== "native" &&
    kind !== "device" &&
    kind !== "machine"
  )
    throw new Problem("invalid_client");
  const permitted: readonly string[] = kind === "machine" ? machineScopes : allowedScopes;
  if (
    !Array.isArray(scopes) ||
    !scopes.length ||
    (kind !== "machine" && !scopes.includes("openid")) ||
    (kind === "device" && scopes.includes("offline_access")) ||
    scopes.some((s) => !permitted.includes(s)) ||
    scopes.length !== new Set(scopes).size
  )
    throw new Problem("invalid_scope");
  const url = (value: unknown, callback = false) => {
    const raw = field(value, 512);
    if (!URL.canParse(raw)) throw new Problem("invalid_url");
    const u = new URL(raw);
    const loopback =
      !!demo &&
      u.origin === demo &&
      (!callback ||
        (kind === "web" &&
          u.pathname === "/api/auth/ioa/callback" &&
          process.env.IOA_P3_PEER === "1") ||
        ((kind === "public" || kind === "native") && u.pathname === `/${environment}/callback`));
    const web =
      u.protocol === "https:" &&
      !u.port &&
      !isIP(u.hostname) &&
      /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(u.hostname);
    if (
      (!web && !loopback) ||
      u.username ||
      u.password ||
      /[?#*\\]/.test(raw) ||
      (u.href !== raw && u.origin !== raw)
    )
      throw new Problem("invalid_url");
    return u.href;
  };
  const homepage = url(body.homepage);
  const callback = kind === "machine" || kind === "device" ? homepage : url(body.callback, true);
  const privacy = url(body.privacy);
  if ([homepage, privacy].some((v) => new URL(v).origin !== new URL(callback).origin))
    throw new Problem("origin_mismatch");
  return {
    environment,
    kind,
    callback,
    homepage,
    privacy,
    icon,
    purpose: field(body.purpose, 250),
    scopes: permitted.filter((s) => scopes.includes(s)),
  } as const;
}

export function validRequest(
  params: URLSearchParams,
  config: { callback: string; scopes: string[] },
  resource: string,
) {
  const scopes = params.get("scope")?.split(" ") ?? [];
  return (
    [
      "client_id",
      "redirect_uri",
      "response_type",
      "resource",
      "scope",
      "code_challenge",
      "code_challenge_method",
    ].every((k) => params.getAll(k).length === 1) &&
    params.get("redirect_uri") === config.callback &&
    params.get("response_type") === "code" &&
    params.get("resource") === resource &&
    params.get("code_challenge_method") === "S256" &&
    /^[A-Za-z0-9_-]{43}$/.test(params.get("code_challenge") ?? "") &&
    !["claims", "request", "request_uri"].some((k) => params.has(k)) &&
    scopes.includes("openid") &&
    scopes.every((s) => config.scopes.includes(s)) &&
    new Set(scopes).size === scopes.length
  );
}
