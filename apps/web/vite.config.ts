import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // 合并登录必需的小模块，减少高延迟网络下等待空闲连接的轮次。
            {
              name: "form",
              test: /[/]app[/](?:components[/](?:language|provider-icon|challenge|ui[/]input)|lib[/](?:api|factors))[.]tsx?$/,
            },
            { name: "icons", test: /[/]lucide-react[/]/ },
          ],
        },
      },
    },
  },
});
