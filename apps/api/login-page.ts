import { isSocialProvider, type SocialProvider, socialProviders } from "../../packages/auth/social";

type PublicOptions = Record<SocialProvider, boolean> & { siteKey: string };

// 只序列化白名单中的名称，不能把设置对象、请求或用户数据写入公共页面。
export function publicLoginOptions(settings: PublicOptions) {
  const names: string[] = socialProviders.filter((name) => settings[name] === true);
  if (settings.siteKey) names.push("challenge");
  return names.join(" ");
}

export function renderLoginPage(html: string, settings: PublicOptions) {
  const list = publicLoginOptions(settings);
  const rewriter = new HTMLRewriter()
    .on("head", {
      element(el) {
        el.prepend(`<meta name="ioa-login" content="${list}">`, { html: true });
      },
    })
    .on("[data-ioa-slot]", {
      element(el) {
        if (!settings.siteKey) el.remove();
      },
    })
    .on(".social-options", {
      element(el) {
        if (!socialProviders.some((name) => settings[name])) el.remove();
      },
    })
    .on("button[data-provider]", {
      element(el) {
        const provider = el.getAttribute("data-provider");
        if (!isSocialProvider(provider) || !settings[provider]) el.remove();
      },
    });
  return rewriter.transform(html);
}
