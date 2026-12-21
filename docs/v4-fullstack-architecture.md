# HelloKitchen v4：前后端分离与容器化实施方案

> **后续变更（v4.2.0，2026-12-20）**：菜品制作方法（`steps`）已从点餐详情、编辑表单、菜单 API 和 AI 输出中移除；AI 现在生成简介（写入 `description`）、配料和热量。数据库 `steps` 列仅保留用于兼容/回滚。下文初版设计中的步骤和 AI steps 描述属于历史内容。
>
> **后续变更（v4.3.x，2026-12-20）**：点餐端新增“AI 帮我选”和悬浮小 logo；新增 `POST /api/ai/recommend`，复用 DeepSeek 配置，只从当前菜单推荐 1–4 道菜，服务端校验菜品 id；v4.3.1 起推荐结果先在弹层展示，用户确认是否替换已选后才放进已选并打开下单确认页。详见 [v4.3.x：点餐端 AI 帮我选](<v4.3-ai-pick.md>)。
>
> **后续变更（v4.4.0，2026-12-20）**：应用更名为 HelloKitchen；前端删除细小解释性文案，“购物车”统一改为“已选”；默认餐桌名“小两口食堂”作为数据保留。详见 [v4.4.0：HelloKitchen 品牌与界面清理](<v4.4-hellokitchen-brand.md>)。
>
> **后续变更（v4.5.0，2026-12-20）**：做法只恢复到后厨：后厨订单小票点菜名打开只读菜品详情；新增后厨专用 `GET /api/menu/dishes/:id`，编辑接口和 AI 菜品资料生成重新支持 `steps`。点餐端 `/api/menu`、SSE 菜单事件、点餐详情和“AI 帮我选”仍不返回/显示做法。详见 [v4.5.0：后厨菜品详情与做法](<v4.5-kitchen-recipes.md>)。
>
> **后续变更（v4.6.0，2026-12-20）**：每单新增用餐记录（订单标题、1–5 星、文字、最多 6 张照片），订单表升到 schema v3 并新增 `order_photos`；点餐方在下单后和完成后都能编辑，后厨只读；`POST /api/orders/:id/title-suggestion` 支持 AI 根据菜品起名但不自动保存。详见 [v4.6.0：订餐后的用餐记录](<v4.6-meal-records.md>)。

> **后续变更（v4.7.0，2026-12-20）**：多智能体 UI 复核修复；无 API/数据库 schema 变更。移除点餐页悬浮 AI 按钮和历史页重复摘要卡；记录弹层固定底部操作区、增加关闭确认与照片失败重试；后厨“记录”改为“历史”，清空历史确认明确包含用餐记录和照片。详见 [v4.7.0：多智能体 UI 复核与修复](<v4.7-ui-review.md>)。

> **后续变更（v4.7.1，2026-12-21）**：移动端键盘遮挡、已选菜品详情、同步刷新和菜单分类调整；无 API/数据库 schema 变更。Expo 壳增加 KeyboardAvoidingView，H5 viewport 增加 interactive-widget=resizes-content；生产分类从 7 个合并为 4 个。详见 [v4.7.1：移动端点餐反馈修复](<v4.7.1-mobile-feedback.md>)。

> **后续变更（v4.7.2，2026-12-21）**：按用户澄清，分类问题改为前端隐藏，不合并菜单数据；恢复 7 个分类，点餐端默认只显示全部、下饭菜、主食和“更多分类”，余下分类收进展开面板。无 API/数据库 schema 变更。详见 [v4.7.2：分类改为前端隐藏](<v4.7.2-category-hide.md>)。

> **后续变更（v4.7.3，2026-12-21）**：点餐端底部已选整条可点击打开已选抽屉，抽屉内菜品整行可点开详情，确认抽屉支持触屏左滑推出关闭。无 API/数据库 schema 变更。详见 [v4.7.3：已选整条可点、菜品整行可点、左滑推出确认面板](<v4.7.3-cart-gestures.md>)。

> **后续变更（v4.7.4，2026-12-21）**：修复 Expo Go 因 WebView HTTP 缓存而继续显示旧 H5 的问题。移动壳每次加载换 `?launch=<时间戳>` 并禁用 WebView 缓存，生产 Caddy 对静态页面返回 `Cache-Control: no-store`。无 API/数据库 schema 变更。详见 [v4.7.4：修复 Expo Go 旧 H5 缓存](<v4.7.4-cache-fix.md>)。

> **后续变更（v4.7.5，2026-12-21）**：确认面板关闭手势从用户此前要求的左滑更正为右滑，面板跟随手指向右移动并滑出关闭，关闭按钮/遮罩/Escape 也补上同方向出场动画。无 API/数据库 schema 变更。详见 [v4.7.5：确认面板改为右滑推出，并补齐滑动动效](<v4.7.5-right-swipe.md>)。

> **后续变更（v4.7.6，2026-12-21）**：确认面板关闭时改为向下滑出，背后订单页从下沉/缩放状态上浮回原位，背景遮罩淡出；右滑手势保留并作为向下退场的触发。无 API/数据库 schema 变更。详见 [v4.7.6：确认页右滑后下滑关闭，背后菜单页上浮回位](<v4.7.6-page-float.md>)。

> **后续变更（v4.7.7，2026-12-21）**：确认抽屉顶部增加全宽抓取区域；按住顶部手柄或标题区向下拖动即可关闭，配合 v4.7.6 的下滑出场和菜单页上浮。右滑关闭继续保留。无 API/数据库 schema 变更。详见 [v4.7.7：按住顶部手柄向下滑，也可以关闭确认页](<v4.7.7-drag-handle.md>)。

> **后续变更（v4.7.8，2026-12-21）**：“点过的菜”历史页整理回到点餐入口：顶部只保留一个带左箭头的“回到点餐”按钮，删除标题区重复的“去点餐”，日期移到标题小字；顶部栏改为吸顶，滚动时返回按钮仍可用。无 API/数据库 schema 变更。详见 [v4.7.8：整理“点过的菜”回到点餐的入口](<v4.7.8-history-back.md>)。

> **后续变更（v4.8.0，2026-12-21）**：点餐端新增“分享菜谱”：粘贴小红书/抖音/其他网页链接或整段分享文字，服务端读取公开网页并由 DeepSeek 生成结构化草稿；后厨新增“菜谱审核”页签，审核、编辑并上架或退回。新增 `recipe_submissions` 表（schema version 4），`POST /api/menu/dishes` 支持可选的 `recipeSubmissionId` 在同一个事务里上架。网页读取带 SSRF 防护；视频画面/字幕不解析，App 登录墙用分享文字兜底。本次不新增 npm 依赖或配置。详见 [v4.8.0：分享食谱链接、AI 草稿与后厨审核上架](<v4.8-recipe-link-import.md>)。

> **后续变更（v4.8.1，2026-12-21）**：小红书公开详情页的标题/正文不经过普通 HTML 文本，因此新增只读内嵌状态解析：按 URL 的 noteId 从 `window.__INITIAL_STATE__` 提取 `title`/`desc`，不执行页面脚本，也不解析视频画面/字幕。无 API/数据库 schema 变更。详见 [v4.8.1：支持读取小红书公开笔记内嵌的标题和正文](<v4.8.1-xiaohongshu-note.md>)。

| 项目 | 内容 |
| --- | --- |
| 版本 | v1.0（已实施并部署） |
| 日期 | 2026-12-19 |
| 目标 | 从“单体 Node + JSON 文件”升级为 React + Node.js/TypeScript + PostgreSQL + Docker Compose |
| 范围 | 保留全部现有功能、订单/菜单数据、PushPlus、`/test`，并纳入菜品详情、图片上传、配料/热量/制作方法与 DeepSeek AI |
| 运行环境 | 现有阿里云 ECS：2 vCPU / 1.8 GB 内存 / 40 GB 系统盘。部署当天发现原 Docker 和“房间”服务已被外部移除，现重新安装 Docker 26.1.3 并只部署 v4 |

## 0. 结论

本次是整体架构重构，不是继续在当前 `server.js` 上增加功能：

- 前端：React + Vite + TypeScript + React Router。
- 后端：Node.js 20 + TypeScript + Express 5 + PostgreSQL 16（`pg`）。
- 浏览器与服务端通过 JSON API、SSE 和 `/uploads` 图片路径通信。
- 前端构建成静态站点，由 Caddy 提供服务并反向代理 API/图片。
- 前端、后端分别构建 Docker 镜像；PostgreSQL 使用官方镜像；通过 Docker Compose 编排。
- 新系统已在 ECS 完成数据库迁移、验收和切流；旧 systemd 服务已停止并禁用开机自启。
- 数据以云服务器当前的 `/opt/xiaoliangkou-canteen/data` 为准迁移，不以仓库里的旧快照为准。

### 已知外部阻塞

`www.ghfspark.cn` 当前被阿里云返回 ICP 未备案拦截页（HTTP 403，`Non-compliance ICP Filing`），但 `http://39.96.217.54:8787` 正常。

- 新系统先通过 IP 地址提供访问。
- ICP 备案由域名/阿里云账号侧完成，代码无法绕过。
- 备案通过前，不把新系统域名作为唯一入口；通知链接如仍指向域名会打不开，切流时把 `PUBLIC_BASE_URL` 指向可用地址。

## 1. 目标架构

```text
                 Internet
                    |
                  :8787
                    |
              [ Caddy / web ]
         静态 React + 反向代理 /api、/uploads
               |              |
               |              |
             [ api ]     [ Caddy static ]
          Express + TS        前端构建产物
               |
               |
             [ db ]
       PostgreSQL 16 (Docker)
```

- `web` 容器：基于 Caddy 镜像，只负责静态资源和反向代理；不包含业务数据。
- `api` 容器：Express API，负责订单、菜单、图片、AI、PushPlus、SSE 和旧数据迁移。
- `db` 容器：PostgreSQL 16，数据存独立 volume，不占用宿主机的 `5432` 端口。
- 所有容器位于独立 Docker Compose 网络，`db` 与 `api` 不直接暴露到公网。
- 只开放 `web` 的 `80` 到宿主机的 8787（生产）；预发 8788 未被安全组放行，切流前只从内网验证。

## 2. 技术栈和目录

实际目录（v4 已实施；旧 v2 根目录文件作为历史归档保留）：

```text
frontend/                  React + Vite + TypeScript
  Caddyfile                静态资源 + /api、/uploads、/test 反向代理
  Dockerfile
  index.html
  package.json
  src/
    App.tsx / main.tsx / types.ts
    pages/OrderPage.tsx
    pages/order/            点餐页组件
    pages/KitchenPage.tsx
    pages/kitchen/          接单/菜单管理组件
    lib/api.ts, lib/sse.ts
    hooks/useServerEvents.ts
    styles/                 tokens/base/order/kitchen/legacy
  public/
    favicon.svg
    test.html / test.css / test.js
    showcase/

backend/                   Node + TypeScript + Express + PostgreSQL
  Dockerfile
  src/
    index.ts / app.ts / config.ts / errors.ts / logger.ts / types.ts
    db/                     pool、事务、schema 迁移
    services/               menu、orders、notify、ai、images、event-hub、rate-limit、legacy-migration
    scripts/migrate-legacy.ts
  tests/integration.test.ts

config/
  notify.example.json
  ai.example.json
docker-compose.yml         根目录编排 web + api + PostgreSQL
.env.example               环境变量模板（真实 .env 不入库）
docs/
  prd-v3-dish-details.md
  v4-fullstack-architecture.md
  v4-deployment-runbook.md
```

- 不把数据库凭据、PushPlus token、AI Key 打进镜像或 Git。
- 前端构建产物和依赖目录由 `.gitignore` 排除；图片上传目录由 volume 持久化。
- 旧 `server.js`、`menu-store.js`、`notify.js`、`public/`、`data/` 保留在根目录作为历史归档，不参与 v4 运行；`data/` 是本地 Compose 的旧数据迁移源。

## 3. 数据库设计

### 3.1 表

#### categories

| 列 | 类型 | 约束/说明 |
| --- | --- | --- |
| id | text | 主键；保留旧 id；新分类用 `cat_<uuid>` |
| name | text | 非空，最多 16 字 |
| emoji | text | 默认 `🍚` |
| position | integer | 菜单排序位置 |
| created_at / updated_at | timestamptz | 自动时间 |

#### dishes

| 列 | 类型 | 约束/说明 |
| --- | --- | --- |
| id | text | 主键；保留旧 id，新菜品 `dish_<uuid>` |
| name | text | 非空，最多 30 字 |
| emoji | text | 默认 `🍽️` |
| category_id | text | FK categories(id)，ON DELETE RESTRICT |
| description / tag / difficulty | text | 旧字段 |
| minutes | integer | 1–240，默认 30 |
| colors | jsonb | 两色数组，默认旧渐变 |
| image | text null | `/uploads/dishes/<文件名>` 或 null |
| ingredients | jsonb | `[{name, amount}]`，默认 `[]` |
| calories | integer null | 每份千卡，0–5000，未知为 null |
| steps | jsonb | 制作步骤字符串数组，默认 `[]` |
| position | integer | 菜单排序位置 |
| created_at / updated_at | timestamptz | 自动时间 |

#### orders

| 列 | 类型 | 说明 |
| --- | --- | --- |
| id | text | 主键；保留旧 id |
| number | integer | 唯一，订单号 |
| note | text | 最多 200 字 |
| serve_after_minutes | integer | 0/30/60/90/120 |
| status | text | pending / accepted / cooking / done / cancelled |
| created_at / updated_at | timestamptz | 旧字段 |
| accepted_at / cooking_at / done_at / cancelled_at | timestamptz null | 状态时间 |
| cancelled_by | text null | chef / customer |
| cancel_reason | text null | 最多 200 字 |
| last_added_at | timestamptz null | 最近加菜时间 |

- 同一时间只允许一个活动订单（pending/accepted/cooking）。建议用 `active_slot` 生成列/唯一索引，或在事务里加锁；不要只在应用层判断。
- 订单历史最多保留 400 条已完成/已取消订单（沿用旧系统规则）；活动单不能清理。
- 订单编号使用数据库序列，旧数据导入时要把序列推进到旧 `nextNumber` 或 `max(number)+1`，避免撞号。

#### order_items

| 列 | 类型 | 说明 |
| --- | --- | --- |
| id | bigserial | 主键 |
| order_id | text | FK orders(id) ON DELETE CASCADE |
| dish_id | text | 菜品快照 id，不要求外键到 dishes，历史订单不能因菜品删除而丢数据 |
| name / emoji / minutes | 旧字段快照 | 下单时快照 |
| qty | integer | 1–9 |
| position | integer | 展示顺序 |

#### app_meta

- `key` / `value`，可存放 schema 版本、旧数据迁移标记等。

### 3.2 旧数据迁移

- 迁移来源：云服务器当前 `/opt/xiaoliangkou-canteen/data/orders.json` 和 `menu.json`（优先于仓库里的旧快照）。
- 迁移脚本读取旧 JSON，按原 id、订单号、时间、状态、items、note、serveAfterMinutes、取消原因等导入。
- 菜单分类、菜品 id 不变；旧菜品补默认 `image=null / ingredients=[] / calories=null / steps=[]`。
- 旧订单状态只保留已有 5 种状态；未知记录记录日志后跳过，不因单条坏数据阻断整体迁移。
- 迁移必须可重复执行/有迁移标记；第二次执行不能重复插入。
- 部署顺序：备份旧数据 → 启动新 DB/API → 执行迁移 → 校验数量与内容 → 切流。
- 旧系统在新系统验收前继续运行；迁移期间避免两位用户同时下单。

## 4. API 契约

保留旧 API 路径和主要响应结构，降低前端业务迁移成本；后端实现改为 PostgreSQL + Express。

### 4.1 菜单

- `GET /api/menu`
  - 返回 `{ ok: true, categories, dishes, serverTime }`。
  - dishes 增加 `image`、`ingredients`、`calories`、`steps`。
  - 所有菜单写操作同样返回完整菜单和 `serverTime`；前端按 `serverTime` 丢弃乱序到达的旧菜单。
- `POST /api/menu/dishes`、`PATCH /api/menu/dishes/:id`、`DELETE /api/menu/dishes/:id`
  - 保留旧字段和校验。
  - 新增字段： `ingredients`、`calories`、`steps`。
  - 图片：新增/替换使用 `imageData`（data URL），移除使用 `removeImage: true`；不接受客户端直接设置 `image` 路径。同时传两个图片控制字段返回 400。
  - 图片保存在 API 容器 volume 的 `uploads/dishes/`，返回 URL 为 `/uploads/dishes/<随机文件名>`。
  - 图片大小解码后上限 2.5 MB；格式 JPEG/PNG/WebP，按文件内容校验。普通接口 body 仍限制 100 KB；菜品接口可放宽到约 8 MB。
  - 删除/替换/移除菜品图片时清理旧文件；失败时不能留下破坏菜单的半成品。
- `POST/PATCH/DELETE /api/menu/categories`
  - 保持分类排序、有菜品分类不可删、最后一个分类不可删的规则。

### 4.2 订单

- `GET /api/state` → `{ ok, orders, serverTime }`。
- `GET /api/health` → `{ ok, serverTime, db }`（可加 DB 检查）。
- `POST /api/orders` → 创建订单；检查活动订单唯一性；响应含 `{order, orders, serverTime}`。
- `POST /api/orders/:id/items` → 加菜；合并同菜数量，单菜最多 9 份、整单最多 20 道菜；响应含 `serverTime`。
- `PATCH /api/orders/:id` → accept / start / finish / cancel，沿用旧状态机和错误码；响应含 `serverTime`。
- `DELETE /api/orders/history` → 清空历史，保留活动订单；响应含 `serverTime`。
- 订单读/写响应和 SSE `orders` 事件都以 `serverTime` 标识数据版本；前端只应用不比当前状态更旧的数据。
- 订单变更后发 SSE `orders` 事件；菜单变更发 SSE `menu` 事件；连接初始立即发 orders 和 menu。
- PushPlus 通知触发起点和内容沿用旧系统，通知不因数据库/SSE 改动缺失。

### 4.3 AI 与图片

- `GET /api/ai/status` → `{ ok, provider:"deepseek", enabled, configured, model:"deepseek-flash" }`。
- `POST /api/ai/dish-details`
  - 请求：`{ name, description, categoryName, tag, difficulty, minutes }`。
  - 调用 DeepSeek 官方：`https://api.deepseek.com/chat/completions`，`model=deepseek-flash`，`thinking.disabled`，`response_format=json_object`，非流式。
  - 返回：`{ ok:true, ingredients:[{name,amount}], calories, steps:[...] }`。
  - 图片识别（把 image 发给模型）暂不做，后续可增加。
  - 失败时返回稳定 code；不得把 API Key、请求头、上游原始敏感信息返回浏览器或日志。
  - 简单内存限流，例如每 IP 每 10 分钟最多 20 次，防止公网滥用。
- `POST /api/ai/recommend`（v4.3.0）
  - 点餐会话或后厨会话可用；请求 `{ requirements }`，只把当前菜单和用户要求发给模型。
  - 返回 `{ ok:true, summary, recommendations:[{ dishId, reason }] }`；服务端按当前菜单过滤非法 id，最多 4 道。
  - 与菜品生成共用 DeepSeek 配置，但使用独立的进程内限流。
- `GET /uploads/dishes/<filename>` → 只读图片；禁止目录列举和路径穿越。

### 4.4 配置文件

- `NOTIFY_CONFIG_FILE`（默认 `/app/config/notify.json`）：
  - `publicBaseUrl`、`pushplus.enabled`、`pushplus.tokens.{kitchen,customer}`。
- `AI_CONFIG_FILE`（默认 `/app/config/ai.json`）：
  - `provider`、`enabled`、`baseUrl`、`model`、`apiKey`、`timeoutMs`。
- 云上旧系统配置已存在，切流时复制到新部署目录并保持 `600` 权限；绝不写入镜像或 Git。
- 新 `.env` 保存数据库密码、端口等，不进入 Git。

### 4.5 一致性与输入安全

- 所有菜单/订单读接口、写接口和 SSE 数据都带 `serverTime`。前端对全量与写响应做“旧的数据不覆盖新的数据”处理，解决慢 GET/慢响应与 SSE 乱序。
- 前端 API 层会校验 2xx 响应的 `ok`、菜单数组、订单/订单数组和 `serverTime`；缺字段按 `BAD_RESPONSE` 处理，不清购物车、不提示成功。
- 订单提交失败后，前端会用“请求前的订单快照 + 当前服务端状态”对账；新单即使已在响应丢失期间完成/取消，也能从历史订单认领并自动收尾，不会误判失败后重复新建。无法确认时阻止继续提交。
- 未确认的提交会持久化到浏览器 localStorage（15 分钟内有效，异常未来时间或过期记录会被清除）；刷新/后退后再次提交仍会先对账而不是直接加菜。刷新后备注/开饭时间草稿会重置，所以“是否同一提交”按购物车菜品份数判断；对账快照仍保存来源订单 id、份数、备注和开饭时间，用于和服务端订单内容比对，过期 pending 也不会吞掉之后的新下单。
- 文本输入拒绝 NUL 和未配对 UTF-16 代理项；失败请求在检查阶段直接 400，不会消耗订单号。
- 数量、开饭时间、AI 分钟数只接受数值或数字字符串；布尔、数组等返回 400。AI 返回空白热量按 `AI_BAD_RESPONSE`（502）处理，不落成 0。
- 菜单写操作在进程内串行，并复用数据库事务 advisory lock；每次广播的快照都在前一次写完成后读取，保证 SSE 最终事件不落后于数据库。
- PushPlus 配置文件缺失或 JSON 无效时按未启用处理；`/api/notify/status` 的 `enabled` 为 false。

## 5. 前端重构

### 5.1 路由

- `/` → React 点餐页。
- `/kitchen` → React 接单/厨房页。
- `/test` → 保留原纯前端展示页，不调用任何 API，不使用数据库/消息管理。
- `/test` 及其静态资源由 Caddy 直接服务；React 路由不接管该路径。

### 5.2 保留的功能

点餐页：

- 分类筛选、搜索、收藏（localStorage）。
- 购物车、备注、开饭时间、提交订单。
- 活动订单进度、取消待接单订单、加菜。
- 历史/上次订单、「照旧来一份」、开饭庆祝。
- SSE 实时订单/菜单更新。
- 新增菜品图片/默认 Logo、菜品详情弹层、配料、热量、制作方法。

接单页：

- 接单 / 开始做饭 / 开饭 / 取消 / 历史清空、活动订单。
- 菜品和分类管理、搜索筛查。
- 新增图片上传/移除、配料、热量、制作方法、AI 生成按钮。
- 菜单 SSE 实时更新。
- 保留现有深色后厨设计。

展示页：沿用现有 `/test` 纯前端页面，不进入新 API/数据库。

### 5.3 代码要求

- 前端只通过 `/api` 和后端通信；不直接读取 JSON、不连接数据库。
- 不引入远程 CDN 资源；不引入构建期不需要的重型 UI 库。
- 根据 PRD v0.3 实现菜品字段和 AI/图片交互。
- TypeScript 类型覆盖 API 数据、表单状态和 SSE 事件。

## 6. Docker / 部署

### 6.1 镜像

- `backend/Dockerfile`：多阶段构建（Node 20 Alpine 编译 TypeScript → 运行时镜像），运行 `node dist/index.js`。
- `frontend/Dockerfile`：多阶段构建（Node 20 Alpine 执行 Vite build → Caddy 2 Alpine 只拷贝静态产物与 Caddyfile）。
- 使用 `.dockerignore` 排除 node_modules、dist、Git、环境变量和 secrets。
- 镜像 tag 实际为 `xiaoliangkou-api:v4.0.1`、`xiaoliangkou-web:v4.0.1`（本地开发可用 `v4-local`）；部署到 ECS 时保留构建日志和镜像 ID。旧 `v4.0.0` 镜像用于回滚。

### 6.2 Docker Compose

- 服务：`db`（postgres:16-alpine）、`api`、`web`。
- `db`：内部网络，数据 volume，健康检查；不映射 5432。
- `api`：depends_on db healthy，内部 3000，挂载 `config/` 只读 + `uploads/` volume + 迁移时的 legacy data volume。
- `web`：Caddy 监听内部 80，Host 端口通过 `.env` 的 `WEB_PORT` 指定；代理 `/api`、`/uploads` 到 api。
- SSE 反向代理不得缓冲；Caddy `reverse_proxy` 应对 `/api/events` 实时转发。
- 给服务配置 restart policy、健康检查、合理内存限制。
- 不复用、不修改现有“房间”服务的 postgres/caddy/容器和 8080 端口。

### 6.3 部署与切流

1. 在 ECS 上构建并启动新 stack，先用宿主端口 `8788` 验证（`WEB_PORT=8788`），旧 8787 继续服务。
2. 检查新 API、数据库迁移、图片上传、SSE、PushPlus mock/真实发送、AI 真实生成。
3. 备份旧数据库/JSON。
4. 停旧 systemd `xiaoliangkou-canteen`，启动/切换到宿主 `8787`（修改 `.env` 后 `docker compose up -d` 或重新映射端口）。
5. 确认 IP 地址访问、PushPlus 链接、订单和菜单数据正确。
6. 域名 ICP 备案通过后，再切换到域名并考虑 HTTPS（80/443 和证书）。
7. 旧 systemd 保持停止但暂不删除，保留回滚窗口。
8. 切流验收通过后，再归档旧代码与旧 JSON。

上述 1–8 已在 2026-12-19 完成；生产入口为 `http://39.96.217.54:8787`。预发 8788 未被安全组放行，已在 ECS 内网验证后在 8787 切流。实际结果见第 10 节。

## 7. 测试计划

- 后端集成测试：迁移旧数据、菜单 CRUD、订单生命周期、活动单唯一、SSE、通知、图片、AI（DeepSeek mock 和真实调用各一次）。
- 前端 E2E：点餐/接单/菜单管理/菜品详情/图片/AI/SSE；移动与桌面视口。
- Docker 验证：构建两张镜像、Compose 启动、健康检查、容器重启后数据库和上传文件持久化。
- 数据验证：旧订单号、状态、时间、备注、菜品内容迁移后逐项比对；旧 `nextNumber` 不撞号。
- 回归：PushPlus 消息链接、`/test` 独立展示、旧通知流程不丢。

## 8. 分阶段实施

1. 后端与数据库：schema、迁移、API 兼容层、图片、AI、通知、SSE。
2. 前端：React 页面与现有功能迁移，菜品详情/AI/图片。
3. Docker 与 Caddy：构建、编排、环境变量、本地镜像验证。
4. QA 与旧数据迁移演练。
5. ECS 构建镜像、切换、真实 AI 验证、文档与 GitHub 提交。

## 9. 风险与未决事项

- **ICP 备案**：域名目前被阿里云拦截，需账号侧处理。新系统先走 IP。
- **访问控制**：目前没有登录/口令；AI 和上传接口存在公网滥用风险。至少加 AI 限流；更稳妥是加共享访问口令，需后续明确。
- **PushPlus 点餐 token 缺失**：厨房 token 已配置，但点餐角色 token 仍为空；接单/开做/开饭发给点餐方的消息暂不会发送。
- **运行环境内存**：ECS 只有 1.8 GB，需限制容器内存并避免额外构建工具常驻。
- **图片存储**：上传图片在 volume 中，必须纳入备份；不进入 Git。
- **外部 API**：DeepSeek/PushPlus 不可用时，订单/菜单/手动编辑仍需正常工作。
- **数据迁移窗口**：切流时需要短暂停旧服务，避免双写；需提前备份。本次已核对旧数据与快照哈希一致，并复用已验证的预发库。
- **域名切换与 HTTPS**：要看 ICP 和 80/443 安全组，不能阻塞新系统在 IP 上交付。

## 10. 实际实施结果（2026-12-19）

- 前后端代码、PostgreSQL schema、API、图片、AI、PushPlus、旧数据迁移与 `/test` 均已完成。
- 后端集成测试 11/11 通过（含 QA 回归项），前端 `typecheck`/生产构建通过；真实 PostgreSQL 浏览器 E2E 与生产只读验收通过。
- 2026-12-19 多智能体 QA 修复后发布 v4.0.1：修复弱网重复下单/加菜、详情键盘焦点、菜单并发 SSE、旧响应覆盖新状态、NUL/代理项、AI 空热量、畸形 2xx 等问题；详情见 [QA 修复报告](<v4-qa-report-20261219.md>)。
- ECS 上构建镜像：初始发布为 `xiaoliangkou-api:v4.0.0`（149MB）、`xiaoliangkou-web:v4.0.0`（67MB）；QA 修复后升级为 `v4.0.1`。
- 生产部署在 `/opt/xiaoliangkou-v4`，Compose project `xiaoliangkou-v4`，入口 8787；volume 为 `xiaoliangkou-v4_pgdata` 与 `xiaoliangkou-v4_uploads`。
- 从旧系统迁移：分类 5、菜品 18、订单 1（#1006 done）、订单项 3、nextNumber=1007；旧订单号和状态保留。
- `GET /api/ai/status`：已启用，DeepSeek `deepseek-flash`；真实生成已验证（例如番茄牛腩煲返回 10 项配料、680 千卡、7 个步骤）。
- `GET /api/notify/status`：厨房已配置、点餐未配置；未发送真实测试通知。
- 旧 systemd 服务 `xiaoliangkou-canteen` 已停止并禁用开机自启；旧数据和配置备份在 `/opt/legacy-backups`。
- 旧房间服务与 Docker 在部署日 14:24 已被外部移除；本次重装 Docker 26.1.3，仅部署 v4，不重建房间服务。
- 域名 `www.ghfspark.cn` 仍被 ICP 拦截，线上只通过 IP；安全组未放行 8788，预发验证后在 8787 切流。
- 基线备份：`xiaoliangkou-v4-db-20261219-152255.dump`（PostgreSQL custom format）与 `xiaoliangkou-v4-uploads-20261219-152255.tar.gz`。部署和运维命令见 [v4-deployment-runbook.md](<v4-deployment-runbook.md>)。
