# 小两口食堂 v2.0 多智能体开发规格

## 目标

把当前“单页 + 角色切换”的 H5 拆成两个真正独立的页面：

- 点餐页：`/`（`public/index.html` + `order.js` + `order.css`）
- 接单/厨房页：`/kitchen`（`public/kitchen.html` + `kitchen.js` + `kitchen.css`）

两个页面必须有各自的信息架构和视觉设计，不能只是同一页换皮，也不能再在顶部放“点餐/厨房”角色切换。

同时新增菜单运营能力：

- 菜品管理：新增、编辑、删除。**本版本不做售罄/上下架状态。**
- 分类管理：新增、修改、删除（有菜品使用的分类不能删）。
- 点餐页：菜单搜索、收藏（本机 localStorage）、菜单变更实时更新。
- 保留现有订单、加菜、取消、照旧来一份、开饭庆祝、SSE、PushPlus 通知链路。

## 运行环境与约束

- 本机 Windows，项目根目录 `D:\Work\食谱小程序`，Node.js 可用。
- 云端是阿里云 ECS，Node.js 20；最终由主智能体部署，子智能体不要调用 `workbench`、不要改云端。
- 不新增 npm 依赖、不引入构建步骤、不使用外部 CDN 字体/图片。
- 所有页面继续使用中文，手机优先，桌面可用。
- 不修改 `config/notify.json`、`data/orders.json` 里的现有数据（本机 `data/orders.json` 有用户测试单）。
- 需要跑服务测试时，必须用临时数据目录隔离：给 `server.js` 增加 `DATA_DIR` 环境变量支持，指到临时目录；不要用默认的 `data/` 做破坏性测试。
- 不要改 README、截图目录和 `.gitignore`（主智能体负责）。
- 不要修改其他角色的文件（见“文件所有权”）。

## 文件所有权

### 后端智能体
- `server.js`（修改）
- `menu-store.js`（新增，或同等职责的服务端模块）
- 不得修改 `public/index.html`、`public/order.*`、`public/kitchen.*`、`notify.js`

### 点餐页智能体
- `public/index.html`（完整替换）
- `public/order.js`（新增）
- `public/order.css`（新增）
- 不得修改 `server.js`、`menu-store.js`、`public/kitchen.*`、`public/app.js`、`public/styles.css`

### 接单页智能体
- `public/kitchen.html`（新增）
- `public/kitchen.js`（新增）
- `public/kitchen.css`（新增）
- 不得修改 `server.js`、`menu-store.js`、`public/index.html`、`public/order.*`

### QA 智能体
- 只读、只测，不改生产文件。可以写临时测试脚本到系统临时目录。
- 输出问题清单、复现步骤、涉及文件和行号。

## 数据与接口契约

### 菜单数据

- 服务端使用 `data/menu.json` 持久化菜单运营数据。
- 首次运行如果文件不存在，从 `public/menu.json` 初始化。
- 分组/分类列表中不要包含旧的虚拟“全部”分类（id 为 `all`）：服务端存储、`GET /api/menu` 返回都只包含真实分类。
- 本版本菜品没有售罄/上下架字段，也不做相关 UI。
- 现有菜品 id 保持不变；新增菜品/分类由服务端生成 id（例如 `dish_<uuid>`、`cat_<uuid>`）。
- `public/menu.json` 仍作为种子文件，允许保留旧的 `all` 字段，由服务端规范化。

### 菜品字段

```json
{
  "id": "tomato-beef",
  "name": "番茄牛腩煲",
  "emoji": "🍅",
  "category": "rice",
  "description": "牛腩炖到软烂，番茄汤汁拌饭一绝。",
  "tag": "大厨拿手",
  "minutes": 40,
  "difficulty": "进阶",
  "colors": ["#FFE0D1", "#F3A27B"]
}
```

校验建议：`name` 必填非空且不过长；`category` 必须存在；`minutes` 整数 1–240；`colors` 为两个合法十六进制颜色；其余文本字段限制合理长度。错误返回 `{ok:false,error,code}`，中文可读。

### 分类字段

```json
{ "id": "rice", "name": "下饭菜", "emoji": "🍚" }
```

分类不能使用 id `all`。分类删除限制：有菜品使用时返回 409；至少保留一个分类。

### 菜单接口

- `GET /api/menu` → `{ok:true, categories, dishes}`（公开）
- `POST /api/menu/dishes` → 新增，返回 `{ok:true, categories, dishes}`（201）
- `PATCH /api/menu/dishes/:id` → 修改（可部分字段），返回 `{ok:true, categories, dishes}`
- `DELETE /api/menu/dishes/:id` → 删除，返回 `{ok:true, categories, dishes}`
- `POST /api/menu/categories` → 新增，返回 `{ok:true, categories, dishes}`
- `PATCH /api/menu/categories/:id` → 修改，返回 `{ok:true, categories, dishes}`
- `DELETE /api/menu/categories/:id` → 删除（有限制），返回 `{ok:true, categories, dishes}`

菜单变更后必须通过现有 SSE 通知在线页面，事件名使用 `menu`，payload 为 `{categories, dishes, serverTime}`。

### 点餐与订单接口

保留现有订单接口和通知逻辑：

- `GET /api/state` → `{ok:true, orders, serverTime}`
- `GET /api/events` → SSE；连接时发送当前 `orders` 和 `menu` 两个事件
- `POST /api/orders`、`POST /api/orders/:id/items`、`PATCH /api/orders/:id` 等保持现有语义
- 菜单/分类变更广播 `menu` 事件；订单变更继续广播 `orders` 事件
- 原有 PushPlus 通知钩子（`notify.js`）必须保留

### 静态路由

- `/` → `public/index.html`（点餐页）
- `/kitchen` 和 `/kitchen/` → `public/kitchen.html`（接单页）
- 其他静态资源按原逻辑提供
- 保持现有 API 与无缓存响应头

### 测试隔离

给 `server.js` 增加：

```js
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');
```

`orders.json`、`menu.json` 都放到 `DATA_DIR` 下。测试时可以：

```powershell
$env:DATA_DIR = "$env:TEMP\xld-test-xxx"
$env:PORT = "8790"
node server.js --no-open
```

并在结束时清理临时目录。

## 点餐页要求（`/`）

定位：给女朋友用的、温暖的手机点餐页。独立打开就是点餐，不出现厨房按钮/切换、不出现接单操作。

必须保留/实现：

- 品牌头部、问候语、今日菜单、真实分类筛选、搜索、随机一道（可选保留“帮我选一道”）。
- 收藏：每张菜品卡可点爱心，收藏状态存 `localStorage`；有“收藏”筛选。新页面需要能处理空收藏状态。
- 菜品卡显示 emoji/渐变配色、标签、时间、描述、难度、数量加减。
- 菜品只做展示和加减，不做售罄/上下架状态。
- 当前订单卡片（等待接单/已接单/烹饪中/完成庆祝）及取消未接单订单。
- 进行中的订单可加菜；每次提交前有确认抽屉、备注、开饭时间选项。
- 浮动购物车条、底部订单确认抽屉、Toast、开饭庆祝弹层。
- 上次完成订单可“照旧来一份”（跳过已删除的菜品，并提示）。
- 页面能独立接收 `orders` 和 `menu` SSE 事件，断线重连后状态正确。
- 桌面和 390px 手机都不横向溢出。
- 设计方向：延续奶油白/深绿/陶土橙、衬线标题的温暖风格，但重新排布为独立的点餐产品；不要照搬旧单页结构。页脚可以放一个低调的“大厨入口”链接到 `/kitchen`，不要放在顶部主导航。
- 页面引用 `/order.js` 和 `/order.css`，不加载旧的 `app.js`、`styles.css`。

## 接单页要求（`/kitchen`）

定位：给大厨用的独立操作台。打开就是接单和厨房管理，不出现顾客点餐交互、不出现角色切换。

必须保留/实现：

- 独立的厨房视觉设计：建议深色/炭黑操作台 + 橙色强调 + 小票/工单感；与点餐页明显区分，但品牌仍可识别。
- 顶部可显示品牌、统计（待接单/正在做/今日开饭）和去点餐页的链接。
- 内部导航：`接单` 和 `菜单管理` 两个 Tab（这只是厨房页内部工具，不是点餐/厨房双视角切换）。
- 接单 Tab：当前订单小票、接单/开始做饭/开饭/今天做不了、备注、开饭时间、份数、历史记录（可清空）。
- 菜单管理 Tab：
  - 菜品列表，支持按分类筛选、搜索（可选）。
  - 新增菜品表单：名称、emoji、分类、描述、标签、分钟、难度、配色（至少提供几套预设渐变色）。
  - 编辑菜品、删除菜品（删除前确认）。
  - 不做售罄/上下架功能。
  - 分类管理：新增、重命名/换 emoji、删除（有菜品的分类不能删，错误要展示）。
  - 所有写操作后以接口返回或 SSE 更新页面，不依赖整页刷新。
- 菜单管理按钮/表单在手机宽度也要可用；建议用抽屉或弹层承载表单，避免桌面大表格硬挤。
- 接单页引用 `/kitchen.js` 和 `/kitchen.css`，不加载旧的 `app.js`、`styles.css`。
- 独立 SSE/初始加载，菜单被其他标签页修改后要更新。

## 验收标准

- 服务端：`node --check server.js`、`node --check menu-store.js`、菜单 CRUD、分类限制、订单流程、SSE 两个事件全部通过。
- 前端：两个页面从 `/`、`/kitchen` 正常加载，无控制台错误。
- 点餐页：可筛选/搜索/收藏/加菜/提交/加菜到活动订单/取消/照旧/接收菜单更新。
- 接单页：可接单/开做/开饭/取消，可新增/编辑/删除菜品、管理分类。
- 不破坏现有 PushPlus 通知钩子。
- 不修改用户当前的本地 `data/orders.json`。
- 不改动云端，部署由主智能体统一完成。
