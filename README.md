# 小两口食堂 v4

> 她点菜，我下厨。  
> React + Node.js/TypeScript + PostgreSQL + Docker 的全栈版本。

小两口食堂已经从“单体 Node + JSON 文件”重构成了前后端分离、有数据库、可容器化部署的系统。点餐页和接单/后厨页仍是两个独立页面；现有订单、菜单、PushPlus、`/test` 展示页全部保留，并加入了菜品图片、配料、热量、制作方法和 DeepSeek AI 生成。

## 在线访问

| 页面 | 地址 | 用途 |
| --- | --- | --- |
| 点餐页 | <http://39.96.217.54:8787/> | 她选菜、下单、看进度 |
| 接单 / 菜单管理 | <http://39.96.217.54:8787/kitchen> | 你接单、做饭、管理菜单、AI/图片维护 |
| 产品演示页 | <http://39.96.217.54:8787/test> | 给别人看的纯前端展示，不接数据库、不含消息管理 |

> **域名状态**：`www.ghfspark.cn` 已解析到 `39.96.217.54`，但目前被阿里云以 **ICP 未备案** 原因拦截（HTTP 403）。完成 ICP 备案前，请使用上面的 IP 地址。备案通过后，还需更新 Caddy 的域名/HTTPS 配置和通知里的 `publicBaseUrl`，详见 [部署与运维手册](<docs/v4-deployment-runbook.md>)。

> 当前系统没有访问口令，知道地址即可打开点餐页和 `/kitchen`，也可调用 AI 接口。因为运行在公网，建议下一步增加共享口令或登录保护。

## 功能

- **两个独立页面**：`/` 点餐、`/kitchen` 接单与菜单管理；没有“切换角色”的开关。
- **点餐页**：分类、搜索、收藏、购物车、备注、开饭时间、活动订单进度、取消待接单订单、加菜、历史订单、提醒、开饭庆祝、照旧来一份。
- **接单页**：待处理小票、接单 → 开始做饭 → 开饭、主厨取消、历史/清空历史、实时 SSE、断线重连。
- **菜单管理**：菜品分类完整增删改；分类有菜品或只剩最后一个时不能删除；搜索和筛选；新增/删除都实时同步点餐页。
- **菜品详情**：图片（默认 Logo 兜底）、描述、配料、热量、制作步骤；点餐页桌面弹窗、手机底抽屉。
- **图片**：接单页选择/替换/移除图片，客户端压缩后随菜品一起提交；服务端校验真实图片格式，保存到持久化 volume。
- **AI**：DeepSeek Flash 生成配料、热量、制作步骤；只回填表单，不自动保存；未配置、超时、限流或返回格式错误不会破坏现有内容。API Key 只在服务端配置文件中。
- **PushPlus**：新订单、加菜、接单、开始做饭、开饭、取消等事件继续按厨房/点餐角色发送。
- **`/test`**：保留的独立展示页，纯浏览器内存模拟，**零 `/api` 请求**，不依赖数据库，不含消息管理。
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
  订单 / 菜单 / 图片 / AI / PushPlus / SSE / 旧数据迁移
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
# http://localhost:8788/
# http://localhost:8788/kitchen
# http://localhost:8788/test
```

- `docker compose` 以仓库根目录的 `docker-compose.yml` 为准；`WEB_PORT` 控制浏览器访问端口。
- `.env`、`config/notify.json`、`config/ai.json` 都不会进入 Git，也不会打进镜像。
- 上传图片存于 `xiaoliangkou-v4_uploads` volume，数据库存于 `xiaoliangkou-v4_pgdata`。
- 如果不想使用仓库里的旧订单/菜单数据，把 `LEGACY_DATA_DIR` 指向空目录并跳过迁移命令即可（新库没有默认菜单种子，需要自行导入或创建菜品）。
- 本地前端也可单独运行：`cd frontend && npm install && npm run dev`，Vite 会把 `/api`、`/uploads` 代理到 `http://localhost:3000`。后端单独运行方式见 [backend/README.md](<backend/README.md>)。

## 测试

在本轮交付中实际执行并通过：

- **后端集成测试 10/10**（真实 PostgreSQL，随机 schema）：健康检查、旧数据迁移/幂等/订单号序列、菜单与分类、订单状态机与并发唯一、图片上传/替换/删除清理、PushPlus 各触发点、SSE、历史保留、AI mock 成功/失败/超时/限流。
- **前端类型检查**：`npm run typecheck` 通过。
- **真实数据库浏览器 E2E**：旧单完成与清空、点餐下单 #1002、接单页 SSE 驱动状态、点餐页庆祝、新增菜品（图片/配料/188 千卡/2 个步骤）并 SSE 同步到点餐详情、`/test` 零 API 请求、390/1440 视口无横向溢出、页面控制台/网络错误为 0。
- **生产验证**：真实 DeepSeek 生成（配料/热量/步骤）、图片上传/读取/删除、`/` `/kitchen` `/test` 与 API 公网 200、生产只读浏览器检查、数据库与图片 volume 备份。
- 后端测试命令和数据库环境变量见 [backend/README.md](<backend/README.md>)。

## 生产部署（当前）

| 项目 | 值 |
| --- | --- |
| 云服务器 | 阿里云 ECS `i-2ze13xzzreww2c7c48vg`（cn-beijing），Alibaba Cloud Linux 3 |
| 部署目录 | `/opt/xiaoliangkou-v4` |
| Compose 项目 | `xiaoliangkou-v4` |
| 公网入口 | `http://39.96.217.54:8787`（TCP 8787） |
| 镜像 | `xiaoliangkou-api:v4.0.0`、`xiaoliangkou-web:v4.0.0` |
| 数据库 | PostgreSQL 16（volume `xiaoliangkou-v4_pgdata`） |
| 图片 | volume `xiaoliangkou-v4_uploads` |
| 配置 | `/opt/xiaoliangkou-v4/config/{notify,ai}.json`（容器内以 UID 1000 只读挂载） |
| 迁移数据 | 分类 5、菜品 18、订单 1（#1006 已完成）、nextNumber=1007，已核对与旧系统一致 |
| 旧系统 | `/opt/xiaoliangkou-canteen` 与 systemd 服务仍在盘上，但 **已停止并禁用开机自启** |
| 旧系统备份 | `/opt/legacy-backups/xiaoliangkou-v2-*.tar.gz` |
| v4 基线备份 | `/opt/legacy-backups/xiaoliangkou-v4-db-20261219-152255.dump`、`xiaoliangkou-v4-uploads-20261219-152255.tar.gz` |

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

## 仓库结构

```text
backend/                       Node/TypeScript/PostgreSQL 后端
  Dockerfile
  src/
  tests/integration.test.ts
  README.md
frontend/                      React/Vite/TypeScript 前端
  Caddyfile
  Dockerfile
  public/                      test.html、test.css、test.js、showcase 图片
  src/
    pages/OrderPage.tsx        点餐页
    pages/order/               点餐页组件
    pages/KitchenPage.tsx      接单/菜单管理页
    pages/kitchen/             接单页组件
    styles/                    两套页面样式和共享基础样式
  README.md
docker-compose.yml             v4 编排
.env.example                   环境变量模板（不提交实际 .env）
config/
  notify.example.json          PushPlus 模板
  ai.example.json              DeepSeek AI 模板
docs/
  prd-v3-dish-details.md       菜品详情/AI PRD
  v4-fullstack-architecture.md 技术设计与实施结果
  v4-deployment-runbook.md     ECS 部署、备份、回滚、ICP 说明
data/                          旧 v2 JSON 数据快照（保留，新系统运行期不再使用）
public/                        v2 页面文件（历史归档）
server.js / menu-store.js / notify.js   v2 旧代码（历史归档，不参与 v4 运行）
```

**v2 旧代码如何处理**：v4 完全运行在 `backend/`、`frontend/`、`docker-compose.yml`；根目录旧 `server.js`、`menu-store.js`、`notify.js`、`public/` 只作为历史归档保留，便于对照旧行为或回滚。旧的 `data/` 被本地 Compose 用来做迁移数据源，不会在运行期被 v4 修改。

## 已知边界与后续

- **域名 ICP**：`www.ghfspark.cn` 目前被阿里云返回 403（Non-compliance ICP Filing）；需要账号侧完成备案，代码无法绕过。
- **没有访问控制**：点餐、接单、菜单管理、AI、上传都在公网地址上，建议后续加共享口令/登录、后台权限和更严格的限流。
- **PushPlus 点餐方 token 缺失**：厨房通知可用，点餐方（收到接单/开饭）通知目前不会发到这个角色；补 token 后即可启用。
- **目前仅 HTTP**：未监听 80/443、未配置 HTTPS 证书；域名备案与安全组放行后再切换。
- **AI 依赖外部服务**：DeepSeek 不可用时，手动填写、订单、菜单、图片和实时同步都不受影响。
- **单活动订单**：同一时间只允许一个进行中订单，符合两人一顿饭的节奏。
- **不含售罄**：当前明确不做售罄/上下架状态。

## 相关文档

- [部署与运维手册](<docs/v4-deployment-runbook.md>)
- [v4 架构设计与实施结果](<docs/v4-fullstack-architecture.md>)
- [菜品详情与 AI PRD](<docs/prd-v3-dish-details.md>)
- [前端 README](<frontend/README.md>)
- [后端 README](<backend/README.md>)
