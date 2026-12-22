# HelloKitchen v4 后端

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
      ai.ts                   DeepSeek 菜品资料生成、菜谱草稿整理
      recipe-source.ts        分享链接读取、SSRF 防护、HTML/JSON-LD 菜谱提取
      recipe-submissions.ts   分享菜谱草稿、后厨审核/退回、按桌隔离
      access.ts               点餐的地方、成员/个人专属码、访问码、会话和管理密码
      rate-limit.ts           AI / 登录 / 访问码 / 临时码的进程内限流
      legacy-migration.ts     旧 menu.json / orders.json 迁移逻辑
    validation.ts             文本、ID、严格数字校验
    scripts/
      migrate-legacy.ts       迁移 CLI
  tests/
    integration.test.ts       真实 PostgreSQL 集成测试（使用合成旧数据）
    recipe-source.test.ts     分享链接解析、SSRF、HTML 提取与 AI 草稿单元测试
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
- `npm run test:unit`：分享链接读取与菜谱草稿单元测试（不需要数据库）
- `npm run migrate:legacy`：用 TypeScript 直接执行旧数据迁移
- `npm run migrate:legacy:prod`：构建后执行 `dist/scripts/migrate-legacy.js`

构建只产生 `dist/`，运行期不需要 TypeScript、tsx 等开发依赖。TypeScript 目标为 Node.js 20（已在 Node 20.20.2 的 Alpine 容器中完成构建和测试）。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | API 监听端口 |
| `DATABASE_URL` | 无（必填） | PostgreSQL 连接串 |
| `UPLOAD_DIR` | `./uploads` | 图片根目录；菜品图片在 `UPLOAD_DIR/dishes/`，用餐照片在 `UPLOAD_DIR/orders/` |
| `NOTIFY_CONFIG_FILE` | `config/notify.json` | 优先于内置路径；相对路径按当前工作目录解析 |
| `AI_CONFIG_FILE` | `config/ai.json` | 优先于内置路径；相对路径按当前工作目录解析 |
| `LEGACY_DATA_DIR` | 有 `/legacy-data` 时用它，否则 `../data` | 仅供迁移 CLI |
| `TRUST_PROXY` | `1` | 可选。部署在 Caddy 后默认信任一层代理，以便按真实客户端 IP 做 AI 限流；设为 `0` 可关闭 |
| `PUBLIC_BASE_URL` | 无 | 可选。旧通知配置没有 `publicBaseUrl` 时的回退值 |
| `ADMIN_PASSWORD` | 无 | 可选。后厨管理密码初始值（至少 6 位）；只在数据库还没有管理密码时写入，之后不会覆盖 |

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

- `categories`、`dishes`、`orders`、`order_items`、`order_photos`、`recipe_submissions`、`app_meta`
- 访问控制表：`dining_tables`（点餐的地方）、`users`（成员、个人专属码、主理人、停用）、`memberships`（成员在每个地方是否后厨）、`access_codes`（旧长期码/临时码）、`order_sessions`（点餐会话，可关联访问码或成员）、`admin_sessions`（旧管理密码会话）；默认创建一个 `home` / “小两口食堂”
- 分类名 1–16 字；菜名 1–30 字；旧描述/标签/难度/分钟/颜色校验保留
- 菜品新字段：`image`（null 或 `/uploads/dishes/...`）、`ingredients` jsonb、`calories` 整数 0–5000 或 null
- `dishes.steps` 是后厨做法步骤（jsonb 字符串数组）：点餐端菜单接口 `/api/menu` 和 SSE 仍不返回它；后厨编辑接口、AI 菜品资料生成和后厨单个菜品详情接口会读写/返回它
- `orders` 新增 `table_id`（迁移时旧订单全部归入 `home`）；`active_slot` 生成列 + 唯一索引 `orders_one_active_table_unique`，**每个地方**同一时刻允许一个 `pending/accepted/cooking` 订单
- `orders` 新增用餐记录字段：`title`（订单名称，≤30 字）、`rating`（1–5 或 null）、`review`（≤300 字）；`order_photos` 保存每单最多 6 张用餐照片的文件名和顺序
- v4.6 起订单表增加用餐记录并创建 `order_photos`；v4.8 起 schema version 为 4，新增 `recipe_submissions`（分享菜谱草稿、来源、审核状态与已上架菜品 id）
- v4.9 起 schema version 为 5：新增 `users`、`memberships`；`order_sessions` 可关联 `user_id`；`orders` 新增 `created_by_user_id` / `created_by_name` 下单人快照。旧菜单、订单、访问码和管理密码保留
- 升级时会删除旧约束 `orders_one_active_unique` 并创建按 `table_id` 的新唯一索引；迁移可重复执行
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
- 旧菜品补齐 `image=null`、`ingredients=[]`、`calories=null`，保留合法的配料/热量；旧制作方法不再导入
- 无法识别的订单状态、无有效菜品、时间非法等坏数据记录日志后跳过；多个活动单只导入第一条，避免违反唯一约束
- 订单号序列推进到 `max(旧 nextNumber, max(number)+1)`，且不会倒退
- 旧图片文件不随 JSON 迁移，迁移后的 `image` 统一为 null（旧系统数据没有图片时无影响）
- 完成后写入 `app_meta.legacy_data_import_v1` 标记；重复执行直接返回 `alreadyMigrated=true`，不重复插入
- 迁移函数在独立事务内执行；菜单分类先于菜品，订单先于 items

旧 JSON 只由迁移脚本读取，运行期没有 JSON 持久化。

## API 契约

统一错误格式：`{ "ok": false, "error": "中文提示", "code": "稳定错误码" }`。旧系统的错误码和文案保留。

所有菜单/订单读接口、写接口和 SSE 数据都带 `serverTime`。前端用它丢弃乱序到达的旧数据；前端 API 层还会校验 2xx 响应中的 `ok`、菜单数组、订单/订单数组和 `serverTime`，缺字段按 `BAD_RESPONSE` 处理。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 公开。`{ok, serverTime, db:{status}}`；数据库不可用时返回 503 |
| GET | `/api/entry/tables` | 公开。入口页使用的点餐地方列表（只含 id/name/emoji/position） |
| GET | `/api/auth/session` | 公开。当前浏览器的点餐会话、后厨会话状态、管理密码是否已配置，以及当前账号的 `kitchen` 权限 |
| POST | `/api/auth/redeem` | 公开 + 限流。`{tableId, code}` 用个人专属码或旧访问码/临时码进入，写入 HttpOnly 点餐 Cookie |
| POST | `/api/auth/admin/setup` | 公开 + 限流。首次设置后厨管理密码并登录；已设置则 409 |
| POST | `/api/auth/admin/login` | 公开 + 限流。管理密码登录，写入 HttpOnly 后厨 Cookie |
| POST | `/api/auth/logout` | `{scope: "order" \| "admin" \| "all"}` |
| GET | `/api/admin/members` | 主理人/旧管理密码。成员列表和可直接分配的地方 |
| POST | `/api/admin/members` | 主理人/旧管理密码。新增成员：`{name, isAdmin?, places:[{tableId,isChef}]}`，返回自动生成的个人专属码 |
| PATCH/DELETE | `/api/admin/members/:id` | 主理人/旧管理密码。改名、主理人、停用/启用、替换地方身份；删除成员 |
| POST | `/api/admin/members/:id/reset-code` | 主理人/旧管理密码。重置个人专属码，并让该成员的现有会话立即失效 |
| GET | `/api/access/overview` | 主理人/旧管理密码。地方、旧访问码、临时码默认时长 |
| POST/PATCH/DELETE | `/api/access/tables[/:id]` | 主理人/旧管理密码。新增/改名/删除点餐的地方（有订单不能删，至少保留一个） |
| PATCH | `/api/access/settings` | 主理人/旧管理密码。修改临时码默认时长（1–720 小时） |
| POST/DELETE | `/api/access/codes[/:id]` | 主理人/旧管理密码。新增旧长期码/临时码，撤销访问码（会话立即失效） |
| GET/POST/DELETE | `/api/my/codes[/:id]` | 点餐成员（含旧长期码持有人）。查看/派出/撤销本桌临时码；临时码持有人 403 |
| GET | `/api/recipe-submissions` | 点餐会话。自己这一桌分享的菜谱草稿和审核状态 |
| POST | `/api/recipe-submissions` | 点餐会话 + 限流。`{source, note?}`，读取链接并生成菜谱草稿；返回 201 |
| GET | `/api/admin/recipe-submissions` | 后厨。全部分享，待审核优先 |
| POST | `/api/admin/recipe-submissions/:id/reject` | 后厨。退回待审核分享，可带 `note`（≤300 字） |
| GET | `/api/state` | 点餐会话按当前地方过滤；仅旧管理密码会话（没有个人点餐会话时）看到全部；响应带桌面 `tableId` |
| GET | `/api/admin/state` | 后厨侧：主理人看全部；按地方的后厨只看自己负责地方的订单 |
| GET | `/api/menu` | 已登录的点餐会话或后厨会话；`{ok, categories, dishes, serverTime}`；点餐端菜单不返回 `steps` |
| GET | `/api/menu/dishes/:id` | 后厨身份（主理人或按地方的后厨）。单个菜品详情 `{ok, dish}`，包含 `steps` 做法步骤 |
| POST | `/api/menu/categories` | 新建分类，返回 201 + 完整菜单（含 `serverTime`） |
| PATCH | `/api/menu/categories/:id` | 修改分类，返回完整菜单（含 `serverTime`） |
| DELETE | `/api/menu/categories/:id` | 删除空分类；使用中/最后一个分类返回 409 |
| POST | `/api/menu/dishes` | 新建菜品，返回 201 + 完整菜单；支持 `imageData`、`steps`；可选 `recipeSubmissionId`，携带时把对应分享标记为已上架 |
| PATCH | `/api/menu/dishes/:id` | 修改菜品；支持 `imageData` / `removeImage` / `steps` |
| DELETE | `/api/menu/dishes/:id` | 删除菜品并清理图片 |
| POST | `/api/orders` | 创建订单；记录当前点餐成员（或旧访问码标签）为下单人；返回 201 + `{order, orders, serverTime}` |
| POST | `/api/orders/:id/items` | 加菜、合并同菜数量 |
| PATCH | `/api/orders/:id` | 点餐会话或后厨会话：`cancel` / 后厨的 `accept`、`start`、`finish`；点餐会话只能取消自己的订单 |
| PATCH | `/api/orders/:id/record` | 点餐会话：保存订单名称、1–5 星评分和用餐记录文字 |
| POST | `/api/orders/:id/photos` | 点餐会话：上传一张用餐照片（`imageData`，每单最多 6 张） |
| DELETE | `/api/orders/:id/photos/:photoId` | 点餐会话：删除一张用餐照片并清理文件 |
| GET | `/api/orders/:id/photos/:photoId` | 该单所属餐桌的点餐会话或后厨会话：读取用餐照片 |
| POST | `/api/orders/:id/title-suggestion` | 点餐会话：AI 根据这一单的菜品生成订单名称建议，不自动保存 |
| PATCH | `/api/admin/orders/:id` | 后厨身份。`accept` / `start` / `finish` / `cancel`；按地方的后厨只能操作自己负责的订单 |
| DELETE | `/api/orders/history` | 主理人/旧管理密码。清空历史，保留活动单 |
| GET | `/api/events` | SSE：连接后立即推送订单和菜单；点餐会话只收到本桌订单，之后按桌过滤广播 |
| GET | `/api/admin/events` | 后厨 SSE：主理人收到全部订单；按地方的后厨只收到自己负责地方的订单 |
| GET | `/api/notify/status` | 后厨。PushPlus 启用/角色配置状态，不返回 token |
| GET | `/api/ai/status` | 后厨。`{ok, provider, enabled, configured, model}` |
| POST | `/api/ai/dish-details` | 后厨。AI 生成简介/配料/热量草稿 |
| POST | `/api/ai/recommend` | 点餐会话或后厨会话。输入要求，AI 只从当前菜单里推荐菜品 |
| GET | `/uploads/dishes/:filename` | 公开只读图片，禁止目录列举和路径穿越 |

除表里标注“公开”的接口外，`/api/*` 都要带有效的点餐会话或旧管理密码会话 Cookie：
- 管理动作（菜单写、成员、访问码、菜谱审核、通知/AI 状态、后厨 AI 生成、清空历史、`/api/access/*`、`/api/admin/members*`）需要主理人或旧管理密码。
- 后厨工作台（`/api/admin/state`、`/api/admin/events`、`/api/admin/orders/:id`、`/api/menu/dishes/:id`）需要主理人或按地方的“后厨”身份；按地方的后厨只看/操作自己负责地方的订单。点餐端的 AI 推荐允许点餐会话或后厨会话。
- 分享菜谱的提交/列表只允许点餐会话，按 `table_id` 隔离；临时码客人也可以分享。只有主理人/旧管理密码能在后厨查看和处理全部分享；按地方的大厨不能进入菜谱审核。草稿不会通过菜单接口或 SSE 下发给点餐端，只有真正创建菜品后才进入菜单。
- 订单名称、评分、文字、上传/删除照片和 AI 起名只允许这张订单所属餐桌的点餐会话；后厨可以读取照片和记录，但不能修改。用餐照片 URL 不是公开静态地址，必须带有效会话；后厨身份按自己负责的地方读取，主理人可读全部。
- 点餐会话只能看/操作自己当前地方的订单和菜单；临时码会话不能派发临时码，也不能推进订单进度。个人专属码会话如果在该地方有后厨身份，可以通过后厨接口处理自己负责地方的订单。
- 后厨管理密码和点餐会话仍各用一个 HttpOnly、SameSite=Lax Cookie；HTTPS 部署时自动加 Secure。

### 菜谱分享与审核

- 点餐端 `POST /api/recipe-submissions` 接收 `{source, note?}`：`source` 可以是纯链接，也可以是 App 复制出的整段分享文字（会提取第一个 http/https 链接，剩余文字作为分享线索）。
- 读取只针对公开 HTML：不执行 JS、不带 Cookie/Authorization；解析标题、摘要、JSON-LD `Recipe` 和可见正文，正文超过 9000 字只传前段给 AI；响应最大 4 MB、解压后 8 MB、最多 5 次跳转、单次 12 秒。
- 小红书公开详情页额外读取 `window.__INITIAL_STATE__`：从最终 URL 取 24 位 noteId，只读修复裸 `undefined` 后解析，并提取目标笔记的 `title`/`desc`；不执行页面脚本，不读取视频画面/字幕。页面没有可用标题正文时仍按分享文字/补充说明兜底。
- SSRF：仅 http/https + 80/443；拒绝 URL 凭据；DNS 解析结果落在回环、私网、链路本地、保留或 IPv4 映射地址时拒绝；连接钉住已解析地址，重定向重新检查。IPv4/IPv6 分表检查，避免 `::ffff:0:0/96` 误伤正常公网 IPv4。
- 网页读取失败（401/403/429/超时/非 HTML/内容过少）且有分享文字或补充说明时，使用它们生成草稿并写 `importWarning`；没有兜底内容时返回 422 `SOURCE_UNREADABLE`。
- AI 草稿只会映射到现有分类；不存在的分类返回空分类。分类、菜名、配料、热量、步骤、时间、难度按菜品字段规则校验；`calories` 可为 null。
- `recipe_submissions` 状态：`pending_review` → `published`（成功创建菜品）或 `rejected`（后厨退回）。发布在 `POST /api/menu/dishes` 的同一个事务内校验并更新；同一份分享只能成功上架一次，重复返回 409 `RECIPE_SUBMISSION_REVIEWED`。
- 点餐端看到的状态：`pending_review`、`published`、`rejected`；已处理记录不能再次上架。删除已上架菜品时 `published_dish_id` 置空，分享历史保留。
- 提交接口按 IP + 餐桌限流（10 分钟 8 次）；同一桌待审核数量上限 30；源文本经过 NUL/孤立代理项清理，AI 返回仍严格校验。
- 分享菜谱不会主动推送 PushPlus，也不会产生订单；审核上架后的新菜通过现有菜单 SSE 更新到点餐页。

### 订单

- 状态：`pending → accepted → cooking → done`；`pending/accepted → cancelled`
- 活动订单按点餐的地方唯一，既在事务中串行化创建，也由数据库唯一索引兜底；同一桌并发创建只有一个成功，不同桌可以同时存在活动单
- 创建请求先做旧规则校验（items/备注/开饭时间），再检查活动单；错误码与旧系统一致
- 单菜 1–9 份；一次最多 20 道菜；整单最多 20 道菜；同菜合并
- `cancelledBy` 只在 `chef` / `customer` 时写入，`cancelReason` 最多 200 字
- 响应中的菜名、emoji、分钟数为下单快照；菜品之后被改名/删除不影响历史订单
- 订单响应新增 `tableId`；`listOrders` 关联出 `tableName`。点餐会话没有权限访问别桌的订单，按 `ORDER_NOT_FOUND` 处理
- 每单包含 `title`、`rating`、`review`、`photos`（`{id,url}`）；旧订单默认空标题、无评分、空文字和空照片
- 订单名称/评分/文字/照片只允许点餐方在自己桌上的订单里修改；已取消订单不能再改（`ORDER_CANCELLED`，409）。后厨可通过小票或历史订单页只读查看
- 订单名称 ≤30 字（换行折叠为空格），评分 1–5 或 null，文字 ≤300 字，照片最多 6 张；错误码 `BAD_ORDER_TITLE`、`BAD_ORDER_RATING`、`BAD_ORDER_REVIEW`、`BAD_ORDER_RECORD`、`PHOTO_LIMIT`（409）、`PHOTO_NOT_FOUND`（404）
- 清空历史时删除历史订单对应的用餐照片文件；自动保留 400 条历史时的旧照片文件目前不做回收（best-effort）
- 订单号序列在创建成功前不会因“已有活动单”冲突而消耗
- 备注、取消原因、菜品 id/路径 id 等文本拒绝 NUL（`\u0000`）和未配对 UTF-16 代理项；失败请求在分配订单号前直接 400
- `qty`、`serveAfterMinutes`、AI `minutes` 只接受数值或数字字符串；布尔、数组等返回 400

### 菜单字段与校验

- 旧字段全部保留；新字段返回并支持保存：`image`、`ingredients`、`calories`；`description` 作为菜品简介展示
- 配料最多 20 项，配料名称必填、名称/用量各最多 30 字；热量为 0–5000 的整数，空值表示未知；简介最多 200 字
- `steps` 只用于后厨：最多 20 步，每步不超过 500 字；空步骤会被跳过；`/api/menu` 不返回，`GET /api/menu/dishes/:id` 返回
- 分类名称最多 16 字；菜名最多 30 字；做菜时间 1–240；配色必须是两个十六进制颜色
- 名称/简介/标签等文本拒绝 NUL 和未配对 UTF-16 代理项；数据库不接受 NUL，API 不再返回 500
- AI 返回空白热量字符串、缺少简介或缺少做法步骤时按 `AI_BAD_RESPONSE`（502）处理，不会落成 0
- 客户端不能直接提交 `image` 字段；只接受 `imageData` 或 `removeImage: true`
- 新建菜品未传新字段时使用默认值：`image=null`、`ingredients=[]`、`calories=null`、`steps=[]`、`description=''`
- 新建菜品未传 `minutes` 时沿用旧 API 规则为 10 分钟；数据库列默认值仍为架构文档规定的 30，迁移脚本对旧缺失/非法值回退为 10
- 分类至少保留一个；有菜品的分类不可删除（已用事务锁保证并发删除最后一个分类时只有一次成功）

### 图片

- `imageData` 为标准 Base64 data URL，仅接受 JPEG/PNG/WebP；按真实字节头识别并校验与声明 MIME 一致
- 解码后上限 2.5 MB；普通 JSON body 限 100 KB，仅 `POST/PATCH /api/menu/dishes` 和 `POST /api/orders/:id/photos` 放宽到约 8 MB
- 文件名由服务端随机生成，格式 `img_<uuid>.<jpg|png|webp>`，存入 `UPLOAD_DIR/dishes/`；用餐照片格式 `photo_<uuid>.<jpg|png|webp>`，存入 `UPLOAD_DIR/orders/`
- 菜品图片返回 URL 为 `/uploads/dishes/<文件名>`；用餐照片返回 `/api/orders/<订单 id>/photos/<照片 id>`，必须经过会话权限校验
- 读取路由只允许受控文件名，禁止目录列表、穿越和任意文件读取；照片文件不允许直接通过 `/uploads` 访问
- 替换、移除、删除菜品会清理旧文件（清理前会确认该 URL 已不再被其他菜品引用）；删除用餐照片/清空历史会清理照片文件；失败不留下新图片或破坏订单数据
- 响应头包含正确的图片类型、`X-Content-Type-Options: nosniff`；菜品图片 URL 使用长缓存，用餐照片使用 `/api` 的 no-store

稳定错误码：`BAD_IMAGE_DATA`、`IMAGE_TOO_LARGE`（413）、`IMAGE_UNSUPPORTED`、`IMAGE_TYPE_MISMATCH`、`IMAGE_FIELD_FORBIDDEN`、`IMAGE_CONTROL_CONFLICT`、`BAD_IMAGE_CONTROL`、`IMAGE_NOT_FOUND`。通用错误码：`BAD_JSON`、`BODY_TOO_LARGE`（413）、`NOT_FOUND`、`INTERNAL_ERROR`。

### SSE

- `GET /api/events`，`Content-Type: text/event-stream`
- 连接后立即推送 `event: orders` 和 `event: menu`；payload 均带 `serverTime`
- 订单变化广播 `orders`（`{orders, serverTime}`），菜单变化广播 `menu`（`{categories, dishes, serverTime}`）
- 菜单写操作在进程内串行并复用事务 advisory lock，广播在读取提交后的快照之后进行；并发更新的最后一条事件不落后于数据库
- 25 秒心跳；支持多个客户端；`/api/events` 使用 `X-Accel-Buffering: no`

### PushPlus

通知逻辑从旧 `notify.js` 移植，调用点保持一致：

| 事件 | 角色 | 标题 |
| --- | --- | --- |
| 新订单 | kitchen | `🍚 新订单 #n · 桌名` |
| 加菜 | kitchen | `🍽️ 加菜啦 #n · 桌名` |
| 接单 | customer | `👨‍🍳 大厨接单啦 #n` |
| 开始做饭 | customer | `🔥 开始做饭啦 #n` |
| 开饭 | customer | `🍽️ 开饭啦！订单 #n` |
| 点餐方取消 | kitchen | `🙋 点餐方取消了订单 #n · 桌名` |
| 后厨取消 | customer | `😥 大厨取消了订单 #n` |

通知通过每个角色独立的 Promise 队列异步发送，不阻塞订单 API；配置读取/发送失败只记日志（不记录 token）。`/api/notify/status` 返回 `{provider:"pushplus", enabled, roles:{kitchen:{configured}, customer:{configured}}}`。配置文件缺失、JSON 无效或顶层不是对象时按禁用处理，`enabled` 为 false。

### AI

`POST /api/ai/dish-details` 请求：

```json
{ "name": "番茄牛腩", "description": "...", "categoryName": "下饭菜", "tag": "大厨拿手", "difficulty": "进阶", "minutes": 40 }
```

- `name` 必填；仅发送上述菜品文本资料，不发送用户/订单数据或图片
- 官方请求地址为 `${baseUrl}/chat/completions`，默认 `baseUrl=https://api.deepseek.com`
- 默认 `model=deepseek-flash`，`thinking.type=disabled`，`response_format.type=json_object`，`max_tokens=2048`，`stream=false`
- 成功：`{ok:true, description, ingredients:[{name,amount}], calories, steps}`
- `description` 为简介（1–2 句、不超过 80 字，服务端上限 200 字）；`steps` 为 3–12 步做法（服务端上限 20 步、每步 500 字）；`AI_BAD_RESPONSE` 也覆盖缺少简介或缺少做法的情况
- 后厨 AI 生成的结果只回填表单；点餐端详情不展示做法
- 错误码稳定：`AI_NOT_CONFIGURED`、`AI_DISABLED`（503）、`AI_TIMEOUT`（504）、`AI_UPSTREAM_ERROR`、`AI_BAD_RESPONSE`（502）、`AI_RATE_LIMITED`（429，带 `Retry-After`）、`BAD_AI_REQUEST`（400）
- 不返回上游响应体、请求头、API Key；服务端日志也只记录状态/错误类型
- 默认每个 IP 每 10 分钟 20 次，进程内存固定窗口；多实例部署时需要改成共享限流（当前单实例 Compose 适用）

`POST /api/ai/recommend` 请求：

```json
{ "requirements": "想吃低卡的简餐" }
```

- 需要有效的点餐会话或后厨会话；`requirements` 必填，1–200 字
- 只把当前菜单（菜名、分类、简介、标签、难度、时间、热量、配料名）和用户要求发给模型，不发送用户/订单/图片数据
- 系统提示要求模型只能从菜单里选 1–4 道菜，返回 `{summary, recommendations:[{dishId, reason}]}`；服务端按当前菜单校验 id、去重并限制数量
- 成功：`{ok:true, summary, recommendations:[{dishId, reason}]}`；未知 id 会被过滤，过滤后一个有效推荐都没有时返回 `AI_BAD_RESPONSE`（502）
- 请求校验失败返回 `BAD_AI_REQUEST`（400）；限流单独计数，默认每个 IP 每 10 分钟 20 次，返回 `AI_RATE_LIMITED`（429，带 `Retry-After`）
- 与菜品生成接口共用 DeepSeek 配置和错误码，但不使用同一个限流池

`POST /api/orders/:id/title-suggestion`：

- 只有这张订单所属餐桌的点餐会话可以调用；后厨、别桌和匿名请求分别返回 403 / 404 / 401
- 只把这一单的菜名和数量发给模型；系统提示要求生成 2–12 个字的简短中文标题，返回 `{title}`；服务端再按 1–30 字和 Unicode 合法性校验
- 成功：`{ok:true, title}`；只返回建议，不自动保存。缺少 `title` 或标题不合法按 `AI_BAD_RESPONSE`（502）处理
- 已取消订单返回 `ORDER_CANCELLED`（409）；使用独立的 20 次/10 分钟/IP 限流

### 安全

- 默认启用 `helmet` 安全头；不启用 CORS（前端与 API 同源，由 Caddy 代理）
- 默认不放开 `Access-Control-Allow-Origin: *`
- JSON 方法只接受对象，数组/原始值返回 `BAD_JSON`
- 错误响应不返回堆栈；未知 500 不返回内部错误信息
- 上传目录只通过受控 GET 路由访问，未挂载 `express.static`
- 点餐会话 Cookie：HttpOnly、SameSite=Lax、Path=/；HTTPS 下自动 Secure。会话 token 在数据库中只保存 SHA-256 哈希
- 管理密码：scrypt 加随机盐，存 `app_meta.admin_auth`；登录/设置、点餐进入、临时码派发都有进程内限流。旧管理密码保留为恢复凭据，个人主理人可以管理
- 访问码以 8 位字母数字明文保存（跳过易混淆字符），管理员和同桌长期码持有人需要能查看/复制；撤销访问码会级联删除其会话
- 个人专属码同样以 8 位明文保存在 `users.code`，由主理人创建、查看和复制；重置/停用/删除会让该成员的现有会话失效。它和旧访问码一样只适合熟人，不是正式账号密码
- 临时码到期时间存在 `access_codes.expires_at`；会话到期时间取“30 天”和“码到期时间”的较早值；个人专属码会话固定最多 30 天
- 主理人是全局角色（`users.is_admin`），按地方的后厨是 `memberships.is_chef`；还没有自助注册、找回密码、审计日志或每个地方单独的主理人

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
- 菜单/分类 CRUD、旧校验、配料/热量/简介/做法、后厨单菜详情权限
- 订单创建/加菜合并/状态机/并发唯一活动单/订单号/历史 400 条/清空历史
- SSE 初始推送与多客户端广播
- PushPlus mock 全部触发点及上游失败不影响主流程
- 图片上传/读取/替换/移除/删除清理、真实格式校验、2.5 MB / 100 KB / 8 MB 限额、路径穿越、目录列举
- AI mock 成功、上游失败、超时、响应解析/结构错误、缺少简介/做法、限流、未配置、未启用
- AI 帮我选：点餐会话权限、成功推荐、空要求校验、非法菜品 id 过滤后的失败响应
- 最后一个分类不可删（含并发）与历史订单快照
- 访问码权限：长期码/临时码、码与桌匹配、默认时长与上下限、按桌隔离订单和 SSE、临时码不能管理订单、撤销码立即失效、后厨登录/退出
- 成员账号：个人专属码进入、主理人/按地方后厨权限、订单下单人、停用/启用、重置专属码、删除后保留订单快照、跨地方用餐照片权限
- 用餐记录：订单名称/评分/文字校验、点餐方权限与跨桌隔离、后厨只读、最多 6 张照片、照片鉴权读取/删除/清空历史清理、AI 起名不自动保存与失败结构

当前验证结果：测试 15/15 通过（本轮另验证了 v4 → v5 schema 升级：旧访问码会话、旧订单保留，新表/新列/约束齐全且可重复执行）。

## 已知边界/风险

1. 成员账号是熟人模式：个人专属码明文存储，没有自助注册/找回密码/审计；主理人是全局角色，菜单所有地方共用；旧长期码不会自动转成员。`/api/entry/tables` 和 `/api/auth/session` 是公开的（只暴露桌名、会话状态和当前账号的 `kitchen` 权限），图片 `/uploads/dishes/*` 也仍可凭 URL 读取。`TRUST_PROXY` 默认信任一层 Caddy，如果绕过 Caddy 直接访问，请设为 `0`，否则客户端可伪造 `X-Forwarded-For` 绕过按 IP 的限流。
2. DeepSeek/PushPlus 真实调用未在交付验证中使用真实 Key；由 mock 上游测试。上线前需使用部署机安全配置做真实连通性验证。
3. AI 限流为单进程内存，重启清零，多实例不共享；AI 起名、AI 帮我选和菜品资料生成各有独立限流池。
4. 图片按文件签名校验类型和声明 MIME，不做完整图像重编码、尺寸解析或恶意内容扫描；不会执行 SVG/HTML。菜品图片仍由后厨上传，用餐照片允许点餐方上传，均受 2.5 MB 上限和会话权限限制。
5. 上传文件清理是 best-effort：崩溃/磁盘异常可能残留孤立文件，但不会破坏订单/菜单数据；自动裁剪超过 400 条的旧历史时，旧用餐照片文件暂不自动回收；孤立文件可后续单独清理。
6. 旧数据迁移不迁移图片文件，迁移后旧菜品图片统一为 null；旧菜品的配料/热量若存在且合法则保留，旧制作方法不再导入/展示。
7. 迁移历史数据会全部导入；之后订单写入才按 400 条上限清理，切换前应确认旧历史规模。
8. 仅实现了当前 schema 的幂等初始迁移，没有 down migration/复杂版本演进框架。
9. 没有 CORS；若未来前端独立域名开发，应通过 Vite/Caddy 代理而不是放开 `*`。
10. 未包含 Dockerfile/Compose/Caddyfile（按任务要求留给后续 infra agent）。
