# HelloKitchen 安卓壳（Expo）

把现有 HelloKitchen v4.7.6 H5 装进一个安卓 App 壳：页面、SSE 实时更新、Cookie 会话、AI、用餐照片上传都继续走线上 Web，不复制后端。

当前加载地址：

`http://39.96.217.54:8787`

当前正式入口仍是线上的 H5；这个工程只是本地安卓壳，不参与后端和 Web 的部署。

## 快速开始

```powershell
cd mobile
npm install
npm start
```

用手机 Expo Go 扫码预览。因为当前地址是 HTTP，Expo Go 是否允许明文网络取决于它自己的策略；如果页面一直打不开，改用本机构建或 EAS 开发包：

```powershell
# 需要本机 Android Studio / Android SDK
npm run android
```

`npm run android` 会使用已生成的 `android/` 原生工程（该目录在 `.gitignore` 里，由 `expo prebuild` 生成）。

如果 Windows 下导出/构建时报 Hermes 无法写入系统 Temp（`hermesc ... permission denied`），把 `TEMP` 和 `TMP` 指向一个简单可写的目录（例如工程所在盘的临时目录）后重试；也可以在云端用 EAS 构建。

## 构建 APK

需要 Android 工具链或 EAS 账号。两种方式：

- 本机：用 Android Studio 打开 `android/`，或执行 `npx expo run:android`；
- 云端：`npx eas-cli@latest build -p android --profile preview`（`eas.json` 已包含 `preview` 和 `production`；首次使用 EAS 会引导创建项目；正式分发还需要自己的签名密钥）。

APK 的正式签名不要提交进 Git。只给两个人用可以直接安装签名包，不需要应用商店；如果以后公开分发或上架，需要另外处理 APP 备案、隐私合规和商店审核。

## HTTP 临时放开

`app.json` 里有两处和相关配置：

```json
"extra": {
  "appUrl": "http://39.96.217.54:8787"
}
```

```json
[
  "expo-build-properties",
  {
    "android": {
      "usesCleartextTraffic": true
    }
  }
]
```

`usesCleartextTraffic: true` 只应作为当前 HTTP 阶段的临时配置。切换到 HTTPS 后同时修改：

1. `app.json` → `expo.extra.appUrl` 改为 `https://` 地址；
2. `app.json` → `expo-build-properties` 的 `android.usesCleartextTraffic` 改为 `false`；
3. 重新执行 `npx expo prebuild --platform android --clean` 同步原生配置，再构建并发布新包。

`expo-build-properties` 是原生构建插件，不会改变 Expo Go 自身的网络策略。当前地址的明文流量已经在 Android 原生工程里打开。

## 当前行为

- App 只有一个 WebView，打开后加载上面的 `appUrl`；
- Android 返回键优先在 WebView 历史里后退，没有历史时退出 App；
- 外站链接用系统浏览器打开；
- 首次打开显示品牌加载页；网络失败显示重试页；
- 键盘弹出时通过 `KeyboardAvoidingView` 缩小 WebView；SDK 58 的 Android 默认 edge-to-edge，系统不会自动缩窗口，入口访问码和邀请朋友表单都靠这一层避免被键盘遮挡；H5 的 viewport 同时加了 `interactive-widget=resizes-content`；
- 每次重新加载项目都会用 `/?launch=<时间戳>` 打开 H5，并设置 `cacheEnabled={false}`；生产 Caddy 也会给静态页面返回 `Cache-Control: no-store`，避免线上更新后 WebView 继续显示旧页面；
- 照片上传走 WebView 的文件选择器（`react-native-webview` 在 Android 上实现了 `onShowFileChooser`）；
- 登录、厨房、访问码、用餐记录等全部由远程 H5 处理，壳不保存任何业务数据；
- PushPlus 通知仍然发到微信，没有接入 App 内推送。

## 已知限制 / 下一步

- H5 里的弹层没有接入 Android 返回键：返回键当前只操作 WebView 历史，不能先关闭打开中的弹层；需要的话可以在壳和 H5 之间加消息桥。
- App 依赖远程 H5；服务器不可达时只能显示重试页，没有离线页面。
- 当前没有 App 内推送；以后需要时再接入 Expo Notifications 或厂商推送。
- `cn.ghfspark.hellokitchen` 是当前包名，正式上架前可以按需要修改；包名确定后不要随意更换。
- iOS 工程只填了 `bundleIdentifier`，没有在本次验证范围内。

## 文件

- `App.tsx`：WebView、加载/错误页、返回键、外链处理；
- `app.json`：应用名、图标、启动页、HTTP 明文开关和当前 H5 地址；
- `assets/`：HelloKitchen 品牌图标、Android 自适应图标和启动图；
- `android/`：`expo prebuild` 生成的原生工程，已忽略，不提交；
- `dist/`：最近一次 `expo export` 产物，已忽略。
