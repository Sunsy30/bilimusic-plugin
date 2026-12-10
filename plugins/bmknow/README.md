# bmknow

BiliMusic 知识库插件骨架。本阶段只建立插件边界：清单、设置页壳、来源与分块配置的校验模型，以及以纯函数实现的工具面。索引、blob 持久化和 MCP 注册等 SDK 发布后再接线。

## 范围

- `bmplugin.config.ts`：插件身份 `bilimusic.bmknow`、平台与 `views.open` 权限；设置页由 `src/views/settings/` 自动发现。
- `src/views/settings/`：Svelte 5（runes）设置页，复用 `src/sources/model.ts` 做与工具面一致的校验。
- `src/sources/model.ts`：来源（manual / https）与分块参数的校验，重复 id、明文 HTTP、内嵌凭据都会拒绝。
- `src/tools/sources.ts`：D-31 形状的工具描述符，以及不依赖 SDK 的 `listSources` / `describeSource` 纯函数。
- 不调用 `sdk.mcp.registerTool`（SDK 1.1.0 尚无此 API），也不引入 blob 或索引依赖。

## 校验规则

- 来源 id：`^[a-z][a-z0-9_-]{0,63}$`，同一列表内唯一。
- 名称：1–120 字符；manual 位置：1–2048 字符；http 位置：仅 `https://`，不接受用户名或口令。
- 分块：`maxChars` 200–8000；`overlap` 0–`maxChars / 2`。

## 命令

- `pnpm run dev` — Vite 开发服务器
- `pnpm run build` — 生成 `dist/plugin/production/bilimusic.bmknow-<version>.bmplugin`
- `pnpm test` — 运行测试（模型、工具面、打包清单）
- `pnpm run typecheck` — 类型检查
- `pnpm run plugin:publish` — 通过 vite-bmplugin 投稿

## 手动验收

1. `pnpm run dev` 或构建后装入宿主，打开“知识库设置”。
2. 分别切换浅色/深色主题，确认输入框、按钮和错误文字对比度正常。
3. 把窗口缩到 560 px 以下，确认两列表单折叠为单列、无横向滚动。
4. 提交 `id = Manual`、`http://` 地址或 `overlap > maxChars / 2`，确认字段级错误可见；修正后能显示规范化 JSON。
