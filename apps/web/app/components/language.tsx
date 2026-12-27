import { useEffect, useState } from "react";
export function useLanguage() {
  const [en, set] = useState(false);
  useEffect(() => {
    set(localStorage.getItem("ioa.lang") === "en");
  }, []);
  const toggle = (
    <button
      className="sub-link float-right mt-0"
      type="button"
      onClick={() => {
        localStorage.setItem("ioa.lang", en ? "zh" : "en");
        set(!en);
      }}
    >
      {en ? "简体中文" : "English"}
    </button>
  );
  return { toggle, t: (zh: string, english: string) => (en ? english : zh) };
}
