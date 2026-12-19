# 小两口食堂

> 只属于我们两个人的家庭点餐小食堂。她点菜，我下厨。

一个零依赖、打开就能用的手机网页版点餐小应用。点餐和接单已经被拆成两个真正独立的页面：她打开点餐页选菜、提交；你打开接单页收到订单，按 **接单 → 开做 → 开饭** 推进。厨房页还内置了菜品和分类管理，不用改代码就能调整菜单。另有一个独立的 `/test` 产品演示页，适合直接发给朋友看。

<p>
  <img src="screenshots/order-mobile.png" width="31%" alt="独立点餐页">
  <img src="screenshots/kitchen-order-mobile.png" width="31%" alt="独立接单页">
  <img src="screenshots/menu-manager-mobile.png" width="31%" alt="菜单管理">
</p>

## 在线地址（已部署到阿里云）

| 页面 | 地址 | 用途 |
| --- | --- | --- |
| 点餐页 | **<http://www.ghfspark.cn:8787>** | 女朋友选菜、下单、看进度 |
| 接单 / 厨房页 | **<http://www.ghfspark.cn:8787/kitchen>** | 你接单、做饭，管理菜品和分类 |
| 产品演示页 | **<http://www.ghfspark.cn:8787/test>** | 给大家看的交互展示；不接真实数据、不含消息管理 |

- 域名 `www.ghfspark.cn` 已解析到 `39.96.217.54`，当前通过 **HTTP + 8787** 访问；原 IP 地址仍然可用。
- 手机用 Wi-Fi 或流量都能打开，不需要和你家电脑连同一个网络。
- 两个页面是独立设计：点餐页是暖色菜单，接单页是深色后厨操作台；页面上没有“点餐/厨房”切换按钮。
- 建议把两个地址分别存在各自手机的书签或主屏幕。旧的 `#chef` 书签会自动跳到 `/kitchen`。
- `/test` 是独立展示页：不读取真实订单/菜单、不写入任何数据，也不含消息管理；所有演示操作只存在浏览器内存里，刷新即重置。
- 服务运行在阿里云 ECS 上，由 systemd 托管并设置开机自启；你关掉自己的电脑不会影响它。

## 怎么用

1. 她在点餐页选菜、写备注、选择开饭时间，点「发送给大厨」。
2. 你在接单页看到小票，点「接单」。
3. 开始做饭时点「开始做饭」。
4. 做好后点「开饭啦」，她那边会收到开饭提醒和庆祝弹层。
5. 如果临时做不了，可以在小票上点「今天做不了」，这一单会被取消。

同一时间只保留一个进行中的订单，避免两个人在不同设备上同时点出两桌菜。进行中的订单可以直接加菜，不用重新提交。

## 已经能做什么

- **两个独立页面**：`/` 是点餐页，`/kitchen` 是接单/厨房页；两套布局、两套视觉，不再共用一个角色切换开关。
- **产品演示页**：`/test` 用纯前端模拟两端流程，观众可以当场点菜、接单、开饭；页面不连接真实数据，也不含消息管理。
- **点餐页**：真实分类筛选、搜索、收藏（保存在当前设备）、数量加减、购物车、备注、开饭时间、我的订单进度、取消未接单订单。
- **菜单管理**：在接单页的「菜单管理」里新增、编辑、删除菜品；新增、改名、删除分类；改动会实时同步到点餐页，不需要重启服务。
- **菜品内容**：18 道家常菜，下饭菜、清爽小炒、汤羹、主食、甜品共 5 个分类；菜品包含 emoji、渐变、标签、时间、难度和描述。
- **实时同步**：点餐端提交后，接单页立刻出现小票；接单、开做、开饭都会实时回传；菜单修改也会实时同步。
- **订单协作**：一单进行中也能加菜；待接单时可以取消；完成后可以「上次吃得不错，照旧来一份」。
- **开饭庆祝**：接单页点「开饭啦」后，点餐端会弹出带彩纸的庆祝画面。
- **微信推送（PushPlus）**：新订单、加菜、接单、开做、开饭、取消会按角色发到对应微信；配置好后页面没开着也能收到。
- **自动保存**：订单和菜单分别保存在服务器的 `data/orders.json`、`data/menu.json`，重启服务后还在。

## 云端运行与维护

- 服务器：阿里云 ECS，地域 `cn-beijing`，实例 `i-2ze13xzzreww2c7c48vg`
- 公网地址：`www.ghfspark.cn:8787`（域名解析到 `39.96.217.54`；入方向安全组已放行 TCP 8787）
- 系统：Alibaba Cloud Linux 3，Node.js 20
- systemd 服务名：`xiaoliangkou-canteen`（运行账号 `canteen`，开机自启）
- 代码目录：`/opt/xiaoliangkou-canteen`
- 订单数据：`/opt/xiaoliangkou-canteen/data/orders.json`
- 菜单数据：`/opt/xiaoliangkou-canteen/data/menu.json`

可以在阿里云 Workbench 终端或本机 `workbench` CLI 里执行维护命令：

```bash
# 查看服务状态
systemctl status xiaoliangkou-canteen

# 看最近日志
journalctl -u xiaoliangkou-canteen -n 50 --no-pager

# 重启服务
systemctl restart xiaoliangkou-canteen
```

本机也可以用 Workbench CLI 直接执行，例如：

```powershell
workbench exec -i i-2ze13xzzreww2c7c48vg -r cn-beijing --command "systemctl status xiaoliangkou-canteen"
```

### 备份云端数据

```bash
cp /opt/xiaoliangkou-canteen/data/orders.json /tmp/orders-backup-$(date +%F).json
cp /opt/xiaoliangkou-canteen/data/menu.json /tmp/menu-backup-$(date +%F).json
```

需要长期保留时，把备份文件下载到自己电脑存档即可。

### 重置云端数据

只有在确认不要旧数据时才这样做。停止服务、删除对应文件、再启动：

```bash
systemctl stop xiaoliangkou-canteen
rm /opt/xiaoliangkou-canteen/data/orders.json
systemctl start xiaoliangkou-canteen
```

- 删除 `orders.json`：订单号会重新从 `#1001` 开始。
- 删除 `menu.json`：菜单会从 18 道默认菜重新生成，之前的菜品和分类修改会丢失。

### 更新云端代码

把新的 `server.js`、`menu-store.js`、`notify.js`、`public/` 和 `README.md` 覆盖到 `/opt/xiaoliangkou-canteen/`，**保留 `data/` 和 `config/notify.json`**，然后执行 `systemctl restart xiaoliangkou-canteen`。

## 点餐页：给女朋友的那一页

- `/` 独立打开，没有厨房按钮、没有接单操作。
- 搜索、分类、收藏三种找菜方式；收藏保存在当前手机浏览器。
- 每张菜卡可以做数量加减；底部购物条随时显示已选份数和预计时间。
- 提交前可以选择备注和开饭时间；如果当前已经有一单在制作，会改成「加菜」并合并到这一单。
- 当前订单会显示已下单、已接单、烹饪中、开饭四个阶段；只有待接单时可以取消。
- 开饭时会出现庆祝弹层；上次完成的订单可以照旧再来一份，已删除的菜会被跳过并提示。

桌面端效果：

![桌面端点餐页](screenshots/order-desktop.png)

## 接单页：给你的后厨操作台

- `/kitchen` 独立打开，深色工单风格；顶部有连接状态和「去点餐页」链接。
- 接单 Tab：待处理小票、接单 / 开始做饭 / 开饭 / 今天做不了、备注、时间和份数、历史记录。
- 菜单管理 Tab：菜品新增、编辑、删除；分类新增、改名换 emoji、删除。删除有菜品的分类会被服务端拒绝，并显示原因。
- 菜单改动会实时同步到点餐页；菜品表单包含名称、emoji、分类、描述、标签、分钟、难度和渐变配色。
- 本版本不做售罄/上下架状态。

## 产品演示页（/test）

地址：**<http://www.ghfspark.cn:8787/test>**

- 专门用来给别人展示系统：点餐页、接单页并排出现，页面内自带四个工作状态的步骤条。
- 观众可以当场点菜、发送给大厨、在接单页接单 / 开始做饭 / 开饭，点餐页会同步出现进度和庆祝画面。
- 演示只使用浏览器内存里的四个示例菜品，**不调用 `/api/`、不连接真实订单或菜单，也不含消息管理**；刷新后全部重置。
- 页面顶部还有两端的真实界面预览，底部有菜单管理真实截图；手机和桌面端都适配。
- 这个页面设置了 `noindex`，适合把链接直接发给朋友看，不会被搜索引擎当成正式入口。

<p>
  <img src="screenshots/test-page-mobile.png" width="34%" alt="产品演示页手机端">
</p>

[查看产品演示页桌面版长图](<screenshots/test-page-desktop.png>)

## 微信消息推送（PushPlus）

云端已经接入 PushPlus 微信推送，使用两份独立的 token，把不同事件发给对应的人：

- **厨房微信**：收到「新订单」「她又加菜啦」「她取消了订单」。
- **点餐微信**：收到「大厨接单啦」「开始做饭啦」「开饭啦」「大厨取消了订单」。

消息里会带上菜品、数量、备注、希望开饭时间，以及打开对应页面的链接（厨房页 `/kitchen`，点餐页 `/`）。

### 开通步骤

1. 用微信打开 <https://www.pushplus.plus>，微信扫码登录并关注 PushPlus 服务号。
2. 按网站提示完成**实名认证**。PushPlus 从 2024 年起要求发送消息的账号完成实名，未实名无法调用发送接口。
3. 在 PushPlus 里创建一个**消息 token**（推荐，可以单独删除和更换；也可以直接复制「用户 token」）。把 token 当作发消息的密码保管。
4. 你们两个各注册一个账号，分别拿到厨房 token 和点餐 token。把两个 token 填到云端配置文件 `/opt/xiaoliangkou-canteen/config/notify.json`：

```json
{
  "publicBaseUrl": "http://www.ghfspark.cn:8787",
  "pushplus": {
    "enabled": true,
    "tokens": {
      "kitchen": "这里填厨房的 token",
      "customer": "这里填点餐的 token"
    }
  }
}
```

5. 填好后执行 `systemctl restart xiaoliangkou-canteen`。

配置文件放在 `config/` 下，不在 `public/` 里，不会被网页直接访问；云端文件权限建议保持 `600`、属主 `canteen:canteen`。模板见 [config/notify.example.json](<config/notify.example.json>)。

可以在服务器上查看通知是否配置成功（不会返回 token 本身）：

```bash
curl -s http://127.0.0.1:8787/api/notify/status
```

PushPlus 的微信渠道限制以官方文档为准：实名用户每天约 200 次请求、每分钟 5 次。具体见 [发送消息接口限制](https://www.pushplus.plus/doc/help/limit.html) 和 [消息接口文档](https://www.pushplus.plus/doc/guide/api.html)。发送失败不会影响下单和厨房流程，失败信息会写进 `journalctl -u xiaoliangkou-canteen` 的日志里。

## 本机版（备用）

电脑版仍然保留，适合断网时演示或开发调试。本机版和云端的数据**不互通**。

电脑需要 Node.js 18 或更高版本：

1. 双击项目里的 `start.bat`。
2. 会弹出一个黑色窗口，通常会自动用默认浏览器打开 `http://localhost:8787`；如果没有自动打开，手动访问这个地址即可。
3. 接单页是本机的 `http://localhost:8787/kitchen`。
4. 黑色窗口不要关，关了本机食堂就停止营业。

本机手机访问：手机和电脑连接同一个 Wi-Fi，在手机浏览器里输入启动窗口打印的地址，例如 `http://192.168.1.144:8787`。第一次启动时 Windows 防火墙可能弹窗，选择「允许访问」。

## 当前版本的边界

- **没有访问口令**：只要知道地址，任何人都能打开点餐页，也能打开 `/kitchen` 查看订单、修改或删除菜单、清空历史。因为现在服务在公网上，强烈建议下一步给两个页面加一个只属于你们两人的访问口令。
- **目前是 HTTP**：域名已绑定，但还没有配置 HTTPS 证书，也没有监听 80/443，所以访问地址仍然带 `:8787` 端口；浏览器里可能会显示“不安全”。
- **微信推送依赖 PushPlus**：它是微信消息，不是手机系统通知；消息可能被折叠，不能保证每次都响铃。PushPlus 服务异常或 token 失效时，页面内实时状态仍然正常。
- **只保留一个进行中的订单**：适合两个人一顿饭的节奏，不支持同时开多桌。
- **不做售罄/上下架**：菜品只有新增、编辑、删除；菜多了以后可以再加供应状态。
- **目前是手机网页版**：尚未打包成微信小程序。当前界面和数据层适合之后直接包成小程序或做成 PWA。
- **依赖云服务器和 8787 端口**：服务器停机、服务停止，或者阿里云安全组规则关闭，都会导致打不开。

## 下一阶段可以加

- **访问口令**：保护点餐页和 `/kitchen`，避免别人看到订单或改菜单。
- HTTPS（域名已绑定；需要开放 80/443 并配置证书，就能去掉 `:8787`）。
- 手机系统级推送（不依赖微信/PushPlus，例如服务端 Web Push 或专用推送 App）。
- 订单修改：已接单后修改备注、开饭时间或减菜。
- 菜谱步骤、食材清单、购物清单。
- 纪念日菜单、照片记录之类的仪式感功能。

## 技术说明

- **运行零 npm 依赖**：Node.js 内置 HTTP 服务、文件存储和 Server-Sent Events 实时推送；前端是原生 HTML/CSS/JS，没有构建步骤。
- 实时同步使用 SSE（`/api/events`）：订单变更发 `orders` 事件，菜单/分类变更发 `menu` 事件。
- 菜单运行时数据由 `menu-store.js` 负责，首次从种子生成，之后持久化；菜单接口在 `server.js` 中。
- `/test` 展示页由 `test.html`、`test.css`、`test.js` 实现，完全在前端内存里模拟，不调用 API，也不写入订单或菜单文件；展示用的真实界面截图放在 `public/showcase/`。
- 微信通知通过 PushPlus 的 HTTPS 接口发送，不需要安装额外 npm 包。
- 订单数据只保存在本机或自己服务器上；开启微信推送后，会把菜名、备注、状态和订单链接发送给 PushPlus 用于下发微信消息。
- 开发规格在 [docs/v2-spec.md](<docs/v2-spec.md>)。

```text
小两口食堂/
├─ start.bat                    双击启动本机版
├─ server.js                    本地/云端服务、订单和菜单接口、SSE 推送
├─ menu-store.js                菜单与分类的运行时存储和校验
├─ notify.js                    微信推送事件与 PushPlus 发送
├─ config/notify.example.json   微信推送配置模板
├─ docs/v2-spec.md              v2.0 开发规格
├─ public/
│  ├─ index.html                独立点餐页结构
│  ├─ order.css                 点餐页样式
│  ├─ order.js                  点餐页交互
│  ├─ kitchen.html              独立接单/厨房页结构
│  ├─ kitchen.css               接单页样式
│  ├─ kitchen.js                接单页与菜单管理交互
│  ├─ test.html                 产品演示页结构
│  ├─ test.css                  产品演示页样式
│  ├─ test.js                   展示页纯前端模拟交互
│  ├─ showcase/                 展示页使用的真实界面截图
│  ├─ menu.json                 18 道默认菜种子
│  └─ favicon.svg
├─ data/
│  ├─ orders.json               订单数据
│  └─ menu.json                 菜单运营数据（首次启动生成）
├─ screenshots/                 点餐页、接单页、菜单管理和展示页截图
└─ README.md
```
