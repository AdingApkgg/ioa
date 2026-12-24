export const appIcons = {
  blocks: "积木",
  book: "书页",
  compass: "罗盘",
  music: "音乐",
  cloud: "云端",
  orbit: "行星",
} as const;
export type AppIcon = keyof typeof appIcons;
export function validAppIcon(value: unknown): value is AppIcon {
  return typeof value === "string" && Object.hasOwn(appIcons, value);
}
