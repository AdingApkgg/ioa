import { type ReactNode, useState } from "react";
import { useRevalidator } from "react-router";
import { Button } from "./components/ui/button";
import { post } from "./lib/api";

export function Operation({
  path,
  body,
  children,
  title,
  confirm,
}: {
  path: string;
  body: (data: FormData) => Record<string, unknown>;
  children: ReactNode;
  title: string;
  confirm?: (data: FormData) => string;
}) {
  const refresh = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const values = new FormData(e.currentTarget);
        if (confirm && !window.confirm(confirm(values))) return;
        setBusy(true);
        setMessage("");
        try {
          await post(path, body(values));
          await refresh.revalidate();
        } catch (e) {
          setMessage((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
      <div className="actions">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "正在提交…" : title}
        </Button>
      </div>
      {message && <p role="alert">{message}</p>}
    </form>
  );
}
