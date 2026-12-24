import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Button } from "./button";
import { Input } from "./input";

it("登录按钮透传类型和忙碌状态", () => {
  const html = renderToStaticMarkup(
    <Button type="submit" disabled>
      登录并继续
    </Button>,
  );
  expect(html).toContain('type="submit"');
  expect(html).toContain("disabled");
  expect(html).toContain("登录并继续");
});
it("密码框保留无障碍标签和自动填充语义", () => {
  const html = renderToStaticMarkup(
    <Input aria-label="密码" type="password" autoComplete="current-password" />,
  );
  expect(html).toContain('type="password"');
  expect(html).toContain("current-password");
  expect(html).toContain('aria-label="密码"');
});
