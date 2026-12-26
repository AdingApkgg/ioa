import { describe, expect, it } from "vitest";
import { compareVersion } from "../../packages/auth/changes";
import { alerts } from "../../packages/auth/health";
import { allowedAdmin, developerPublisher } from "../../packages/auth/staff";
import { openApi } from "../../packages/sdk/contract";

describe("P5", () => {
  it("仅管理员可免申请，未获批的名称不会成为发布方", () => {
    expect(developerPublisher("admin")).toBe("iOA");
    expect(developerPublisher(null)).toBeNull();
    for (const status of ["pending", "rejected", "approved"]) {
      const profile = { status, publisher: "开发者主体" };
      const approved = status === "approved";
      expect(developerPublisher("admin", profile)).toBe(approved ? profile.publisher : "iOA");
      expect(developerPublisher(null, profile)).toBe(approved ? profile.publisher : null);
      for (const role of ["reviewer", "ops", "auditor"] as const)
        expect(developerPublisher(role, profile)).toBeNull();
    }
  });
  it("后台默认拒绝且职责分离", () => {
    for (const role of [null, "admin", "reviewer", "ops", "auditor"] as const) {
      expect(allowedAdmin(role, "POST", "new")).toBe(false);
      expect(allowedAdmin(role, "GET", "workspace")).toBe(role !== null);
      expect(allowedAdmin(role, "POST", "workspace")).toBe(false);
      expect(allowedAdmin(role, "GET", "reviews")).toBe(role === "admin" || role === "reviewer");
      expect(allowedAdmin(role, "POST", "moderate", "ban")).toBe(role === "admin");
      expect(allowedAdmin(role, "POST", "moderate", "retry")).toBe(
        role === "admin" || role === "ops",
      );
      expect(allowedAdmin(role, "POST", "moderate", "reset")).toBe(false);
      expect(allowedAdmin(role, "GET", "operations")).toBe(
        role === "admin" || role === "ops" || role === "auditor",
      );
    }
  });
  it("告警阈值和未知状态", () => {
    const good = { workerSeconds: 60, mail: 0, webhook: 0, memoryPercent: 84 };
    expect(alerts(good)).toEqual([]);
    expect(alerts({ ...good, workerSeconds: 61, memoryPercent: 85 })).toEqual(["worker", "memory"]);
    expect(alerts({ workerSeconds: null, mail: 1, webhook: 2, memoryPercent: null })).toEqual([
      "worker",
      "mail",
      "webhook",
      "unknown",
    ]);
  });
  it("对照同一应用与环境的配置，新增和移除权限分开", () => {
    const v = {
      kind: "web",
      callback: "/old",
      homepage: "/",
      privacy: "/privacy",
      purpose: "登录",
      scopes: ["openid", "profile"],
    };
    expect(compareVersion(v, { ...v, scopes: ["profile", "openid"] })).toEqual({
      fields: [],
      added: [],
      removed: [],
    });
    expect(
      compareVersion(v, {
        ...v,
        callback: "/new",
        purpose: "读取账号",
        scopes: ["openid", "account:read"],
      }),
    ).toEqual({ fields: ["callback", "purpose"], added: ["account:read"], removed: ["profile"] });
  });
  it("开放接口按令牌类型和权限标注，不包含管理接口", () => {
    const contract = openApi("https://id.example");
    expect(contract.security).toEqual([{ accessToken: [] }]);
    expect(Object.keys(contract.paths)).toHaveLength(5);
    for (const [path, entry] of Object.entries(contract.paths)) {
      expect(path.startsWith("/open/v1/")).toBe(true);
      const op = Object.values(entry)[0];
      expect(op?.["x-ioa-token"]).toBe(
        ["/open/v1/grant", "/open/v1/me"].includes(path) ? "user" : "machine",
      );
      expect(op?.responses["401"].headers["X-Request-Id"].required).toBe(true);
    }
  });
});
