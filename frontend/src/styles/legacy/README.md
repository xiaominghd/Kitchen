# legacy 旧样式存档

本目录保存自 v2 根目录 `public/` 复制的整页样式，供后续页面 agent 参考或复用片段：

- `order.css` ← `public/order.css`（v2 点餐页：奶油白 / 深绿 / 陶土橙，衬线标题）
- `kitchen.css` ← `public/kitchen.css`（v2 后厨页：炭黑操作台 / 橙色强调 / 小票纸张）

**它们默认不被 `main.tsx` 或任何页面导入。** 共享设计基础（变量、重置、按钮/输入）已提取到：

- `src/styles/tokens.css`
- `src/styles/base.css`

使用前请注意：

1. 两份旧样式都会设置全局 `:root`、`body`、重置与焦点样式，并包含同名变量
   （如 `--paper`、`--shadow-card`），**不要同时整份导入**，否则会互相覆盖。
2. 旧样式使用通用类名（`.btn`、`.masthead`、`.k-btn`、`.k-ticket` 等），
   与现有页面的类名可能冲突。建议把需要的片段复制到
   `src/pages/OrderPage.css` 或 `src/pages/KitchenPage.css` 中再调整。
3. 如果直接整份导入某一份旧样式，请在对应页面根部保留
   `theme-order` / `theme-kitchen` 容器，并自行检查 body 背景是否符合预期。
4. 这两份文件是静态存档，不会自动跟随根目录 `public/` 的后续修改更新。
