import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

const DEFAULT_API_PROXY_TARGET = 'http://localhost:3000';
const DEFAULT_DEV_PORT = 5173;

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * Dev / preview 专用：把 /test 与 /test/ 指向 public/test.html。
 * 生产环境由 Caddy 将 /test 映射到 test.html，React 路由不接管该路径。
 */
function testShowcasePlugin(): Plugin {
  function rewriteTestRequest(req: { url?: string }): void {
    const url = req.url;
    if (!url) return;
    if (url === '/test' || url === '/test/') {
      req.url = '/test.html';
    } else if (url.startsWith('/test?')) {
      req.url = `/test.html${url.slice('/test'.length)}`;
    }
  }

  return {
    name: 'xiaoliangkou-test-showcase',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        rewriteTestRequest(req);
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, _res, next) => {
        rewriteTestRequest(req);
        next();
      });
    }
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // 只读取 VITE_ 前缀与 API_PROXY_TARGET，避免把其他服务端配置带进前端。
  const env = loadEnv(mode, process.cwd(), ['VITE_', 'API_PROXY_TARGET']);

  const proxyTarget = stripTrailingSlashes(
    env.API_PROXY_TARGET || env.VITE_API_PROXY_TARGET || DEFAULT_API_PROXY_TARGET
  );
  const devPort = Number(env.VITE_DEV_PORT) || DEFAULT_DEV_PORT;

  const proxy = {
    '/api': {
      target: proxyTarget,
      changeOrigin: true
    },
    '/uploads': {
      target: proxyTarget,
      changeOrigin: true
    }
  };

  return {
    plugins: [react(), testShowcasePlugin()],
    server: {
      port: devPort,
      proxy
    },
    preview: {
      proxy
    },
    build: {
      outDir: 'dist',
      sourcemap: false
    }
  };
});
