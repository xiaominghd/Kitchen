# 小两口食堂 v4 后端

Node.js 20 + TypeScript + Express 5 + PostgreSQL（`pg`）后端。旧的根目录 `server.js`、`menu-store.js`、`notify.js`、`public/`、`data/`、`config/` 保持不动；本目录是新的 API 服务。

## 目录

```text
backend/
  package.json / package-lock.json / tsconfig.json
  src/
    index.ts                  启动入口、数据库检查、优雅退出
    app.ts                    Express 应用、路由、JSON 限额、错误处理
    config.ts                 环境变量与默认配置路径
    errors.ts / logger.ts / types.ts
    db/
      pool.ts                 pg 连接池
      sql.ts                  建表 SQL、订单号序列、schema 版本
      transaction.ts          事务封装
    services/
      menu.ts                 分类/菜品校验与 CRUD
      orders.ts               订单状态机、活动单约束、历史清理、加菜
      images.ts               data URL 解码、真实内容识别、文件读写与清理
      event-hub.ts            SSE 连接与广播
      notify.ts               PushPlus 通知队列
      ai.ts                   DeepSeek 菜品资料生成
      rate-limit.ts           AI 进程内限流
      legacy-migration.ts     旧 menu.json / orders.json 迁移逻辑
    scripts/
      migrate-legacy.ts       迁移 CLI
  tests/
    integration.test.ts       真实 PostgreSQL 集成测试（使用合成旧数据）
```

## 运行环境与脚本

```bash
cd backend
npm ci
npm run build
npm start
```

- `npm run dev`：`tsx watch src/index.ts`
- `npm test`：集成测试；必须提供 `TEST_DATABASE_URL`
- `npm run migrate:legacy`：用 TypeScript 直接执行旧数据迁移
- `npm run migrate:legacy:prod`：构建后执行 `dist/scripts/migrate-legacy.js`

构建只产生 `dist/`，运行期不需要 TypeScript、tsx 等开发依赖。TypeScript 目标为 Node.js 20（已在 Node 20.20.2 的 Alpine 容器中完成构建和测试）。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | API 监听端口 |
| `DATABASE_URL` | 无（必填） | PostgreSQL 连接串 |
| `UPLOAD_DIR` | `./uploads` | 图片根目录，实际文件在 `UPLOAD_DIR/dishes/` |
| `NOTIFY_CONFIG_FILE` | `config/notify.json` | 优先于内置路径；相对路径按当前工作目录解析 |
| `AI_CONFIG_FILE` | `config/ai.json` | 优先于内置路径；相对路径按当前工作目录解析 |
| `LEGACY_DATA_DIR` | 有 `/legacy-data` 时用它，否则 `../data` | 仅供迁移 CLI |
| `TRUST_PROXY` | `1` | 可选。部署在 Caddy 后默认信任一层代理，以便按真实客户端 IP 做 AI 限流；设为 `0` 可关闭 |
| `PUBLIC_BASE_URL` | 无 | 可选。旧通知配置没有 `publicBaseUrl` 时的回退值 |

配置文件默认按 `config/<name>` 查找；本地从 `backend/` 启动时，如果后端目录没有配置，会回退到仓库根目录的 `config/`。Docker 中默认 `cwd=/app`，即 `/app/config/`。

`notify.json`：

```json
{
  "publicBaseUrl": "http://localhost:8787",
  "pushplus": {
    "enabled": true,
    "tokens": { "kitchen": "", "customer": "" }
  }
}
```

`pushplus.apiUrl` 可选，旧逻辑支持它，默认是 `https://www.pushplus.plus/send`。

`ai.json`：

```json
{
  "provider": "deepseek",
  "enabled": true,
  "baseUrl": "https://api.deepseek.com",
  "model": "deepseek-flash",
  "apiKey": "",
  "timeoutMs": 20000
}
```

API Key 只从服务器配置文件读取，不返回浏览器、不写入日志。`provider` 目前只支持 `deepseek`。`AI_CONFIG_FILE` 不存在时 `/api/ai/status` 返回 `enabled=false, configured=false`；配置了 Key 但 `enabled=false` 时返回 `enabled=false, configured=true`，生成接口分别返回 `AI_NOT_CONFIGURED` / `AI_DISABLED`。

## 数据库与启动迁移

服务启动时自动执行幂等 schema 迁移（`CREATE ... IF NOT EXISTS`），并用事务级 advisory lock 避免重复并发建表：

- `categories`、`dishes`、`orders`、`order_items`、`app_meta`
- 分类名 1–16 字；菜名 1–30 字；旧描述/标签/难度/分钟/颜色校验保留
- 菜品新字段：`image`（null 或 `/uploads/dishes/...`）、`ingredients` jsonb、`calories` 整数 0–5000 或 null、`steps` jsonb
- `orders` 使用 `active_slot` 生成列 + 唯一约束 `orders_one_active_unique`，同一时刻只允许一个 `pending/accepted/cooking` 订单
- 订单号来自 PostgreSQL 序列 `order_number_seq`；全新数据库从 1001 开始
- `order_items` 保存下单时快照，`dish_id` 不设外键，删除菜品不丢历史
- 历史最多保留 400 条已完成/已取消订单；创建/加菜/状态变更时清理旧历史，活动单永不清理
- schema 版本存放在 `app_meta.schema_version`

### 旧数据迁移

```bash
DATABASE_URL=postgres://user:pass@host:5432/db \
LEGACY_DATA_DIR=/path/to/old/data \
npm run migrate:legacy
```

迁移脚本读取 `menu.json` 和 `orders.json`：

- 保留分类/菜品/订单 id、订单号、时间、状态、items 快照、备注、serveAfter、取消信息
- 旧菜品补齐 `image=null`、`ingredients=[]`、`calories=null`、`steps=[]`；如果旧菜单已经带有合法的配料/热量/步骤则保留
- 无法识别的订单状态、无有效菜品、时间非法等坏数据记录日志后跳过；多个活动单只导入第一条，避免违反唯一约束
- 订单号序列推进到 `max(旧 nextNumber, max(number)+1)`，且不会倒退
- 旧图片文件不随 JSON 迁移，迁移后的 `image` 统一为 null（旧系统数据没有图片时无影响）
- 完成后写入 `app_meta.legacy_data_import_v1` 标记；重复执行直接返回 `alreadyMigrated=true`，不重复插入
- 迁移函数在独立事务内执行；菜单分类先于菜品，订单先于 items

旧 JSON 只由迁移脚本读取，运行期没有 JSON 持久化。

## API 契约

统一错误格式：`{ "ok": false, "error": "中文提示", "code": "稳定错误码" }`。旧系统的错误码和文案保留。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | `{ok, serverTime, db:{status}}`；数据库不可用时返回 503 |
| GET | `/api/state` | `{ok, orders, serverTime}` |
| GET | `/api/menu` | `{ok, categories, dishes}` |
| POST | `/api/menu/categories` | 新建分类，返回 201 + 完整菜单 |
| PATCH | `/api/menu/categories/:id` | 修改分类 |
| DELETE | `/api/menu/categories/:id` | 删除空分类；使用中/最后一个分类返回 409 |
| POST | `/api/menu/dishes` | 新建菜品，返回 201 + 完整菜单；支持 `imageData` |
| PATCH | `/api/menu/dishes/:id` | 修改菜品；支持 `imageData` / `removeImage` |
| DELETE | `/api/menu/dishes/:id` | 删除菜品并清理图片 |
| POST | `/api/orders` | 创建订单；返回 201 + `{order, orders}` |
| POST | `/api/orders/:id/items` | 加菜、合并同菜数量 |
| PATCH | `/api/orders/:id` | `accept` / `start` / `finish` / `cancel` |
| DELETE | `/api/orders/history` | 清空历史，保留活动单 |
| GET | `/api/events` | SSE：连接后立即推送 `orders`、`menu`，之后广播变更 |
| GET | `/api/notify/status` | PushPlus 启用/角色配置状态，不返回 token |
| GET | `/api/ai/status` | `{ok, provider, enabled, configured, model}` |
| POST | `/api/ai/dish-details` | AI 生成配料/热量/步骤草稿 |
| GET | `/uploads/dishes/:filename` | 只读图片，禁止目录列举和路径穿越 |

### 订单

- 状态：`pending → accepted → cooking → done`；`pending/accepted → cancelled`
- 活动订单唯一，既在事务中串行化创建，也由数据库唯一约束兜底；并发创建只有一个成功
- 创建请求先做旧规则校验（items/备注/开饭时间），再检查活动单；错误码与旧系统一致
- 单菜 1–9 份；一次最多 20 道菜；整单最多 20 道菜；同菜合并
- `cancelledBy` 只在 `chef` / `customer` 时写入，`cancelReason` 最多 200 字
- 响应中的菜名、emoji、分钟数为下单快照；菜品之后被改名/删除不影响历史订单
- 订单号序列在创建成功前不会因“已有活动单”冲突而消耗

### 菜单字段与校验

- 旧字段全部保留；新字段返回并支持保存：`image`、`ingredients`、`calories`、`steps`
- 配料最多 20 项，配料名称必填、名称/用量各最多 30 字；步骤最多 20 步，每步最多 500 字；热量为 0–5000 的整数，空值表示未知
- 分类名称最多 16 字；菜名最多 30 字；做菜时间 1–240；配色必须是两个十六进制颜色
- 客户端不能直接提交 `image` 字段；只接受 `imageData` 或 `removeImage: true`
- 新建菜品未传新字段时使用默认值：`image=null`、`ingredients=[]`、`calories=null`、`steps=[]`
- 新建菜品未传 `minutes` 时沿用旧 API 规则为 10 分钟；数据库列默认值仍为架构文档规定的 30，迁移脚本对旧缺失/非法值回退为 10
- 分类至少保留一个；有菜品的分类不可删除（已用事务锁保证并发删除最后一个分类时只有一次成功）

### 图片

- `imageData` 为标准 Base64 data URL，仅接受 JPEG/PNG/WebP；按真实字节头识别并校验与声明 MIME 一致
- 解码后上限 2.5 MB；普通 JSON body 限 100 KB，仅 `POST/PATCH /api/menu/dishes` 放宽到约 8 MB
- 文件名由服务端随机生成，格式 `img_<uuid>.<jpg|png|webp>`，存入 `UPLOAD_DIR/dishes/`
- 返回 URL 为 `/uploads/dishes/<文件名>`；读取路由只允许受控文件名，禁止目录列表、穿越和任意文件读取
- 替换、移除、删除菜品会清理旧文件（清理前会确认该 URL 已不再被其他菜品引用）；失败不留下新图片或破坏菜单数据
- 响应头包含正确的图片类型、`X-Content-Type-Options: nosniff`；图片 URL 使用长缓存

稳定错误码：`BAD_IMAGE_DATA`、`IMAGE_TOO_LARGE`（413）、`IMAGE_UNSUPPORTED`、`IMAGE_TYPE_MISMATCH`、`IMAGE_FIELD_FORBIDDEN`、`IMAGE_CONTROL_CONFLICT`、`BAD_IMAGE_CONTROL`、`IMAGE_NOT_FOUND`。通用错误码：`BAD_JSON`、`BODY_TOO_LARGE`（413）、`NOT_FOUND`、`INTERNAL_ERROR`。

### SSE

- `GET /api/events`，`Content-Type: text/event-stream`
- 连接后立即推送 `event: orders` 和 `event: menu`；payload 均带 `serverTime`
- 订单变化广播 `orders`（`{orders, serverTime}`），菜单变化广播 `menu`（`{categories, dishes, serverTime}`）
- 25 秒心跳；支持多个客户端；`/api/events` 使用 `X-Accel-Buffering: no`

### PushPlus

通知逻辑从旧 `notify.js` 移植，调用点保持一致：

| 事件 | 角色 | 标题 |
| --- | --- | --- |
| 新订单 | kitchen | `🍚 新订单 #n` |
| 加菜 | kitchen | `🍽️ 她又加菜啦 #n` |
| 接单 | customer | `👨‍🍳 大厨接单啦 #n` |
| 开始做饭 | customer | `🔥 开始做饭啦 #n` |
| 开饭 | customer | `🍽️ 开饭啦！订单 #n` |
| 点餐端/大厨取消 | customer/kitchen | 沿用旧标题与正文 |

通知通过每个角色独立的 Promise 队列异步发送，不阻塞订单 API；配置读取/发送失败只记日志（不记录 token）。`/api/notify/status` 返回 `{provider:"pushplus", enabled, roles:{kitchen:{configured}, customer:{configured}}}`。

### AI

`POST /api/ai/dish-details` 请求：

```json
{ "name": "番茄牛腩", "description": "...", "categoryName": "下饭菜", "tag": "大厨拿手", "difficulty": "进阶", "minutes": 40 }
```

- `name` 必填；仅发送上述菜品文本资料，不发送用户/订单数据或图片
- 官方请求地址为 `${baseUrl}/chat/completions`，默认 `baseUrl=https://api.deepseek.com`
- 默认 `model=deepseek-flash`，`thinking.type=disabled`，`response_format.type=json_object`，`max_tokens=2048`，`stream=false`
- 成功：`{ok:true, ingredients:[{name,amount}], calories, steps:[...]}`
- 错误码稳定：`AI_NOT_CONFIGURED`、`AI_DISABLED`（503）、`AI_TIMEOUT`（504）、`AI_UPSTREAM_ERROR`、`AI_BAD_RESPONSE`（502）、`AI_RATE_LIMITED`（429，带 `Retry-After`）、`BAD_AI_REQUEST`（400）
- 不返回上游响应体、请求头、API Key；服务端日志也只记录状态/错误类型
- 默认每个 IP 每 10 分钟 20 次，进程内存固定窗口；多实例部署时需要改成共享限流（当前单实例 Compose 适用）

### 安全

- 默认启用 `helmet` 安全头；不启用 CORS（前端与 API 同源，由 Caddy 代理）
- 默认不放开 `Access-Control-Allow-Origin: *`
- JSON 方法只接受对象，数组/原始值返回 `BAD_JSON`
- 错误响应不返回堆栈；未知 500 不返回内部错误信息
- 上传目录只通过受控 GET 路由访问，未挂载 `express.static`
- 本次未增加登录/口令系统（按任务范围）；公网暴露时需评估后续访问控制

## 测试

集成测试使用真实 PostgreSQL，创建独立随机 schema，测试结束删除该 schema；不会触碰已有表或 Docker 端口。测试夹具全部是合成数据，不读取仓库真实 `data/`。

```bash
# 示例；请使用隔离的临时 PostgreSQL
export TEST_DATABASE_URL=postgres://user:pass@127.0.0.1:55432/test_db
npm test
```

覆盖：

- 健康检查、通知/AI 状态、安全头、JSON 限额、错误码
- 旧数据迁移、字段保留、坏数据跳过、重复执行、序列推进
- 菜单/分类 CRUD、旧校验、配料/热量/步骤
- 订单创建/加菜合并/状态机/并发唯一活动单/订单号/历史 400 条/清空历史
- SSE 初始推送与多客户端广播
- PushPlus mock 全部触发点及上游失败不影响主流程
- 图片上传/读取/替换/移除/删除清理、真实格式校验、2.5 MB / 100 KB / 8 MB 限额、路径穿越、目录列举
- AI mock 成功、上游失败、超时、响应解析/结构错误、限流、未配置、未启用
- 最后一个分类不可删（含并发）与历史订单快照

当前验证结果：测试 10/10 通过；Node 20.20.2 容器内构建和测试通过。迁移 CLI 另以独立数据库、合成旧数据跑过首次导入和重复导入。

## 已知边界/风险

1. 无登录/口令，菜单管理、图片上传、AI、订单接口和旧系统一样没有身份校验；AI 已有限流，图片/订单没有额外配额。API 不应直接暴露到公网；`TRUST_PROXY` 默认信任一层 Caddy，如果绕过 Caddy 直接访问，请设为 `0`，否则客户端可伪造 `X-Forwarded-For` 绕过按 IP 的 AI 限流。
2. DeepSeek/PushPlus 真实调用未在交付验证中使用真实 Key；由 mock 上游测试。上线前需使用部署机安全配置做真实连通性验证。
3. AI 限流为单进程内存，重启清零，多实例不共享。
4. 图片按文件签名校验类型和声明 MIME，不做完整图像重编码、尺寸解析或恶意内容扫描；不会执行 SVG/HTML，但仍建议只允许可信管理员上传。
5. 上传文件清理是 best-effort：崩溃/磁盘异常可能残留孤立文件，但不会破坏菜单数据；孤立文件可后续单独清理。
6. 旧数据迁移不迁移图片文件，迁移后旧菜品图片统一为 null；旧菜品的配料/热量/步骤若存在且合法则保留。
7. 迁移历史数据会全部导入；之后订单写入才按 400 条上限清理，切换前应确认旧历史规模。
8. 仅实现了当前 schema 的幂等初始迁移，没有 down migration/复杂版本演进框架。
9. 没有 CORS；若未来前端独立域名开发，应通过 Vite/Caddy 代理而不是放开 `*`。
10. 未包含 Dockerfile/Compose/Caddyfile（按任务要求留给后续 infra agent）。
