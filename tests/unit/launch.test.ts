import { expect, it } from "vitest";
import {
  disposable,
  gateResult,
  mailHtml,
  defaultPolicy as p,
  quotaHit,
  validPolicy,
} from "../../packages/auth/launch";
import { allowedAdmin } from "../../packages/auth/staff";

it("拒绝错站、错误动作、缺少成功状态的验证", () => {
  const good = { hostname: "ioa.example", action: "login", success: true };
  expect(gateResult(good, "login", good.hostname)).toBe(true);
  for (const v of [
    { ...good, action: "register" },
    { ...good, hostname: "other.example" },
    { ...good, success: 1 },
    null,
  ])
    expect(gateResult(v, "login", good.hostname)).toBe(false);
});
it("拒绝越权、越界配额和邮件页脚注入", () => {
  expect(validPolicy(p)).toBe(true);
  for (const x of [
    { daily: 5 },
    { hourly: 1.2 },
    { hourly: 201 },
    { daily: 501 },
    { footer: "<img>" },
    { version: -1 },
    { paused: "true" },
  ])
    expect(validPolicy({ ...p, ...x })).toBe(false);
  for (const role of ["ops", "reviewer", "auditor", null] as const)
    expect(allowedAdmin(role, "POST", "policy")).toBe(false);
  expect(allowedAdmin("admin", "POST", "policy")).toBe(true);
  expect(quotaHit(p, 30, 40)).toBe(true);
  expect(quotaHit(p, 20, 120)).toBe(true);
  expect(quotaHit(p, 29, 119)).toBe(false);
});
it("临时邮箱按完整域名过滤", () => {
  expect(disposable("u@A.mailinator.com")).toBe(true);
  expect(disposable("u@notmailinator.com")).toBe(false);
  expect(disposable("u@x.example", "x.example")).toBe(true);
});
it("HTML 转义并仅链接本站找回地址", () => {
  const html = mailHtml({
    subject: "<script>",
    text: "<img>\nhttps://ioa.saop.cc/recover#aaa\nhttps://bad.example/recover#123",
  });
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img>");
  expect(html).toContain('href="https://ioa.saop.cc/recover#aaa"');
  expect(html).not.toContain('href="https://bad');
});
