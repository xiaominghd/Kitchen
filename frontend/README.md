# 小两口食堂 v4 · 前端

React 18 + Vite 6 + TypeScript 5 + React Router 6。只通过相对路径 `/api`、`/uploads` 访问后端；不直接读 JSON、不连接数据库、不使用远程 CDN。

## 页面

- `/` **点餐页**：分类、搜索、收藏、购物车、备注、开饭时间、活动订单、加菜、历史订单、开饭庆祝、菜品详情（图片/配料/热量/步骤）。
- `/kitchen` **接单 / 菜单管理页**：订单状态机、SSE、菜单和分类 CRUD、菜品图片上传、配料/热量/制作步骤、AI 生成。
- `/test` **展示页**：从旧 `public/` 复制的纯前端演示，保持零 API 请求、不依赖数据库、不含消息管理；生产由 Caddy 映射到 `test.html`。
- 旧 `#chef`、`#kitchen`、`#/chef`、`#/kitchen` 书签在 `index.html` 中兼容跳转到 `/kitchen`。

## 快速开始

```powershell
cd frontend
npm install
npm run dev       # 默认 http://localhost:5173
npm run typecheck
npm run build
```

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | Vite 开发服务器（不启动后端；代理 `/api`、`/uploads`） |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm run build` | `tsc --noEmit && vite build` 到 `dist/` |
| `npm run preview` | 本地预览生产构建（带代理） |

开发代理默认目标是 `http://localhost:3000`，可用 `API_PROXY_TARGET` 覆盖；开发端口用 `VITE_DEV_PORT`（默认 5173）。这两个变量只在 Vite Node 侧使用，不会注入浏览器。

生产环境中 Caddy 提供静态文件并代理 `/api`、`/uploads`，SSE 事件流不缓冲；前端不感知部署拓扑。

## 目录

```text
frontend/
  index.html                 入口 + 旧 hash 书签跳转
  Caddyfile                  静态服务 + /api、/uploads、/test 路由
  Dockerfile                 多阶段构建，运行时只保留 Caddy + dist
  package.json / package-lock.json
  tsconfig.json / vite.config.ts
  public/
    favicon.svg
    test.html / test.css / test.js
    showcase/                展示页使用的图片
  src/
    main.tsx                 React 入口 + Router + 基础样式
    App.tsx                  路由 / 与 /kitchen
    types.ts                 API、菜单/订单/AI/SSE 类型
    lib/api.ts               typed fetch 封装与接口集合
    lib/sse.ts               EventSource 订阅、重连、清理
    hooks/useServerEvents.ts React SSE Hook
    pages/OrderPage.tsx      点餐页入口
    pages/order/             点餐页组件
    pages/KitchenPage.tsx    接单/菜单管理入口
    pages/kitchen/           接单页组件
    styles/tokens.css        共享变量
    styles/base.css          共享重置/基础控件
    styles/order.css         点餐页样式
    styles/kitchen.css       接单页样式
    styles/legacy/           从 v2 复制的样式存档
```

## API 与 SSE

共享 API 层在 `src/lib/api.ts`。主要方法：

- 菜单：`getMenu`、`createDish`、`updateDish`、`deleteDish`、`createCategory`、`updateCategory`、`deleteCategory`
- 订单：`getState`、`createOrder`、`addOrderItems`、`updateOrder`、`clearOrderHistory`
- 健康检查 / AI / 通知状态：`getHealth`、`getAiStatus`、`generateDishDetails`
- 兜底：`apiRequest<T>(path, { method, body, signal })`

注意：

- 取消订单：`api.updateOrder(id, { action: 'cancel', by: 'customer' | 'chef', reason? })`。
- 菜品图片：新增/替换用 `imageData`（data URL），移除用 `removeImage: true`；不要提交 `image` 字段，也不要同时提交两者。
- SSE 订阅使用 `useServerEvents`；后端连接建立后会立刻推送当前 `orders` 和 `menu`。订单变更和菜单变更分别触发对应回调。
- 前端 AI 请求支持 `AbortSignal` 超时；API Key 只存在后端。

后端 API 契约和字段校验见 [../backend/README.md](<../backend/README.md>) 与 [../docs/v4-fullstack-architecture.md](<../docs/v4-fullstack-architecture.md>)。

## 样式与测试标识

- 点餐页使用暖色纸感视觉，接单页使用深色后厨视觉；共享变量在 `tokens.css`。
- 页面关键按钮、弹窗、表单控件带有 `data-testid`，便于 Playwright 回归测试。
- 订单/菜单卡片、图片和详情页都支持旧数据缺字段时的安全降级（默认 Logo、空态提示）。
- 响应式在 390px 与 1440px 视口下验证无横向溢出。

## 构建镜像

```bash
docker build -t xiaoliangkou-web:v4.0.0 .
```

运行时是 `caddy:2-alpine`，静态产物位于 `/srv`，Caddyfile 位于 `/etc/caddy/Caddyfile`。
