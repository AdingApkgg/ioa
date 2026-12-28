import { type ReactNode, useId, useState } from "react";
import { useRevalidator } from "react-router";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { post } from "./lib/api";

export const env = (key: string) => (key === "test" ? "测试" : "正式");
export function Action({
  path,
  values = {},
  children,
  title,
  subtle = false,
  confirm,
  second,
}: {
  path: string;
  values?: Record<string, unknown>;
  children?: ReactNode;
  title: string;
  subtle?: boolean;
  confirm?: string;
  second?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState("");
  const [done, setDone] = useState(false);
  const revalidator = useRevalidator();
  return (
    <form
      className={children ? "editor" : "quick"}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || (confirm && !window.confirm(confirm))) return;
        const form = e.currentTarget;
        const fields = new FormData(form);
        const button = (e.nativeEvent as SubmitEvent).submitter;
        const body: Record<string, unknown> = { ...Object.fromEntries(fields), ...values };
        if (second)
          body.decision = button?.getAttribute("value") === "reject" ? "reject" : "approve";
        if (fields.has("scopes")) body.scopes = fields.getAll("scopes");
        setBusy(true);
        if (path === "developer/rotate") setSecret("");
        setDone(false);
        setError("");
        try {
          const result = await post(path, body);
          if (result.secret) setSecret(result.secret);
          if (!["me/profile", "me/avatar", "developer/revisions"].includes(path)) form.reset();
          await revalidator.revalidate();
          setDone(true);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
      <div className="actions">
        <Button
          size="sm"
          type="submit"
          variant={subtle ? "outline" : "default"}
          value="approve"
          disabled={busy}
        >
          {title}
        </Button>
        {second && (
          <Button size="sm" type="submit" value="reject" variant="outline" disabled={busy}>
            {second}
          </Button>
        )}
        {done && <small role="status">已完成</small>}
      </div>
      {error && <p role="alert">{error}</p>}
      {secret && (
        <div className="notice">
          仅显示一次，请立即存入密钥库。<code>{secret}</code>
          <button type="button" onClick={() => setSecret("")}>
            隐藏密钥
          </button>
        </div>
      )}
    </form>
  );
}
export function Field({
  name,
  title,
  value,
  placeholder,
  type = "text",
}: {
  name: string;
  title: string;
  value?: string;
  placeholder?: string;
  type?: string;
}) {
  const id = useId();
  return (
    <label htmlFor={id}>
      {title}
      <Input
        id={id}
        name={name}
        type={type}
        defaultValue={value}
        placeholder={placeholder}
        required
        maxLength={type === "url" ? 512 : name === "purpose" ? 250 : name === "reason" ? 150 : 180}
      />
    </label>
  );
}
