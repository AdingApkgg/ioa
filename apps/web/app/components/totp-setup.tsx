import { Copy, QrCode, Smartphone } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "./ui/button";

const QRCodeSVG = lazy(async () => ({ default: (await import("qrcode.react")).QRCodeSVG }));

export function parseTotpSetup(uri: unknown, email: string) {
  const invalid = new Error("无法读取验证器配置，请重新设置。");
  if (typeof uri !== "string" || !uri.startsWith("otpauth://totp/") || !URL.canParse(uri)) {
    throw invalid;
  }
  const url = new URL(uri);
  const [secret, extra] = url.searchParams.getAll("secret");
  if (
    url.pathname !== `/iOA:${encodeURIComponent(email)}` ||
    url.searchParams.get("issuer") !== "iOA" ||
    url.hash ||
    !secret ||
    extra !== undefined ||
    !/^[A-Z2-7]+$/.test(secret)
  ) {
    throw invalid;
  }
  return { uri, secret };
}

export function TotpSetup({ setup }: { setup: ReturnType<typeof parseTotpSetup> }) {
  const [panel, setPanel] = useState<"qr" | "key" | null>(null);
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(setup.secret);
      setMessage("密钥已复制。粘贴到验证器后，请清空剪贴板。");
    } catch {
      setPanel("key");
      setMessage("无法自动复制，请长按或选中下方密钥复制。");
    }
  }
  return (
    <div className="totp-setup">
      <strong>1. 将 iOA 添加到身份验证器</strong>
      <Button
        type="button"
        onClick={() => {
          setPanel(null);
          setMessage("如果没有跳转，请复制密钥，在验证器中手动添加。");
          window.location.assign(setup.uri);
        }}
      >
        <Smartphone />
        打开验证器
      </Button>
      <div className="totp-options">
        <Button type="button" variant="outline" onClick={copy}>
          <Copy />
          复制密钥
        </Button>
        <Button
          type="button"
          variant="outline"
          aria-expanded={panel === "qr"}
          onClick={() => {
            setMessage("");
            setPanel(panel === "qr" ? null : "qr");
          }}
        >
          <QrCode />
          {panel === "qr" ? "隐藏二维码" : "显示二维码"}
        </Button>
      </div>
      <p role="status">{message || "只用你信任的验证器打开。请勿分享密钥或二维码。"}</p>
      {panel === "qr" && (
        <div className="totp-qr">
          <Suspense fallback={<p role="status">正在加载二维码…</p>}>
            <QRCodeSVG
              value={setup.uri}
              size={224}
              level="M"
              marginSize={4}
              title="iOA 两步验证二维码"
            />
          </Suspense>
          <p>用另一台设备上的验证器扫码。二维码仅在本机生成。</p>
        </div>
      )}
      <button
        type="button"
        className="sub-link"
        aria-expanded={panel === "key"}
        onClick={() => {
          setMessage("");
          setPanel(panel === "key" ? null : "key");
        }}
      >
        {panel === "key" ? "隐藏密钥" : "手动输入，显示密钥"}
      </button>
      {panel === "key" && (
        <div className="notice">
          账号填登录邮箱，类型选「基于时间」。
          <code data-secret="totp">{setup.secret}</code>
        </div>
      )}
      <strong>2. 回到这里，输入验证器的 6 位动态码</strong>
    </div>
  );
}
