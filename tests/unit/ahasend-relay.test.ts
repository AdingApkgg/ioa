import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Relay = {
  fetch(
    request: Request,
    env: { AHASEND_WEBHOOK_SECRET?: string; IOA_CADDY?: { fetch: typeof upstream } },
  ): Promise<Response>;
};
const modulePath = "../../deploy/ahasend-relay.mjs";
const { default: relay }: { default: Relay } = await import(modulePath);

const path = "/api/mail/events/ahasend";
const entry = `https://ioa-ahasend.example.workers.dev${path}`;
const upstream = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
const env = {
  AHASEND_WEBHOOK_SECRET: "aha-whsec-test-only-0123456789abcdef0123456789abcdef",
  IOA_CADDY: { fetch: upstream },
};
const raw = '{ "type": "message.delivered", "data": { "subject": "测试" } }\n';
const id = "e3238ab7-8109-4d46-995c-08883af98108";

function signed(body = raw, offset = 0, key = env.AHASEND_WEBHOOK_SECRET) {
  const ts = Math.floor(Date.now() / 1000) + offset;
  const signature = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  return new Headers({
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": String(ts),
    "webhook-signature": `v1,${signature}`,
  });
}

function post(body = raw, headers = signed(body), url = entry) {
  return new Request(url, { method: "POST", body, headers });
}

const publicFetch = vi.fn();
beforeEach(() => {
  upstream.mockReset().mockImplementation(async () => new Response("ok"));
  vi.stubGlobal("fetch", publicFetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(publicFetch).not.toHaveBeenCalled();
});

describe("AhaSend 独立验签入口", () => {
  it("多签名中有一条有效时，原样转发正文和签名头，固定上游且不跟随跳转", async () => {
    const headers = signed();
    const wrong = signed(raw, 0, "wrong").get("webhook-signature");
    headers.set("webhook-signature", `${wrong} ${headers.get("webhook-signature")}`);
    headers.set("cookie", "test=private");
    headers.set("authorization", "Bearer test-only");
    headers.set("x-forwarded-host", "other.example.test");
    const response = await relay.fetch(post(raw, headers), env);
    expect(response.ok).toBe(true);
    expect(upstream).toHaveBeenCalledTimes(1);
    const [call] = upstream.mock.calls;
    if (!call) throw new Error("未转发");
    const sent = new Request(...call);
    expect(sent.url).toBe(`http://ioa.saop.cc${path}`);
    expect(sent.method).toBe("POST");
    expect(sent.redirect).not.toBe("follow");
    expect(await sent.text()).toBe(raw);
    for (const name of ["webhook-id", "webhook-timestamp", "webhook-signature"]) {
      expect(sent.headers.get(name)).toBe(headers.get(name));
    }
    for (const name of ["cookie", "authorization", "x-forwarded-host"]) {
      expect(sent.headers.has(name)).toBe(false);
    }
  });

  it("服务绑定缺失时拒绝回调，不回退到公网", async () => {
    const secrets = { AHASEND_WEBHOOK_SECRET: env.AHASEND_WEBHOOK_SECRET };
    expect((await relay.fetch(post(), secrets)).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("拒绝篡改、截短密钥签名、过期和未来时间，缺少密钥时停止转发", async () => {
    const changedId = signed();
    changedId.set("webhook-id", crypto.randomUUID());
    for (const request of [
      post(raw.trim(), signed()),
      post(raw, changedId),
      post(raw, signed(raw, 0, env.AHASEND_WEBHOOK_SECRET.slice(10))),
      post(raw, signed(raw, -310)),
      post(raw, signed(raw, 310)),
    ]) {
      expect((await relay.fetch(request, env)).ok).toBe(false);
    }
    expect((await relay.fetch(post(), {})).ok).toBe(false);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("仅允许固定 HTTPS 路径的 JSON POST，按字节限制正文大小", async () => {
    const plain = signed();
    plain.set("content-type", "text/plain");
    const unsigned = signed();
    unsigned.delete("webhook-signature");
    for (const request of [
      new Request(entry, { headers: signed("") }),
      post(raw, signed(), entry.replace("https:", "http:")),
      post(raw, signed(), `${entry}/other`),
      post(raw, signed(), `${entry}?url=https://example.test`),
      post(raw, plain),
      post(raw, unsigned),
      post(JSON.stringify({ value: "测".repeat(350_000) })),
    ]) {
      expect((await relay.fetch(request, env)).ok).toBe(false);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("仅在源站明确确认时返回成功，超时、重定向和挑战页都留给服务商重试", async () => {
    for (const response of [
      new Response("ok", { status: 202 }),
      new Response("ok", { status: 503 }),
      Response.redirect("https://example.test/", 307),
      new Response("<html>challenge</html>"),
    ]) {
      upstream.mockResolvedValueOnce(response);
      expect((await relay.fetch(post(), env)).ok).toBe(false);
    }
    upstream.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
    expect((await relay.fetch(post(), env)).ok).toBe(false);
    expect(upstream).toHaveBeenCalledTimes(5);
  });
});
