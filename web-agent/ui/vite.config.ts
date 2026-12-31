import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
// E10：版本号单一来源——构建期把 ui/package.json 的 version 注入代码，
// 此前 voice.ts 与 Sidebar 各有一份字面量（而 ui/package.json 的 version 无人读取，
// 改它不影响界面显示）。JSON import 走 resolveJsonModule，零新依赖。
import pkg from './package.json';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000' },
  },
  build: {
    outDir: 'dist',
    // 唯一 Web 构建产物目录；每次构建前由 web-agent/scripts/clean-web-build.mjs 先清理，Vite 再兜底清空。
    emptyOutDir: true,
    // C++ grammar is a self-contained lazy chunk requested only for cpp fences.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: { main: path.resolve(__dirname, 'index.html'), todo: path.resolve(__dirname, 'todo.html'), workbench: path.resolve(__dirname, 'workbench.html') },
      output: {
        // 只把显式匹配的模块放进 manualChunks：默认 false 会把 recharts 的依赖 clsx
        // 吸进 vendor-charts，迫使全站所有 clsx 消费者静态引用整包图表（约 105 KB gzip）。
        onlyExplicitManualChunks: true,
        // vendor 分 chunk：第三方库拆出独立文件（缓存友好 + 首屏并行加载）。
        // 函数形式精确匹配：object 形式 ['react-dom'] 只匹配包入口，
        // 而 react-dom 实际经 react-dom/client 深层导入（main.tsx/sonner）——
        // 不拆则整个 react-dom + scheduler 被吞进 vendor-sonner（约 +130kB），
        // 应用主 chunk 反向依赖 toast 库缓存，sonner 更新即击穿 react-dom 缓存
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
          if (/node_modules[\\/]motion(-dom|-utils)?[\\/]/.test(id) || /node_modules[\\/]framer-motion[\\/]/.test(id)) return 'vendor-motion';
          // streamdown 与 remark 内部存在跨包循环引用，手工拆 vendor-streamdown 或 vendor-shiki 会改变模块初始化拓扑序触发 TDZ；
          // 交由 Rollup 按 Markdown 动态 import 自然分块（shiki 各语言包保持独立懒加载，真实 Chromium 已验证无 TDZ）。
          // 只拆纯叶子单向依赖的解析器（marked、parse5+entities 不反向引用 streamdown/remark，无环）与首屏 dompurify，控制单块体积。
          if (/node_modules[\\/]marked[\\/]/.test(id)) return 'vendor-marked';
          if (/node_modules[\\/](parse5|entities)[\\/]/.test(id)) return 'vendor-html-parse';
          if (/node_modules[\\/]dompurify[\\/]/.test(id)) return 'vendor-sanitize';
          if (/node_modules[\\/](recharts|react-smooth|victory-vendor|d3-[^\\/]+|internmap|decimal.js-light)[\\/]/.test(id)) return 'vendor-charts';
          // 生成式 UI 引擎只在 ?view=ui-lab / 未来视图消息里懒加载，单独成 chunk，
          // 既不进首屏，也让「引擎体积」在构建输出里可被直接验收。
          if (/node_modules[\\/](@json-render|zod)[\\/]/.test(id)) return 'vendor-genui';
          if (/node_modules[\\/]sonner[\\/]/.test(id)) return 'vendor-sonner';
          if (/node_modules[\\/]@dnd-kit[\\/]/.test(id)) return 'vendor-dnd';
          return undefined;
        },
      },
    },
  },
});
