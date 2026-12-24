import type { AppIcon } from "./app-icons";

type Config = {
  icon?: AppIcon;
  kind: string;
  callback: string;
  homepage: string;
  privacy: string;
  purpose: string;
  scopes: string[];
};
export const changeLabels = {
  icon: "应用图标",
  kind: "客户端类型",
  callback: "回调地址",
  homepage: "主页",
  privacy: "隐私政策",
  purpose: "权限用途",
};
export function compareVersion(base: Config, next: Config) {
  const keys = Object.keys(changeLabels) as (keyof typeof changeLabels)[];
  return {
    fields: keys.filter((k) =>
      k === "icon" ? (base.icon ?? "blocks") !== (next.icon ?? "blocks") : base[k] !== next[k],
    ),
    added: next.scopes.filter((s) => !base.scopes.includes(s)),
    removed: base.scopes.filter((s) => !next.scopes.includes(s)),
  };
}
