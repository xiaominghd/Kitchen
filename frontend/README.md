# HelloKitchen v4 · 前端

React 18 + Vite 6 + TypeScript 5 + React Router 6。只通过相对路径 `/api`、`/uploads` 访问后端；不直接读 JSON、不连接数据库、不使用远程 CDN。

## 页面

- `/` **入口/点餐页**：没有点餐会话时先显示入口页，选择点餐的地方（餐桌）并输入个人专属码或访客临时码；进入后顶部显示“地方 · 成员名”，当前地方有后厨身份或账号是主理人时可以“切到后厨”。点餐页支持分类、搜索、收藏、已选、备注、开饭时间、活动订单、加菜、开饭庆祝、菜品详情（图片/简介/配料/热量）。菜单标题右侧的“AI 帮我选”打开 AI 推荐；AI 返回后先在弹层显示推荐结果，有活动订单时会标出要加入哪一单，用户确认是否加入或替换已选后才进入确认页。点餐端不展示做法；主屏不再显示历史订单。活动订单卡片提供“写用餐记录/编辑记录”，可以填写订单名称（支持 AI 起名）、1–5 星评分、简短文字和最多 6 张照片。
- `/history` **点过的菜**：完成/取消的历史订单和“照旧来一份”；完成的订单会显示订单名称、评分、文字和照片，并可以继续编辑记录；照旧来一份会把菜放进已选并回到点餐页自动打开确认弹层。同名历史摘要卡已移除，最近一单在“全部记录”中直接展示记录和操作。
- `/kitchen` **后厨管理**：可用个人专属码从点餐页切进来，也可用旧管理密码登录。主理人和旧管理密码能看到接单、成员、菜谱审核、历史、菜单管理、访问码；普通后厨只看到自己负责地方的接单和历史。成员页可新增/改名、按地方分配“能点餐/后厨”、设为主理人、重置专属码、停用/启用、删除。接单小票显示下单人；菜名旁有“做法”入口，可以点开后厨只读菜品详情，主理人可从详情进入编辑；关闭或保存编辑后回到详情。菜品表单支持编辑做法，AI 会生成简介、配料、热量和做法。客人写好用餐记录后，后厨可以在小票或历史订单页只读查看订单名称、评分、文字和照片。
- `/test` **展示页**：从旧 `public/` 复制的纯前端演示，保持零 API 请求、不依赖数据库、不含消息管理；生产由 Caddy 映射到 `test.html`。已清理说明性长文案，保留点餐/接单交互演示。
- 旧 `#chef`、`#kitchen`、`#/chef`、`#/kitchen` 书签在 `index.html` 中兼容跳转到 `/kitchen`。

点餐会话（个人专属码或旧访问码/临时码）和后厨管理密码会话仍是分开的 Cookie；个人主理人/后厨身份跟随点餐会话。`SessionProvider` 在启动和收到 401 时重新读取 `/api/auth/session`（其中包含 `kitchen` 权限信息），据此显示入口页、点餐页、后厨页或登录页。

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
    App.tsx                  路由与入口守卫（/、/history、/kitchen）
    auth/SessionContext.tsx  点餐/后厨会话与 401 刷新
    types.ts                 API、菜单/订单/AI/SSE/访问码类型
    lib/api.ts               typed fetch 封装与接口集合（含 Cookie 会话）
    lib/sse.ts               EventSource 订阅、重连、清理
    lib/freshness.ts         按 serverTime 拒绝旧响应的工具
    lib/clipboard.ts         复制访问码/专属码（含非 HTTPS 兜底）
    hooks/useServerEvents.ts React SSE Hook
    components/PhotoWithRetry.tsx 受保护用餐照片与失败重试
    pages/EntryPage.tsx      选地方 + 输入个人专属码/访客码
    pages/AdminAuthPage.tsx  后厨管理密码设置/登录（恢复入口）
    pages/OrderPage.tsx      点餐页入口（含身份显示和切到后厨）
    pages/HistoryPage.tsx    点过的菜子页
    pages/order/             点餐页组件（含 MealRecordSheet、邀请临时码弹层）
    pages/KitchenPage.tsx    接单/成员/菜单管理入口
    pages/kitchen/           后厨组件（含 MemberPanel、AccessPanel、HistoryPanel、KitchenOrderRecordSheet）
    styles/tokens.css        共享变量
    styles/base.css          共享重置/基础控件
    styles/order.css         点餐页与历史子页样式
    styles/kitchen.css       接单页样式
    styles/access.css        入口/后厨登录样式
    styles/access-panel.css  后厨访问码管理样式
    styles/members-panel.css 后厨成员管理样式
    styles/legacy/           从 v2 复制的样式存档
```

## API 与 SSE

共享 API 层在 `src/lib/api.ts`。主要方法：

- 菜单：`getMenu`、`getKitchenDish`、`createDish`、`updateDish`、`deleteDish`、`createCategory`、`updateCategory`、`deleteCategory`
- 订单：`getState`、`createOrder`、`addOrderItems`、`updateOrder`、`clearOrderHistory`；用餐记录用 `updateOrderRecord`、`addOrderPhoto`、`deleteOrderPhoto`、`suggestOrderTitle`；后厨用 `getAdminState`、`updateAdminOrder`
- 入口与权限：`getSession`、`getEntryTables`、`redeemCode`、`adminSetup`、`adminLogin`、`logout`
- 成员：`getMembers`、`createMember`、`updateMember`、`resetMemberCode`、`deleteMember`
- 访问码：`getAccessOverview`、`createAccessTable`、`updateAccessTable`、`deleteAccessTable`、`updateAccessSettings`、`createAccessCode`、`deleteAccessCode`、`getMyCodes`、`createMyCode`、`deleteMyCode`
- 健康检查 / AI / 通知状态：`getHealth`、`getAiStatus`、`generateDishDetails`、`recommendDishes`；订单名称建议用 `suggestOrderTitle`
- AI 帮我选：`recommendDishes(requirements, { signal })` 会校验返回的 `summary` / `recommendations` 结构，缺字段按 `BAD_RESPONSE` 处理
- 兜底：`apiRequest<T>(path, { method, body, signal })`

后厨页的 SSE 使用 `/api/admin/events`（主理人看全部，按地方的后厨只看自己负责的地方），点餐页使用 `/api/events`（仅本桌订单）。请求默认带 `credentials: 'same-origin'`；401 会触发 `xlc:unauthorized` 事件让入口层重新读会话（访问码错误和管理密码错误除外）。

注意：

- 取消订单：`api.updateOrder(id, { action: 'cancel', by: 'customer' | 'chef', reason? })`。
- 菜品图片：新增/替换用 `imageData`（data URL），移除用 `removeImage: true`；不要提交 `image` 字段，也不要同时提交两者。
- 用餐记录：`MealRecordSheet` 可以把标题、评分、文字和照片暂存在前端，点“保存记录”时按删除旧图 → 上传新图 → 保存文字的顺序写入；照片用现有 2.5 MB 客户端压缩逻辑。AI 起名只回填标题，不会自动保存。
- 用餐照片 URL 需要登录会话，点餐页只允许本人所在餐桌的订单，后厨可以只读查看；不要把照片改成公开 `/uploads` 路径。
- SSE 订阅使用 `useServerEvents`；后端连接建立后会立刻推送当前 `orders` 和 `menu`。订单变更和菜单变更分别触发对应回调。
- 前端 AI 请求支持 `AbortSignal` 超时；API Key 只存在后端。点餐端 AI 推荐成功后会**先在弹层显示结果**，不会自动修改已选或打开下单页；没有活动订单时按钮为“就用这些去下单 / 替换已选并去下单”，有活动订单时会标明“加入 #1002 并去确认 / 替换已选并加入 #1002”，确认后才关闭弹层、放入已选并打开“确认这一单”。已有菜时在弹层内明确询问是否替换，避免悄悄丢掉手动选的菜。AI 只从当前菜单里选，不生成新菜。
- 所有菜单/订单全量响应、写响应和 SSE 数据都带 `serverTime`；订单页和厨房页用它拒绝乱序旧响应，避免慢 GET 覆盖实时更新。
- `api.ts` 校验 2xx 响应结构；畸形响应按 `BAD_RESPONSE` 处理，不清空已选、不显示成功。
- 下单/加菜失败时，订单页用请求前的订单快照与当前状态对账；新单在响应丢失期间即使已经完成/取消也能从历史认领并自动收尾，无法确认时阻止再次提交，避免重复下单/加菜。
- 未确认提交会写入 localStorage（键 `xld-order-pending-submission-v1`，15 分钟有效）；刷新/后退后再次提交仍先对账，不会直接把同批菜加到活动订单；刷新后备注/开饭时间草稿虽会重置，但当前已选菜品份数一致即可对账；过期或异常未来时间的记录会被清除，避免误吞之后的正常下单。

后端 API 契约和字段校验见 [../backend/README.md](<../backend/README.md>) 与 [../docs/v4-fullstack-architecture.md](<../docs/v4-fullstack-architecture.md>)。

## 样式与测试标识

- 点餐页使用暖色纸感视觉，接单页使用深色后厨视觉；共享变量在 `tokens.css`。
- 点餐页去掉了大横幅、英文眉题、浮动标签和渐变封面，改成朴素的家常菜单排版；历史订单挪到 `/history`，后厨历史订单挪到“历史”标签；点餐端菜品详情保留简介、配料和热量，不显示做法；后厨从订单小票点菜名旁的“做法”入口查看做法。
- 用餐记录：活动订单卡提供“写用餐记录/编辑记录”，历史卡展示订单名称、评分、文字和照片并可编辑；后厨小票和历史订单页只读查看。订单名称在活动卡、历史卡和厨房小票里都会显示。点餐记录弹层在移动端固定底部操作区，内容单独滚动；有未保存修改时关闭会确认。
- 点餐页 AI 推荐结果先在弹层内展示，确认后才打开确认页；有活动订单时会标明要加入的订单号，带入的说明显示在确认页顶部。原先右下角的悬浮 AI 按钮已移除，避免遮挡菜单按钮；菜单标题旁的“AI 帮我选”仍保留。
- 页面关键按钮、弹窗、表单控件带有 `data-testid`，便于 Playwright 回归测试。
- 订单/菜单卡片、图片和详情页都支持旧数据缺字段时的安全降级（默认 Logo、空态提示）。
- 响应式在 390px 与 1440px 视口下验证无横向溢出。

## 构建镜像

```bash
docker build -t xiaoliangkou-web:v4.9.0 .
```

运行时是 `caddy:2-alpine`，静态产物位于 `/srv`，Caddyfile 位于 `/etc/caddy/Caddyfile`。
