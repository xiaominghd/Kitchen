# HelloKitchen v4

> 她点菜，我下厨。  
> React + Node.js/TypeScript + PostgreSQL + Docker 的全栈版本。

HelloKitchen 已经从“单体 Node + JSON 文件”重构成了前后端分离、有数据库、可容器化部署的系统。点餐页和接单/后厨页仍是两个独立页面；现有订单、菜单、PushPlus、`/test` 展示页全部保留，并加入了菜品图片、简介、配料、热量和 DeepSeek AI 生成。

> **应用名与餐桌名**：应用名已改为 **HelloKitchen**；当前默认点餐地方（餐桌）仍叫 **“小两口食堂”**。这是地点名，不是应用名，本次没有迁移或重命名现有数据；需要时可以在后厨的“访问码”页改名。

> **v4.9.0 成员与身份（待发布）**：本仓库已加入个人专属码账号、按地方的“点餐/后厨”身份、后厨“成员”管理和 App 内一键切换。**这次需要同时更新后端和网页**；旧访问码、后厨管理密码、菜单和订单会继续保留。发布后的建账号步骤见 [v4.9.0 成员与身份说明](<docs/v4.9-members-and-identities.md>)。本轮还整理了点餐/历史/后厨的左右滑切换、弹层右滑或下滑退出、页面“上浮”联动和说明文字，见 [v4.9.0 交互与文案整理](<docs/v4.9-interactions-and-copy.md>)。`/test` 产品演示页也清理了说明性长文案，保留交互演示。

## 在线访问

| 页面 | 地址 | 用途 |
| --- | --- | --- |
| 点餐页 | <http://39.96.217.54:8787/> | 她选菜、下单、看进度 |
| 接单 / 菜单管理 | <http://39.96.217.54:8787/kitchen> | 你接单、做饭、管理菜单、AI/图片维护 |
| 产品演示页 | <http://39.96.217.54:8787/test> | 给别人看的纯前端展示，不接数据库、不含消息管理 |

> **域名状态**：`www.ghfspark.cn` 已解析到 `39.96.217.54`，但目前被阿里云以 **ICP 未备案** 原因拦截（HTTP 403）。完成 ICP 备案前，请使用上面的 IP 地址。备案通过后，还需更新 Caddy 的域名/HTTPS 配置和通知里的 `publicBaseUrl`，详见 [部署与运维手册](<docs/v4-deployment-runbook.md>)。

> **访问控制**：现在有“成员”体系。主理人在后厨“成员”页给每个人建个人专属码，再按地方分配“能点餐/后厨”身份；同一个人可在不同地方有不同身份，也可在同一地方兼任。点餐入口先选地方，再输入个人专属码（或访客临时码）。旧共享长期码继续可用；后厨管理密码保留为恢复入口。成员专属码可重置，停用或移除后立即失效。

## 功能

- **两个工作台**：`/` 点餐、`/kitchen` 后厨；同一账号可在有后厨身份的地方从点餐页顶部“切到后厨”，在后厨顶部“切到点餐”，不用再记两个密码。身份按地方分配。
- **入口页**：打开 `/` 时先选择在哪一桌（地方）吃，再输入个人专属码或访客临时码进入。
- **成员与身份**：一个人一个专属码。后厨“成员”页可新增、改名、分配地方（能点餐/后厨）、设为主理人、重置专属码、停用/启用、删除；只有主理人能管理成员、菜单、访问码和菜谱审核，普通大厨只处理自己负责地方的接单和历史。订单小票会显示“谁点的”。
- **点餐页**：顶部显示当前地方和成员；当前地方有后厨身份或本身是主理人的账号有“切到后厨”。分类、搜索、收藏、已选、备注、开饭时间、活动订单进度、取消待接单订单、加菜、提醒、开饭庆祝；**点过的菜**移到独立的 `/history` 子页，主屏不再堆历史订单。
- **用餐记录**：每一单都能起一个订单名称（可手动输入，也可以让 AI 按菜品起名）、打 1–5 星、写一段简短记录、上传最多 6 张照片。下单后随时可填，订单完成后在“点过的菜”里还能继续补；照片和文字只有本桌点餐会话能改，后厨只读查看。点餐端不显示菜品做法。
- **AI 帮我选**：点餐页菜单标题右侧的“AI 帮我选”打开 AI 推荐；输入“低卡的简餐”等要求，AI 只从今天的菜单里挑 1–4 道菜并说明理由。推荐结果**先显示在弹层里**，并明确标出有活动订单时会加入哪一单（例如“加入 #1002 并去确认”）；已有菜时先问“要替换已选的菜吗？”，确认后才修改已选并打开确认页。AI 不会编造菜单里没有的菜，也不生成新的菜品。
- **接单页**：待处理小票（带桌名）、接单 → 开始做饭 → 开饭、主厨取消、实时 SSE、断线重连；小票里的菜名旁有可见的“做法”入口，可以点开菜品详情；后厨也可以从详情进入编辑，取消或保存后回到详情。客人写好用餐记录后，小票和**历史订单**只读显示订单名称，并可点开查看评分、文字和照片。**历史订单**在独立的“历史”标签页；清空历史会同时删除这些订单的用餐记录、评分、文字和照片，确认框会明确提示且无法恢复。
- **访问码管理**：在接单页“访问码”标签里管理点餐的地方、旧长期码、临时码和临时码默认时长（1–720 小时）。旧长期码仍可用；新成员建议使用“成员”页的个人专属码，迁移完成后撤销旧长期码。成员可在点餐页的“邀请朋友”里派临时码。
- **菜单管理**：菜品分类完整增删改；分类有菜品或只剩最后一个时不能删除；搜索和筛选；菜品表单支持编辑做法，AI 可以生成做法；新增/删除都实时同步点餐页。
- **菜品详情**：点餐页显示图片（默认 Logo 兜底）、简介、配料、热量；桌面弹窗、手机底抽屉，不展示做法。后厨订单小票点菜名可以打开只读详情，显示做法、配料、简介和热量。
- **图片**：接单页选择/替换/移除图片，客户端压缩后随菜品一起提交；点餐端的用餐记录也能上传照片（每单最多 6 张）。服务端校验真实图片格式，保存到持久化 volume；菜品图公开读取，用餐照片必须经过登录和本桌/后厨权限校验。
- **AI**：DeepSeek Flash 在后台生成菜品简介、配料、热量和做法（只回填后厨表单，不自动保存；做法只给后厨，点餐端不显示）；点餐端“AI 帮我选”根据要求从当前菜单里推荐菜品，返回的菜品 id 由服务端按真实菜单校验；订单名称也可以让 AI 按这一单的菜品生成（只回填标题，点“保存记录”才写入）。推荐结果先展示，客人确认后才进入已选并打开下单确认页。未配置、超时、限流或返回格式错误不会破坏现有内容。API Key 只在服务端配置文件中。
- **分享菜谱**：点餐页“分享菜谱”支持粘贴小红书、抖音或其他网页的链接（也可以粘贴 App 里复制出来的整段分享文字），服务端只读取公开网页文字，交给 AI 整理成菜谱草稿。**草稿不会直接进入菜单**，而是进入后厨新增的“菜谱审核”页签；大厨查看、编辑、选择分类后可“审核上架”，或填写说明退回。只读公开网页文字，不解析视频画面和字幕；拿不到正文时会用分享文字/补充说明兜底，并明确标注草稿来源。网页读取带 SSRF 防护、超时、大小和跳转限制。
- **PushPlus**：新订单、加菜、接单、开始做饭、开饭、取消等事件继续按厨房/点餐角色发送。
- **`/test`**：保留的独立展示页，纯浏览器内存模拟，**零 `/api` 请求**，不依赖数据库，不含消息管理。已清理说明性长文案，保留点餐/接单交互演示。
- **不做售罄/上下架**：按当前产品范围不引入售罄状态。
- **旧书签兼容**：`/#chef`、`/#kitchen`、`/#/chef`、`/#/kitchen` 会跳转到 `/kitchen`。

## 架构

```text
Internet
  |
  |  TCP 8787
  v
[Caddy · web]
  静态 React + /test，反向代理 /api 与 /uploads
        |
        v
[Express · api]  Node 20 + TypeScript + pg
  订单 / 菜单 / 图片 / AI / 菜谱分享审核 / PushPlus / SSE / 旧数据迁移
        |
        v
[PostgreSQL 16 · db]  PostgreSQL volume
```

- **前端**：React 18 + Vite 6 + TypeScript 5 + React Router 6，构建产物由 Caddy 提供。
- **后端**：Node.js 20 + Express 5 + TypeScript + PostgreSQL（`pg`）+ Zod；服务启动自动建表/迁移。
- **实时**：SSE `/api/events`，服务端主动推送 `orders`、`menu` 事件。
- **容器**：`web`、`api` 为自建镜像；`db` 为官方 `postgres:16-alpine`；通过 Docker Compose 编排。
- **数据持久化**：PostgreSQL 命名 volume `xiaoliangkou-v4_pgdata`；图片 volume `xiaoliangkou-v4_uploads`。

## 本地运行（Docker Compose）

前置：Docker Desktop / Docker Engine，Node.js 20（不使用 Docker 的独立开发方式需要）。

```bash
cp .env.example .env
# 修改 .env 里的 POSTGRES_PASSWORD；本地默认 WEB_PORT=8788

# 可选：准备 AI / PushPlus 配置；不配置也能启动，只是对应功能会禁用
cp config/ai.example.json config/ai.json
cp config/notify.example.json config/notify.json

docker compose up -d --build

# 首次从仓库里的旧数据导入菜单和订单
docker compose exec -T api node dist/scripts/migrate-legacy.js

# 按 .env 里的端口访问
# http://localhost:8788/kitchen   然后先设置后厨管理密码并创建访问码
# http://localhost:8788/           输入访问码后点餐
# http://localhost:8788/test
```

> 升级到访问码版本后，第一次打开 `/kitchen` 会要求设置后厨管理密码。也可以先在 `.env` 里设置 `ADMIN_PASSWORD`（至少 6 位）再启动，API 会把它作为初始管理密码写入数据库；数据库中已有管理密码时不会覆盖。忘记管理密码时，可在数据库里删除 `app_meta` 表中 `admin_auth` 这一行后重启，再重新设置。

- `docker compose` 以仓库根目录的 `docker-compose.yml` 为准；`WEB_PORT` 控制浏览器访问端口。
- `.env`、`config/notify.json`、`config/ai.json` 都不会进入 Git，也不会打进镜像。
- 上传图片存于 `xiaoliangkou-v4_uploads` volume，数据库存于 `xiaoliangkou-v4_pgdata`。
- 如果不想使用仓库里的旧订单/菜单数据，把 `LEGACY_DATA_DIR` 指向空目录并跳过迁移命令即可（新库没有默认菜单种子，需要自行导入或创建菜品）。
- 本地前端也可单独运行：`cd frontend && npm install && npm run dev`，Vite 会把 `/api`、`/uploads` 代理到 `http://localhost:3000`。后端单独运行方式见 [backend/README.md](<backend/README.md>)。

## 安卓壳（本地 Expo）

`mobile/` 是本地安卓壳工程，只负责把线上 H5 装进 App，不参与 Web/API 的生产构建：

```powershell
cd mobile
npm install
npm start          # Expo Go 预览
npm run android    # 本机 Android SDK 构建，或使用 EAS
```

- 当前加载 `http://39.96.217.54:8787`，`app.json` 里已临时打开 Android 明文流量；切换到 HTTPS 时，把 `extra.appUrl` 改成 HTTPS，并把 `expo-build-properties` 的 `android.usesCleartextTraffic` 改为 `false`。
- 键盘遮挡用 `KeyboardAvoidingView` 处理（SDK 58 Android 默认 edge-to-edge，系统不会自动缩窗口）；H5 同时设置 `interactive-widget=resizes-content`。
- 每次重开壳用 `/?launch=<时间戳>` 加载 H5 并禁用 WebView 缓存；生产 Caddy 对静态页面返回 `Cache-Control: no-store`，避免更新后还显示旧页面。
- Cookie 会话、SSE、AI、用餐照片上传、成员账号和“点餐/后厨”身份切换继续由远程 H5 处理；后厨也在同一个 WebView 里。v4.9.0 只改线上 H5 和后端，更新线上后重新用 Expo Go 打开即可，不需要打 APK。
- 第一次构建 APK 需要 Android Studio/Android SDK 或 EAS；签名密钥不要提交到 Git。使用说明见 [mobile/README.md](<mobile/README.md>)。

## 测试

在本轮交付中实际执行并通过：

- **后端集成测试 15/15**（真实 PostgreSQL，随机 schema）：健康检查、旧数据迁移/幂等/订单号序列、菜单与分类、订单状态机与并发唯一、图片上传/替换/删除清理、PushPlus 各触发点、SSE、历史保留、AI mock 成功/失败/超时/限流；后厨做法：菜单写入/读取、后厨单菜详情权限、AI 返回做法与缺少做法；用餐记录：标题/评分/文字校验、跨桌与后厨权限、照片上传/读取/删除/清空历史、AI 起名与失败结构；AI 帮我选：点餐会话权限、只返回当前菜单里的菜、非法 id 过滤、空要求校验；QA 回归项：NUL/孤立代理项、严格数字类型、失败请求不消耗订单号、AI 空热量、通知缺配置状态、18 并发菜单更新的最终 SSE 一致性；访问码权限项：长期码/临时码、默认时长、按餐桌隔离、角色限制、撤销立即失效与管理端登录；成员账号：个人专属码、按地方的后厨身份、订单下单人、停用/重置/删除、跨地方照片权限。
- **前端类型检查**：`npm run build`（`tsc --noEmit` + Vite 构建）通过。
- **安卓壳（本地）**：`mobile` 的 `npm run typecheck` 通过，`npx expo-doctor` 20/20；`npx expo export --platform android` 生成 Android Hermes 字节码；`npx expo prebuild --platform android --no-install` 生成原生工程并确认 `usesCleartextTraffic=true`、包名 `cn.ghfspark.hellokitchen`、键盘 `adjustResize`。v4.7.1 在壳内加入 `KeyboardAvoidingView` 处理 edge-to-edge 键盘遮挡；本机没有 Android SDK，尚未生成 APK、未做真机 WebView/照片选择/键盘复测。
- **真实数据库浏览器 E2E**：旧单完成与清空、点餐下单 #1002、接单页 SSE 驱动状态、点餐页庆祝、新增菜品（图片/配料/188 千卡/简介）并 SSE 同步到点餐详情、`/test` 零 API 请求、390/1440 视口无横向溢出、页面控制台/网络错误为 0。
- **生产验证**：真实 DeepSeek 生成（简介/配料/热量/做法、订单标题）、图片上传/读取/删除、`/` `/kitchen` `/test` 与 API 公网 200、生产只读浏览器检查、数据库与图片 volume 备份。
- **v4.1.0 上线验证（2026-12-19 22:56）**：生产 schema 升至 2，旧订单归入 `home`；后厨管理密码已设置并创建 1 个长期码；公网入口页选桌、长期码点餐、`/history` 显示 #1006、后厨密码登录、访问码页显示长期码、退出登录和 `/test` 均通过真实浏览器验证；手机 390px 无横向溢出，控制台错误 0。
- **v4.2.0 上线验证（2026-12-20 09:29）**：生产菜单响应不再包含 `steps`；点餐详情显示“简介”且没有“制作方法”；后厨菜品表单只有“简介、配料与热量”；真实 DeepSeek 生成返回简介/配料/热量并在表单中填入新简介（未保存）；浏览器控制台错误 0。
- **v4.3.0 上线验证（2026-12-20 11:45）**：首次接入点餐端 AI 推荐；生产浏览器验证真实 DeepSeek 返回 3 个菜单菜品。
- **v4.3.1 上线验证（2026-12-20 11:58）**：AI 推荐结果先显示在弹层，确认前不会打开下单页；已选为空时点击确认后打开确认页并有 3 道菜；已有菜时先显示“要替换已选的菜吗？”和原已选内容，点击替换后确认页打开并有 4 道推荐菜；未提交测试订单，数据保持 5 分类/18 菜品/1 订单；本地 390px 无横向溢出，生产浏览器控制台错误 0。
- **v4.4.0 上线验证（2026-12-20 12:14）**：入口、点餐、点过的菜、登录后厨、后厨首页页签/品牌均为 `HelloKitchen`；页面不再出现“购物车”，统一为“已选”；点餐引导、AI 弹层说明、表单小字、后厨面板说明等已清理；真实 AI 推荐结果先显示，按钮为“保留原来的菜 / 替换已选并去下单”；未提交测试订单；浏览器控制台错误 0。
- **v4.5.0 上线验证（2026-12-20 12:37）**：生产后厨订单 #1007 小票里 4 个菜名都显示为可点击按钮，实际点开“手撕包菜”进入只读菜品详情（该单菜品暂无做法，显示“还没有做法”）；`GET /api/menu/dishes/tomato-beef` 返回 6 步做法，点餐端 `/api/menu` 仍不返回 `steps`；真实 DeepSeek 生成“番茄炒蛋”返回 5 步做法（未保存）；点餐端详情无“做法”，后厨编辑表单能读回做法；本次验证未创建/修改订单；浏览器控制台错误 0。
- **v4.6.0 上线验证（2026-12-20 13:22）**：生产 schema 升到 3，`orders.title/rating/review` 和 `order_photos` 已创建；点餐方可在历史页打开 #1007 的用餐记录，真实 DeepSeek“AI 起名”返回“清爽家常四菜汤”（未保存）；后厨修改记录被 403 拒绝；生产订单/记录没有测试写入；浏览器控制台错误 0。
- **v4.7.0 上线验证（2026-12-20 15:16）**：生产镜像升到 v4.7.0 且容器健康；点餐端悬浮 AI 按钮已移除、历史页不再有“上次吃得不错”重复卡；390px 记录弹层“保存记录”完整在首屏，标题、菜名摘要和关闭按钮正常；后厨标签为“接单/历史/菜单管理/访问码”，历史页标题为“历史订单”，清空确认明确说明会删除用餐记录、评分、文字且无法恢复；生产未发生测试写入，浏览器控制台错误 0。
- **v4.7.1 上线验证（2026-12-21 16:44）**：生产镜像升到 v4.7.1 且容器健康；点餐 H5 的 viewport 增加 `interactive-widget=resizes-content`，右上角同步状态成为可点击刷新按钮并提示“订单和菜单已刷新。”；已选菜品可点开菜品详情，关闭详情后仍回到已选弹层；菜单分类从 7 类合并为 4 类（下饭菜 5、清爽小炒 2、汤羹 2、主食甜品 5），菜品总数仍为 14；移动壳加入 `KeyboardAvoidingView`；未提交测试订单，生产浏览器控制台错误 0。
- **v4.7.2 上线验证（2026-12-21 16:55）**：按用户澄清恢复分类数据为 7 个（下饭菜 4、清爽小炒 1、汤羹 2、主食 4、甜品 1、麻辣干锅 1、减脂必选 1），菜品仍为 14；点餐端默认只显示“全部 / 下饭菜 / 主食 / 更多分类”，更多面板可展开其余 5 个分类，选择“汤羹”后菜品列表为 2 道，点“全部”恢复 14 道；菜单标题改为只显示“14 道菜”；生产镜像升到 v4.7.2 且容器健康；未提交测试订单，生产浏览器控制台错误 0。
- **v4.7.3 上线验证（2026-12-21 17:27）**：生产镜像升到 v4.7.3 且容器健康；点餐端底部“已选”整条（摘要文字、留白、去确认按钮）均能打开已选抽屉；抽屉内菜品整行可点开详情，数量加号只改数量不误开详情，关闭详情后抽屉仍在；触屏从抽屉标题向左滑动可把确认面板推出关闭；生产数据仍为 7 个分类、14 道菜、2 个订单；未提交测试订单，生产浏览器控制台错误 0。
- **v4.7.4 上线验证（2026-12-21 18:19）**：排查到 Expo Go 一直显示旧版是 WebView 缓存旧 H5；移动壳现在每次启动使用 `/?launch=<时间戳>` 且设置 `cacheEnabled={false}`；生产 `HEAD /` 已返回 `Cache-Control: no-store`，带 `?launch=` 的入口登录和 4.7.3 的整条点击/整行详情/左滑关闭复测通过；生产镜像升到 v4.7.4 且容器健康；数据仍为 7 个分类、14 道菜、2 个订单；浏览器控制台错误 0。
- **v4.7.5 上线验证（2026-12-21 18:25）**：按用户更正把确认面板关闭手势改为右滑；生产镜像升到 v4.7.5 且容器健康；触摸模拟中拖动 84px 时面板 `transform` 为 `translateX(84px)`，右滑超过阈值后面板滑出关闭，左滑不关闭，关闭按钮也通过滑动动画关闭；生产数据仍为 7 个分类、14 道菜、2 个订单；浏览器控制台错误 0。
- **v4.7.6 上线验证（2026-12-21 18:37）**：确认页改为右滑松手后向下滑出，背后订单页从轻微下沉/缩放状态上浮回位；生产镜像升到 v4.7.6 且容器健康；触摸模拟打开确认页后订单页 `transform` 为 `matrix(0.985,0,0,0.985,0,18)`，右滑松手后 60ms 时面板已向下位移（y=360.7）、订单页已开始回位，关闭后订单页 `transform` 回到 `none`；关闭按钮同样触发下滑和背景上浮；数据仍为 7 个分类、14 道菜、2 个订单；浏览器控制台错误 0。
- **v4.7.7 上线验证（2026-12-21 18:44）**：确认抽屉顶部增加全宽抓取区域（358×18px），按住手柄向下拖动时面板跟手（60px 时为 `translateY(60px)`），超过阈值后向下滑出并关闭；向下拖动 35px 会回弹；标题区向下拖也能关闭；右滑关闭仍有效；生产镜像升到 v4.7.7 且容器健康；数据仍为 7 个分类、14 道菜、2 个订单；浏览器控制台错误 0。
- **v4.7.8 上线验证（2026-12-21 19:09）**：“点过的菜”顶部只保留一个绿色“← 回到点餐”按钮，标题区重复的“去点餐”已删除；日期移到标题上方小字；顶部栏吸顶，390×400 视口滚动 156px 后仍固定在 y=0；点击返回按钮回到 `/`；生产镜像升到 v4.7.8 且容器健康；数据仍为 7 个分类、14 道菜、2 个订单；浏览器控制台错误 0。
- **v4.8.0 上线验证（2026-12-21 19:43）**：生产镜像升到 v4.8.0，schema 自动升到 4 并创建 `recipe_submissions`；点餐端“分享菜谱”入口和弹层、后厨“菜谱审核”页签及审核详情页浏览器烟测通过；用真实 DeepSeek 和真实公网读取生成一条草稿“番茄炒蛋”，审核页可见完整配料与 5 步做法；验证后已删除临时草稿，生产数据保持 7 个分类、14 道菜、2 个订单、0 条分享；浏览器控制台错误 0。
- **v4.8.1 上线验证（2026-12-21 19:54）**：修复小红书分享链接只贴 URL 时被识别为 `SOURCE_UNREADABLE` 的问题；后端现在会读取公开小红书页面内嵌的 `window.__INITIAL_STATE__`，按 noteId 提取标题和正文。用户提供的真实视频笔记链接（只贴 URL、不带分享文字）返回 201，并生成草稿《广式萝卜炖牛腩》；验证后已删除临时草稿。后端单元测试 8/8、前后端构建通过；生产数据保持 7 个分类、14 道菜、2 个订单、0 条分享。
- **多智能体 QA（2026-12-19）**：4 个独立智能体覆盖浏览器、API/DB、前端无障碍与生产审计；修复 2 个 P1、应用层 P2 与多项 P3 后发布 v4.0.1。问题、修复、验证证据和遗留风险见 [QA 修复报告](<docs/v4-qa-report-20261219.md>)。
- **v4.8.0 菜谱链接导入（本地验证）**：后端单元测试 7/7（链接/分享文字解析、SSRF 地址拦截、HTML/JSON-LD 提取、AI 草稿解析）；集成测试 14/14（含分享提交、餐桌隔离、后厨审核、退回、重复上架 409、菜单上架与权限）；浏览器端到端用真实 Edge 验证“点餐分享 → 后厨审核 → 预填编辑 → 上架 → 点餐菜单出现”，控制台错误 0；390px 移动端分享弹层、审核列表和审核详情无横向溢出。DeepSeek 调用使用 mock 上游。
- **v4.9.0 成员与身份（本地验证，待发布）**：后端集成测试 15/15；旧库 schema v4 → v5 迁移验证保留旧访问码会话和旧订单；前端 `npm run build` 通过；真实 Edge 浏览器验证成员新增/编辑/停用/启用/重置/删除、顾客/大厨/主理人三种身份、点餐与后厨切换、订单小票显示“谁点的”、390px 和 1280px 无横向溢出、控制台/网络错误 0。移动壳没有功能改动，未打包 APK。
- **v4.9.0 交互与文案（本地验证，待发布）**：4 个只读智能体审计点餐/历史、后厨/成员、动效和说明文字；真实 Edge + 390×844 触摸模拟，主流程 20/20、确认抽屉专项 5/5、确认框右滑/下滑只取消且专属码不变、菜品详情内部滚动正常。页面切换、后厨标签切换、各类弹层右滑/下滑退出、背景跟手、分享/历史弹层锁定滚动、标签自动滚入、成员表单高度、浏览器后退防护均通过；控制台错误 0。`/test` 产品演示页同步清理说明性长文案，保留点餐/接单交互演示，仍为零 API 请求。详见 [v4.9.0 交互与文案整理](<docs/v4.9-interactions-and-copy.md>)。
- 后端测试命令和数据库环境变量见 [backend/README.md](<backend/README.md>)。

## 生产部署（当前）

> v4.9.0 已开发完成并本地验证，**尚未发布**；下表是上次记录的生产状态（v4.8.1）。这次发布需要同时更新后端和网页，成员账号的创建步骤见 [v4.9.0 说明](<docs/v4.9-members-and-identities.md>)。

| 项目 | 值 |
| --- | --- |
| 云服务器 | 阿里云 ECS `i-2ze13xzzreww2c7c48vg`（cn-beijing），Alibaba Cloud Linux 3 |
| 部署目录 | `/opt/xiaoliangkou-v4` |
| Compose 项目 | `xiaoliangkou-v4` |
| 公网入口 | `http://39.96.217.54:8787`（TCP 8787） |
| 镜像 | `xiaoliangkou-api:v4.8.1`、`xiaoliangkou-web:v4.8.1`（旧 `v4.8.0`、`v4.7.8`、`v4.7.7`、`v4.7.6`、`v4.7.5`、`v4.7.4`、`v4.7.3`、`v4.7.2`、`v4.7.1`、`v4.7.0`、`v4.6.0`、`v4.5.0`、`v4.4.0`、`v4.3.1`、`v4.3.0`、`v4.2.0`、`v4.1.0`、`v4.0.0` 保留用于回滚） |
| 访问控制 | 后厨管理密码已设置；默认地方“小两口食堂”已有 1 个长期码（不写入仓库）；点餐需要访问码 |
| 数据库 | PostgreSQL 16（volume `xiaoliangkou-v4_pgdata`） |
| 图片 | volume `xiaoliangkou-v4_uploads` |
| 配置 | `/opt/xiaoliangkou-v4/config/{notify,ai}.json`（容器内以 UID 1000 只读挂载） |
| 迁移数据 | schema v4（新增 `recipe_submissions`）；当前分类 7（下饭菜、清爽小炒、汤羹、主食、甜品、麻辣干锅、减脂必选）、菜品 14、订单 2（#1006、#1007，均已开饭）、菜谱分享 0；下一个订单号 1008；#1007 已填订单名称和 5 星评分，无文字和照片 |
| 旧系统 | `/opt/xiaoliangkou-canteen` 与 systemd 服务仍在盘上，但 **已停止并禁用开机自启** |
| 旧系统备份 | `/opt/legacy-backups/xiaoliangkou-v2-*.tar.gz` |
| v4 基线备份 | `/opt/legacy-backups/xiaoliangkou-v4-db-20261219-152255.dump`、`xiaoliangkou-v4-uploads-20261219-152255.tar.gz` |
| v4.1.0 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261219-225243.*`（数据库/图片/配置/源码） |
| v4.2.0 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261220-092613.*`（数据库/图片/配置/源码） |
| v4.3.0 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261220-114319.*`（数据库/图片/配置/源码） |
| v4.3.1 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261220-115614.*`（数据库/图片/配置/源码） |
| v4.4.0 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261220-121147.*`（数据库/图片/配置/源码） |
| v4.5.0 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261220-122850.*`（数据库/图片/配置/源码） |
| v4.6.0 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261220-131811.*`（数据库/图片/配置/源码） |
| v4.7.0 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261220-151419.*`（数据库/图片/配置/源码） |
| v4.7.1 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-163939.*`（数据库/图片/配置/源码） |
| v4.7.2 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-165125.*`（数据库/图片/配置/源码） |
| v4.7.3 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-172322.*`（数据库/图片/配置/源码） |
| v4.7.4 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-181541.*`（数据库/图片/配置/源码） |
| v4.7.5 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-182246.*`（数据库/图片/配置/源码） |
| v4.7.6 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-183516.*`（数据库/图片/配置/源码） |
| v4.7.7 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-184144.*`（数据库/图片/配置/源码） |
| v4.7.8 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-190637.*`（数据库/图片/配置/源码） |
| v4.8.0 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-193914.*`（数据库/图片/配置/源码） |
| v4.8.1 上线前备份 | `/opt/legacy-backups/xiaoliangkou-v4-{db,uploads,config,source}-20261221-195025.*`（数据库/图片/配置/源码） |
| 分类合并前数据库备份 | `/opt/legacy-backups/xiaoliangkou-v4-db-premerge-20261221-164250.dump` |

常用命令：

```bash
cd /opt/xiaoliangkou-v4
docker compose ps
docker compose logs -f api
docker compose logs -f web
docker compose restart api
```

更新代码时，把新源码放到 `/opt/xiaoliangkou-v4`，执行 `docker compose build api web && docker compose up -d`。不要执行 `docker compose down -v`，否则会删除数据库和图片 volume。完整的备份、恢复、回滚、域名切换步骤见 [部署与运维手册](<docs/v4-deployment-runbook.md>)。

## 配置说明

### PushPlus

`config/notify.json`：

```json
{
  "publicBaseUrl": "http://39.96.217.54:8787",
  "pushplus": {
    "enabled": true,
    "tokens": { "kitchen": "", "customer": "" }
  }
}
```

当前线上**厨房 token 已配置、点餐 token 未配置**（`/api/notify/status` 可查，不返回 token）。模板：[config/notify.example.json](<config/notify.example.json>)。

### 后厨管理密码与访问码

- 后厨入口：`/kitchen`。没有管理密码时先设置；之后输入密码登录，点右上角“退出后厨”可退出。线上管理密码和长期码不写入本仓库；如需变更，请按部署手册操作。
- 管理端“访问码”标签：新增/改名/删除点餐的地方；在每个地方下新增长期码或临时码；调整临时码默认时长（1–720 小时）；复制或撤销访问码。
- 点餐入口：`/`。先选地方，再输入 8 位访问码（大小写、连字符都可以）。长期码持有人点餐页右上角有“邀请朋友”，可以派本桌的临时码。
- 点过的菜：`/history`。主屏只保留正在进行的订单。

### DeepSeek AI

`config/ai.json`：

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

当前线上已配置并启用，模型 `deepseek-flash`。模板：[config/ai.example.json](<config/ai.example.json>)。密钥只保存在服务器，前端和仓库中都没有。

后台 AI 生成和点餐端“AI 帮我选”共用同一份 DeepSeek 配置，但各有独立的进程内限额（默认每个 IP 每 10 分钟 20 次）。点餐端只把当前菜单（菜名、分类、简介、标签、难度、时间、热量、配料名）和用户输入的要求发给模型；不会发送用户、订单或图片数据。服务端会过滤掉不在当前菜单里的推荐，若全部无效则返回 `AI_BAD_RESPONSE`。点餐端 AI 推荐接口：`POST /api/ai/recommend`，需要点餐会话或后厨会话。推荐结果先显示在点餐弹层里，用户确认“加入”或“替换已选”后才修改已选并打开下单确认页。

菜谱分享导入继续使用同一份 `config/ai.json`，按 IP + 餐桌独立限流（10 分钟 8 次）。服务端把读取到的公开网页标题/摘要/正文/分享文字和用户补充说明发给模型，不发送点餐人的账号、订单、照片或访问码；模型返回的分类只映射到现有分类，不自动创建，最终仍由后厨人工审核后上架。网页的可见正文和分享文字可能包含无关内容或提示注入，系统提示把它们明确当数据，只有通过字段校验的 JSON 结果才会入库。

## 仓库结构

```text
backend/                       Node/TypeScript/PostgreSQL 后端
  Dockerfile
  src/
    services/recipe-source.ts   分享链接读取、SSRF 防护、网页/JSON-LD 菜谱提取
    services/recipe-submissions.ts 分享菜谱草稿、审核与退回
  tests/
    integration.test.ts
    recipe-source.test.ts       菜谱导入单元测试
  README.md
frontend/                      React/Vite/TypeScript 前端
  Caddyfile
  Dockerfile
  public/                      test.html、test.css、test.js、showcase 图片
  src/
    App.tsx                    路由与入口守卫
    auth/SessionContext.tsx    点餐/管理端会话
    pages/EntryPage.tsx        选地方 + 输入访问码
    pages/AdminAuthPage.tsx    后厨管理密码设置/登录
    pages/OrderPage.tsx        点餐页
    pages/HistoryPage.tsx      点过的菜子页
    pages/order/               点餐页组件
    pages/KitchenPage.tsx      接单/菜单管理页
    pages/kitchen/             接单页组件（含 AccessPanel / HistoryPanel）
    styles/                    两套页面样式、入口和访问码样式
  README.md
mobile/                        Expo 安卓 WebView 壳（加载线上 H5，不参与生产部署）
docker-compose.yml             v4 编排
.env.example                   环境变量模板（不提交实际 .env）
config/
  notify.example.json          PushPlus 模板
  ai.example.json              DeepSeek AI 模板
docs/
  prd-v3-dish-details.md       菜品详情/AI PRD
  v4-fullstack-architecture.md 技术设计与实施结果
  v4-access-codes-and-history.md 访问码/点餐的地方/历史子页设计与验证
  v4.2-dish-intro.md           v4.2.0 移除制作方法、AI 生成简介的变更与验证
  v4.3-ai-pick.md              v4.3.x 点餐端 AI 帮我选：结果确认、替换已选与下单流程
  v4.4-hellokitchen-brand.md   v4.4.0 HelloKitchen 更名与界面解释文案清理
  v4.5-kitchen-recipes.md      v4.5.0 后厨订单小票点开菜品详情与做法
  v4.6-meal-records.md         v4.6.0 订餐后的图片、评分、文字与 AI 起名
  v4.7-ui-review.md            v4.7.0 多智能体 UI 复核与修复
  v4.7.1-mobile-feedback.md    v4.7.1 安卓壳键盘、已选详情、同步和分类调整
  v4.7.2-category-hide.md      v4.7.2 恢复分类数据并在前端隐藏分类
  v4.7.3-cart-gestures.md      v4.7.3 已选条/菜品行点击与左滑关闭确认抽屉
  v4.7.4-cache-fix.md          v4.7.4 修复 Expo Go 旧 H5 缓存
  v4.7.5-right-swipe.md        v4.7.5 确认面板右滑关闭和滑动动效
  v4.7.6-page-float.md         v4.7.6 确认页下滑退场、背景页上浮
  v4.7.7-drag-handle.md        v4.7.7 按住顶部手柄向下滑关闭
  v4.7.8-history-back.md       v4.7.8 “点过的菜”回到点餐入口整理
  v4.8-recipe-link-import.md   v4.8.0 分享食谱链接、AI 草稿与后厨审核上架
  v4.8.1-xiaohongshu-note.md   v4.8.1 小红书公开笔记内嵌标题/正文提取
  v4.9-members-and-identities.md v4.9.0 成员账号、个人专属码与身份切换
  v4-deployment-runbook.md     ECS 部署、备份、回滚、ICP 说明
data/                          旧 v2 JSON 数据快照（保留，新系统运行期不再使用）
public/                        v2 页面文件（历史归档）
server.js / menu-store.js / notify.js   v2 旧代码（历史归档，不参与 v4 运行）
```

**v2 旧代码如何处理**：v4 完全运行在 `backend/`、`frontend/`、`docker-compose.yml`；根目录旧 `server.js`、`menu-store.js`、`notify.js`、`public/` 只作为历史归档保留，便于对照旧行为或回滚。旧的 `data/` 被本地 Compose 用来做迁移数据源，不会在运行期被 v4 修改。

## 已知边界与后续

- **域名 ICP**：`www.ghfspark.cn` 目前被阿里云返回 403（Non-compliance ICP Filing）；需要账号侧完成备案，代码无法绕过。
- **成员账号是熟人模式**：一个人一个专属码，由主理人创建；专属码和旧访问码一样以明文存数据库，适合家庭/熟人使用。它还不是手机号/密码/微信的正式账号，没有自助注册、找回密码和账号审计；对外开放前需要补这些。主理人目前是全局角色（可管所有地方），还没做“每个地方单独的主理人”；菜单仍是所有地方共用。旧长期码/临时码不会被自动转成成员，建议给每个人建好专属码后再撤销旧长期码。
- **后厨管理密码**：首次在 `/kitchen` 设置或通过 `ADMIN_PASSWORD` 初始化；没有邮件/短信找回，忘记后需删除 `app_meta.admin_auth` 再重设。
- **PushPlus 点餐方 token 缺失**：厨房通知可用，点餐方（收到接单/开饭）通知目前不会发到这个角色；补 token 后即可启用。
- **目前仅 HTTP**：未监听 80/443、未配置 HTTPS 证书；域名备案与安全组放行后再切换。
- **AI 依赖外部服务**：DeepSeek 不可用时，手动填写、点餐、订单、菜单、图片和实时同步都不受影响；点餐端“AI 帮我选”会给出可重试的提示。
- **用餐记录并发**：同一张记录被两台设备同时编辑时，仍以最后保存的版本为准；本次 UI 复核没有增加字段版本号。后厨照片只读展示支持 2 张时两列大图，但不提供全屏灯箱。
- **菜谱链接读取边界**：分享菜谱只读取公开网页文字，不登录、不带 Cookie、不解析视频画面/字幕；小红书公开页面会额外读取内嵌笔记的标题和正文，小红书、抖音等 App 仍可能有登录墙、验证码或没有文字正文，拿不到内容时会用用户粘贴的分享文字/补充说明兜底并明确提示，不保证每个链接都能自动读出完整菜谱。来源图片不会自动下载，需要后厨在审核表单里手动上传。
- **安卓壳状态**：`mobile/` 是 Expo WebView 壳并临时允许 HTTP（当前地址 `http://39.96.217.54:8787`），尚未打正式 APK 或做真机验收；切换到 HTTPS 后要同步关闭 `usesCleartextTraffic`。v4.8.2 已把安卓返回键接到 H5 弹层关闭，需要线上 H5 也更新到带该桥接的版本才生效。v4.9.0 的成员、身份切换和订单下单人都在 H5 里，壳不需要为此重新打包。
- **单活动订单**：同一时间只允许一个进行中订单，符合两人一顿饭的节奏。
- **不含售罄**：当前明确不做售罄/上下架状态。

## 相关文档

- [v4.9.0：成员账号、个人专属码与身份切换](<docs/v4.9-members-and-identities.md>)
- [v4.9.0：手势、动效与说明文字整理](<docs/v4.9-interactions-and-copy.md>)
- [v4.8.1：支持读取小红书公开笔记内嵌的标题和正文](<docs/v4.8.1-xiaohongshu-note.md>)
- [v4.8.0：点餐端分享食谱链接、AI 草稿与后厨审核上架](<docs/v4.8-recipe-link-import.md>)
- [v4.7.8：整理“点过的菜”回到点餐的入口](<docs/v4.7.8-history-back.md>)
- [v4.7.7：按住顶部手柄向下滑，也可以关闭确认页](<docs/v4.7.7-drag-handle.md>)
- [v4.7.6：确认页右滑后下滑关闭，背后菜单页上浮回位](<docs/v4.7.6-page-float.md>)
- [v4.7.5：确认面板改为右滑推出，并补齐滑动动效](<docs/v4.7.5-right-swipe.md>)
- [v4.7.4：修复 Expo Go 旧 H5 缓存](<docs/v4.7.4-cache-fix.md>)
- [v4.7.3：已选整条可点、菜品整行可点、左滑推出确认面板](<docs/v4.7.3-cart-gestures.md>)
- [v4.7.2：分类改为前端隐藏，不合并菜单数据](<docs/v4.7.2-category-hide.md>)
- [v4.7.1：移动端点餐反馈修复](<docs/v4.7.1-mobile-feedback.md>)
- [v4.7.0：多智能体 UI 复核与修复](<docs/v4.7-ui-review.md>)
- [v4.6.0：订餐后的用餐记录](<docs/v4.6-meal-records.md>)
- [v4.5.0：后厨菜品详情与做法](<docs/v4.5-kitchen-recipes.md>)
- [v4.4.0：HelloKitchen 品牌与界面清理](<docs/v4.4-hellokitchen-brand.md>)
- [v4.3.x：点餐端 AI 帮我选](<docs/v4.3-ai-pick.md>)
- [v4.2.0：移除制作方法，AI 改生成简介](<docs/v4.2-dish-intro.md>)
- [访问码、点餐的地方与历史子页](<docs/v4-access-codes-and-history.md>)
- [部署与运维手册](<docs/v4-deployment-runbook.md>)
- [v4 架构设计与实施结果](<docs/v4-fullstack-architecture.md>)
- [菜品详情与 AI PRD](<docs/prd-v3-dish-details.md>)
- [前端 README](<frontend/README.md>)
- [后端 README](<backend/README.md>)
- [安卓壳（Expo）说明](<mobile/README.md>)
