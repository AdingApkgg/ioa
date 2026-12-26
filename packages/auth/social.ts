// 登录入口和回调路由共用白名单。不要把用户输入拼到签发者或换码地址上。
export const socialProviders = ["google", "github", "discord", "telegram"] as const;
export type SocialProvider = (typeof socialProviders)[number];
export function isSocialProvider(value: unknown): value is SocialProvider {
  return socialProviders.some((name) => name === value);
}
