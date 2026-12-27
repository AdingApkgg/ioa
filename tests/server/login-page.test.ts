import { expect, test } from "bun:test";
import { publicLoginOptions, renderLoginPage } from "../../apps/api/login-page";
import { socialProviders } from "../../packages/auth/social";

const markup = `<html><head></head><body><div data-ioa-slot></div><fieldset class="social-options">${[...socialProviders, "unknown"].map((name) => `<button disabled data-provider="${name}"></button>`).join("")}</fieldset></body></html>`;
test("login hints and markup disclose only enabled public names", () => {
  for (let mask = 0; mask < 32; mask++) {
    const settings = {
      google: !!(mask & 1),
      github: !!(mask & 2),
      discord: !!(mask & 4),
      telegram: !!(mask & 8),
      siteKey: mask & 16 ? "test-site-key" : "",
      secret: "never-embed",
    };
    const allowed = socialProviders.filter((p) => settings[p]);
    const names = [...allowed, ...(settings.siteKey ? ["challenge"] : [])].join(" ");
    const doc = renderLoginPage(markup, settings);
    expect(publicLoginOptions(settings)).toBe(names);
    expect(doc).toContain(`<meta name="ioa-login" content="${names}">`);
    expect(doc.includes("data-ioa-slot")).toBe(!!settings.siteKey);
    expect(doc.includes("social-options")).toBe(!!allowed.length);
    expect([...doc.matchAll(/disabled data-provider="([^"]+)"/g)].map((m) => m[1])).toEqual(
      allowed,
    );
    expect(doc).not.toMatch(/test-site-key|never-embed|unknown/);
  }
});
