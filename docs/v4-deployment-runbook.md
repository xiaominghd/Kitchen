# HelloKitchen v4 · 部署与运维手册

更新日期：2026-12-19  
适用版本：v4.0.1

> 注：本手册中的“当前生产状态 / 当前数据”是 v4.0.1 时的操作快照；后续版本的镜像、备份、数据和验证以根 `README.md` 为准。v4.6.0 起数据库 schema 为 3（新增订单用餐记录字段和 `order_photos` 表）；v4.7.0 为纯前端界面修复，无 schema 变更。

## 1. 当前生产状态

| 项目 | 值 |
| --- | --- |
| 云服务器 | 阿里云 ECS `i-2ze13xzzreww2c7c48vg`（cn-beijing），Alibaba Cloud Linux 3 |
| 部署目录 | `/opt/xiaoliangkou-v4` |
| Compose 项目 | `xiaoliangkou-v4` |
| 公网入口 | `http://39.96.217.54:8787`（安全组已放行 TCP 8787） |
| 镜像 | `xiaoliangkou-api:v4.0.1`、`xiaoliangkou-web:v4.0.1`（旧 `v4.0.0` 保留用于回滚） |
| 数据库 | `postgres:16-alpine`；volume `xiaoliangkou-v4_pgdata` |
| 图片 | volume `xiaoliangkou-v4_uploads` |
| 配置目录 | `/opt/xiaoliangkou-v4/config/`，文件权限 600、属主 UID/GID 1000（容器内 node 用户可读） |
| 环境变量 | `/opt/xiaoliangkou-v4/.env`，权限 600 |
| 旧系统 | `/opt/xiaoliangkou-canteen` 仍在盘上；systemd 服务 `xiaoliangkou-canteen` 已停止并禁用开机自启 |
| 旧系统备份 | `/opt/legacy-backups/xiaoliangkou-v2-20261219-141503.tar.gz`、`xiaoliangkou-v2-pre-v4-20261219-151621.tar.gz` |
| v4 基线备份 | `/opt/legacy-backups/xiaoliangkou-v4-db-20261219-152255.dump`、`xiaoliangkou-v4-uploads-20261219-152255.tar.gz` |

当前数据：分类 5、菜品 18、订单 1（#1006，已完成）、nextNumber=1007。已与旧系统文件和接口核对一致。

当前外部状态：

- `www.ghfspark.cn` 被阿里云以**未完成 ICP 备案**拦截，HTTP 403。备案完成前使用 IP 地址。
- PushPlus：厨房 token 已配置，点餐 token 未配置。
- DeepSeek：已启用，模型 `deepseek-flash`，真实生成已验证。
- 系统当前没有访问口令/登录；公网可见并能调用 AI、读取或修改菜单。

## 2. 拓扑与端口

```text
Internet -- TCP 8787 --> web(Caddy) -- http://api:3000 --> api(Express) --> db(PostgreSQL)
                         |                                   |
                         |-- /srv 静态 dist、/test            |-- /app/config 只读配置
                         |-- /api、/uploads 反代             |-- /app/uploads volume
```

- 仅 `web` 映射宿主机端口 8787；`api` 只暴露内部 3000；`db` 只暴露内部 5432。
- Compose 使用自定义网络与独立 project，不能与其它 Docker 项目混淆。
- 容器均为 `restart: unless-stopped`；Docker 服务已配置开机启动。
- 预发阶段曾使用 8788，但安全组未放行；切流后已只使用 8787。
- `/opt/xiaoliangkou-v4/.env` 中的 `COMPOSE_PROJECT_NAME=xiaoliangkou-v4`、`WEB_PORT=8787`、`CONFIG_DIR`、`LEGACY_DATA_DIR` 是运行期关键配置。

## 3. 日常命令

```bash
cd /opt/xiaoliangkou-v4

docker compose ps
docker compose logs -f api
docker compose logs -f web
docker compose restart api
docker compose restart web
```

- 不要把 `.env`、`config/notify.json`、`config/ai.json` 打印到聊天、工单或日志中。
- API 启动时会自动执行兼容 schema 迁移；正常重启不会清空数据。

## 4. 配置 AI 与 PushPlus

- AI 配置：`/opt/xiaoliangkou-v4/config/ai.json`，模板见仓库 `config/ai.example.json`。
- 推送配置：`/opt/xiaoliangkou-v4/config/notify.json`，模板见仓库 `config/notify.example.json`。
- 修改后保持权限，并只重启 API：

```bash
chown 1000:1000 /opt/xiaoliangkou-v4/config/ai.json /opt/xiaoliangkou-v4/config/notify.json
chmod 600 /opt/xiaoliangkou-v4/config/ai.json /opt/xiaoliangkou-v4/config/notify.json
cd /opt/xiaoliangkou-v4 && docker compose restart api
```

- 状态查询：

```bash
curl -s http://127.0.0.1:8787/api/ai/status
curl -s http://127.0.0.1:8787/api/notify/status
```

- API 不返回 token/key。
- `publicBaseUrl` 现在应为 `http://39.96.217.54:8787`；ICP 备案通过换域名后要同步修改。
- PushPlus 点餐 token 仍为空，因此接单/开做/开饭发给点餐方的通知目前不会发送；厨房 token 已配置。

## 5. 更新发布

1. 在本地准备新代码（仓库的 `backend/`、`frontend/`、`docker-compose.yml` 等）。
2. 上传或同步到 `/opt/xiaoliangkou-v4`，保留 `.env`、`config/`、`legacy-data/`。
3. 构建并滚动重启：

```bash
cd /opt/xiaoliangkou-v4
docker compose build api web
docker compose up -d
docker compose ps
docker compose logs api --tail 30
```

4. 上线后检查 `/api/health`、`/`、`/kitchen`、`/test`。
5. **访问码版本上线后的首次设置**：
   - 数据库会在 API 启动时自动升级到 schema v2：新增点餐的地方、访问码、会话表，旧订单全部归入 `home`（小两口食堂）。
   - 部署前可在 `.env` 增加 `ADMIN_PASSWORD=...`（至少 6 位）作为后厨初始管理密码，或部署后先打开 `/kitchen` 在页面上设置。已存在管理密码时 `ADMIN_PASSWORD` 不会覆盖。
   - 进入管理端 →“访问码”先创建长期码（可再新建其他点餐的地方），把码发给要使用的人；否则 `/` 只会显示入口页，任何人都不能点餐。
   - 如果部署前就把 `.env` 里的 `ADMIN_PASSWORD` 设为某个值，建议失窃风险高时尽快改成新的随机密码（目前没有页面内“改密码”功能，需要删除 `app_meta.admin_auth` 后再设置）。
   - 访问码版本升级后的数据库已是 schema v2；如果只回滚镜像而不恢复数据库，旧版镜像不认识多桌访问码/活动单，建议回滚时使用升级前的数据库备份。
6. **不要**运行 `docker compose down -v`：它会删除数据库和图片 volume。
7. 当前生产服务器未安装 git；源码通过 Workbench 上传后解包，或先安装 git 再改为拉取仓库。仓库内容变化不会自动同步到服务器。

> **v4.9.0 成员与身份上线后**：API 启动时会自动把数据库从 schema 4 升到 schema 5，旧菜单、订单、访问码和后厨管理密码保留。更新完成后先用旧管理密码进入 `/kitchen`，到“成员”里给自己和一起吃饭的人创建个人专属码，并按地方分配“能点餐/后厨”；大家都能用个人专属码进入后，再到“访问码”里撤销旧的共享长期码。完整步骤见 [v4.9.0 成员与身份说明](<v4.9-members-and-identities.md>)。这次不需要重新打包 APK。

## 6. 备份

### 数据库备份

```bash
cd /opt/xiaoliangkou-v4
stamp=$(date +%Y%m%d-%H%M%S)
docker compose exec -T db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "/opt/legacy-backups/xiaoliangkou-v4-db-${stamp}.dump"
chmod 600 "/opt/legacy-backups/xiaoliangkou-v4-db-${stamp}.dump"
```

### 图片备份

```bash
stamp=$(date +%Y%m%d-%H%M%S)
docker run --rm -v xiaoliangkou-v4_uploads:/data:ro -v /opt/legacy-backups:/backup:rw node:20-alpine \
  sh -c "tar -czf /backup/xiaoliangkou-v4-uploads-${stamp}.tar.gz -C /data ."
chmod 600 "/opt/legacy-backups/xiaoliangkou-v4-uploads-${stamp}.tar.gz"
```

- 备份目录 `/opt/legacy-backups` 不在 Docker volume 内；建议再定期下载到自己的电脑或对象存储。
- 当前基线已实际生成并验证 PostgreSQL custom dump（15K）和 uploads 归档（117 字节，仅包含目录，因当时无上传图片）。
- 配置文件 `.env`、`config/ai.json`、`config/notify.json` 也很重要；单独做权限 600 的备份，不要上传到公开仓库。
- 本轮未设置自动定时备份任务，可按需添加 cron。

## 7. 恢复（谨慎操作）

停止上层服务后恢复数据库和图片，再启动：

```bash
cd /opt/xiaoliangkou-v4
docker compose stop web api
docker compose exec -T db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' < /opt/legacy-backups/你的数据库备份.dump
docker run --rm -v xiaoliangkou-v4_uploads:/data -v /opt/legacy-backups:/backup:ro node:20-alpine \
  sh -c 'cd /data && tar -xzf /backup/你的图片备份.tar.gz'
docker compose start api web
```

- 恢复前先做一份现状备份；恢复操作会覆盖数据。
- 上线前后生产未发生需要恢复的故障，因此本次未在生产环境实际执行恢复演练；执行前建议在独立测试 volume 验证。

## 8. 回滚到旧版

旧 v2 文件和数据在 `/opt/xiaoliangkou-canteen`，服务名 `xiaoliangkou-canteen` 已禁用自启。仅在确认可接受数据回退时执行：

```bash
cd /opt/xiaoliangkou-v4
docker compose stop web
systemctl enable --now xiaoliangkou-canteen
```

- 旧服务会占用 8787，因此必须先停新 web。
- 旧系统只拥有**切流时刻**的 JSON 数据；新系统切流后产生的订单/菜单修改不会自动回到旧系统。
- 要重新回到 v4：`systemctl stop xiaoliangkou-canteen`，再 `docker compose start web`。
- 旧的 `Docker/房间服务` 已在本次部署前被外部移除；本手册不包含恢复该服务的内容。

## 9. 域名、ICP 与 HTTPS

- 目前无法通过 `www.ghfspark.cn` 访问，原因是阿里云 ICP 拦截，不是应用问题。
- 在阿里云侧完成 ICP 备案后：
  1. 把 `config/notify.json` 的 `publicBaseUrl` 改成最终域名。
  2. 如果仍用 8787 HTTP，域名可以直接访问；若要去掉端口并使用 HTTPS，需要安全组放行 80/443，并把 `frontend/Caddyfile` 的站点地址改为 `www.ghfspark.cn`（Caddy 自动 HTTPS）后重建 web 镜像。
  3. 重新验证域名访问、通知链接和 AI 状态。
- 当前 `www.ghfspark.cn` 的 A 记录指向 `39.96.217.54`；根域名 `ghfspark.cn` 未配置 A 记录。

## 10. 安全与排障

- 当前没有登录/访问口令，任何人都能读取菜单/订单、修改菜单、调用 AI 或上传接口。AI 接口有内存级 IP 限流，但这不能代替访问控制。
- 建议后续优先：共享口令/登录 → HTTPS → PushPlus 点餐 token → 定时备份。
- 8788 在阿里云安全组上不可达；预发时只能从 ECS 内网访问，最终通过 8787 对外。
- 排查顺序：`docker compose ps` → `docker compose logs api` → `docker compose logs web` → `curl 127.0.0.1:8787/api/health`。
- AI 状态异常先看 `config/ai.json` 权限/字段，再查 API 日志；不要打印或粘贴 API Key。
- 数据库连接：只通过 Compose 网络 `db:5432`；不要把 5432 暴露到公网。
