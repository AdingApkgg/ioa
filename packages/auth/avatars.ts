export const avatars = [
  { id: "dawn", label: "晨曦" },
  { id: "tide", label: "潮汐" },
  { id: "pine", label: "松岭" },
  { id: "orbit", label: "星轨" },
] as const;

export function avatarPath(id: unknown) {
  const preset = avatars.find((item) => item.id === id);
  return preset ? `/avatars/${preset.id}.svg` : null;
}
