// 仅在静态文件未命中时执行。让下一版的新文件和非静态请求仍能走原来的 Tunnel。
export default {
  fetch(request) {
    return fetch(request);
  },
};
