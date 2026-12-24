// 入口仅用于 AhaSend。原始签名随正文提交给 iOA，再由源站校验账号并去重。
const path = "/api/mail/events/ahasend";
// 服务绑定仅指向现有 Tunnel 的 Caddy 回环端口，Host 仍是 ioa.saop.cc。
// 严禁退回公网 fetch，公网会再次对服务商请求发起浏览器挑战。
const upstream = `http://ioa.saop.cc${path}`;
const limit = 1024 * 1024;
const encoder = new TextEncoder();

function response(status) {
  return new Response(status === 200 ? "ok" : null, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

async function readBytes(body, maxBytes) {
  if (!body) return null;
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function verified(secret, id, ts, signatures, bytes) {
  // AhaSend 使用含 aha-whsec- 前缀的原始 UTF-8 字节。
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const prefix = encoder.encode(`${id}.${ts}.`);
  const input = new Uint8Array(prefix.length + bytes.length);
  input.set(prefix);
  input.set(bytes, prefix.length);
  for (const part of signatures.split(" ")) {
    if (!/^v1,[a-zA-Z0-9+/]{43}=$/.test(part)) continue;
    const mac = Uint8Array.from(atob(part.slice(3)), (c) => c.charCodeAt(0));
    if (await crypto.subtle.verify("HMAC", key, mac, input)) return true;
  }
  return false;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.pathname !== path || url.search) return response(404);
    if (request.method !== "POST") return response(405);
    const h = request.headers;
    if (h.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return response(415);
    }
    if (Number(h.get("content-length")) > limit) return response(413);
    const secret = env.AHASEND_WEBHOOK_SECRET;
    if (!secret?.startsWith("aha-whsec-") || secret.length < 24) return response(503);
    if (!env.IOA_CADDY) return response(503);
    const id = h.get("webhook-id");
    const ts = h.get("webhook-timestamp");
    const sig = h.get("webhook-signature");
    if (
      !id ||
      id.length > 256 ||
      !ts ||
      !/^\d{10}$/.test(ts) ||
      Math.abs(Date.now() / 1000 - Number(ts)) > 300 ||
      !sig ||
      sig.length > 1024
    ) {
      return response(401);
    }
    try {
      const bytes = await readBytes(request.body, limit);
      if (!bytes) return response(413);
      if (!(await verified(secret, id, ts, sig, bytes))) return response(401);
      const result = await env.IOA_CADDY.fetch(upstream, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": id,
          "webhook-timestamp": ts,
          "webhook-signature": sig,
        },
        body: bytes,
        redirect: "manual",
        signal: AbortSignal.timeout(4000),
      });
      // 挑战页和跳转都不能当作确认，否则服务商会停止重试。
      if (result.status !== 200) return response(502);
      const ack = await readBytes(result.body, 2);
      return response(ack?.length === 2 && ack[0] === 111 && ack[1] === 107 ? 200 : 502);
    } catch {
      return response(502);
    }
  },
};
