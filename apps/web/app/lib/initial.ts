declare global {
  interface Window {
    __ioaTake?: (url: string) => Promise<Response | null> | undefined;
  }
}

// 首次打开时复用 HTML 发起的同源请求。站内跳转、重试和重新验证都重新读取。
export async function initialGet(url: string) {
  const pending = window.__ioaTake?.(url);
  return (pending && (await pending)) || fetch(url, { cache: "no-store" });
}
