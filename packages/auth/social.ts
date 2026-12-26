// 登录入口和回调路由共用白名单。不要把用户输入拼到签发者或换码地址上。
export const socialProviders = ["google", "github", "discord", "telegram"] as const;
export type SocialProvider = (typeof socialProviders)[number];
export const socialIssuers = {
  google: "https://accounts.google.com",
  github: "https://github.com",
  discord: "https://discord.com",
  telegram: "https://oauth.telegram.org",
} as const satisfies Record<SocialProvider, string>;

export function socialProviderForIssuer(issuer: string | null) {
  return socialProviders.find((name) => socialIssuers[name] === issuer);
}

export function isSocialProvider(value: unknown): value is SocialProvider {
  return socialProviders.some((name) => name === value);
}
