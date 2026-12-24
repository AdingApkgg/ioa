import { describe, expect, it } from "vitest";
import { catalog, validLimit } from "../../packages/auth/catalog";
import { allowedAdmin } from "../../packages/auth/staff";
import { openApi } from "../../packages/sdk/contract";

describe("P6", () => {
  it("资源所需权限与令牌类型一致", () => {
    const paths = openApi("https://test.example").paths;
    for (const [path, entry] of Object.entries(paths)) {
      const op = Object.values(entry)[0];
      if (!op) throw Error(path);
      const set = op["x-ioa-token"] === "machine" ? catalog.machine : catalog.user;
      if (path.endsWith("/revoke")) expect(op["x-ioa-scope"]).toBeNull();
      else expect(set.some((s) => s.scope === op["x-ioa-scope"])).toBe(true);
    }
  });
  it("只接受整数配额或显式恢复默认", () => {
    for (const n of [1, 30, 90, 600, null]) expect(validLimit(n)).toBe(true);
    for (const n of [0, -1, 601, undefined, NaN, Infinity, 12.5, "42", false])
      expect(validLimit(n)).toBe(false);
  });
  it("只有管理员能改配额和结案，审核员可核查，其他角色不能看队列", () => {
    for (const role of [null, "reviewer", "admin", "ops", "auditor"] as const) {
      expect(allowedAdmin(role, "POST", "quotas")).toBe(role === "admin");
      expect(allowedAdmin(role, "GET", "reports")).toBe(role === "admin" || role === "reviewer");
      for (const action of ["dismiss", "pause", "investigate", "unrecognized"])
        expect(allowedAdmin(role, "POST", "reports", action)).toBe(
          (role === "admin" && action !== "unrecognized") ||
            (role === "reviewer" && action === "investigate"),
        );
    }
  });
});
