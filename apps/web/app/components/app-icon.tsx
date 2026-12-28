import { Blocks, BookOpen, Cloud, Compass, Music2, Orbit } from "lucide-react";
import { type AppIcon, appIcons } from "../../../../packages/auth/app-icons";
import "../app-identity.css";

const symbols = {
  blocks: Blocks,
  book: BookOpen,
  compass: Compass,
  music: Music2,
  cloud: Cloud,
  orbit: Orbit,
};
export function AppMark({ icon }: { icon: AppIcon }) {
  const Glyph = symbols[icon] ?? Blocks;
  return (
    <span className="app-mark" data-icon={icon} aria-hidden="true">
      <Glyph size={21} />
    </span>
  );
}
export function IconPicker({ selected }: { selected: AppIcon }) {
  return (
    <fieldset className="icon-picker">
      <legend>应用图标</legend>
      <div className="icon-options">
        {(Object.keys(appIcons) as AppIcon[]).map((icon) => (
          <label key={icon}>
            <input
              type="radio"
              name="icon"
              value={icon}
              defaultChecked={icon === selected}
              required
            />
            <AppMark icon={icon} />
            {appIcons[icon]}
          </label>
        ))}
      </div>
      <small>审核通过后，在授权页和账号中心显示。</small>
    </fieldset>
  );
}
