import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { parseTotpSetup, TotpSetup } from "./totp-setup";

const email = "reader+mobile@example.test";
const secret = "ABCDEFGHIJKL2345";
const uri = `otpauth://totp/iOA:reader%2Bmobile%40example.test?secret=${secret}&issuer=iOA`;

it("保留本账号的验证器配置，默认不将链接、密钥或二维码写入页面", () => {
  const setup = parseTotpSetup(uri, email);
  expect(setup).toEqual({ uri, secret });
  const html = renderToStaticMarkup(<TotpSetup setup={setup} />);
  expect(html).toContain("打开验证器");
  expect(html).toContain("复制密钥");
  expect(html).toContain("显示二维码");
  expect(html).not.toMatch(/otpauth:|data-secret|<path fill=|<img/);
  expect(html).not.toContain(secret);
});

it("拒绝异常协议、账号和密钥，错误信息不包含配置", () => {
  for (const bad of [
    null,
    uri.replace("otpauth:", "https:"),
    uri.replace("totp/", "hotp/"),
    uri.replace("reader", "other"),
    uri.replace("issuer=iOA", "issuer=other"),
    uri.replace(secret, ""),
    uri.replace(secret, "invalid!"),
    `${uri}&secret=${secret}`,
  ]) {
    expect(() => parseTotpSetup(bad, email)).toThrow(/^无法读取验证器配置，请重新设置。$/);
  }
});
