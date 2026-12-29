# create-bmplugin

创建 BiliMusic 插件项目的脚手架。

## 安装

从 npm 直接创建项目：

```sh
pnpm create bmplugin@{{version}} my-plugin
# 或
npx create-bmplugin@{{version}} my-plugin
```

只在 GitHub Release 发布或尚未发布到 npm 的版本，把对应 Release 的 tarball 写成开发依赖
（npm 与 pnpm 都支持），再用本地 bin 运行：

```json
{
  "devDependencies": {
    "create-bmplugin": "{{release-url}}"
  }
}
```

```sh
pnpm install
pnpm exec create-bmplugin my-plugin
```

示例中的版本号与下载链接在发布时替换为当次 tag。在仓库内开发时先构建，再运行本地 CLI：

```sh
pnpm --filter create-bmplugin run build
node packages/create-bmplugin/dist/cli.js my-plugin
node packages/create-bmplugin/dist/cli.js my-workspace --template monorepo
```

## 模板

先选页面形式，再选框架。标准页由宿主渲染，需要 0.6.0 的标准页能力；标准页只支持
Preact，Vue、React、Svelte 使用各自的自定义页（WebView）模板。

- `standard-preact`（默认）— Preact 11.3.0 与宿主组件；`preact` 在生成的 `package.json` 中精确固定为 `11.3.0`，不要改成版本范围；视图元数据和 UI 合写在 `src/views/<id>/ui.tsx`
- `svelte`（自定义页默认）— TypeScript 后端与 Svelte 5 视图，附 Svelte 官方 AI 工具
- `vanilla-ts` — TypeScript 后端与普通 TypeScript 视图
- `react`、`vue` — 对应框架的视图；已存在但不在第一批推荐范围内
- `view-only` — 最小后端入口加一个视图
- `monorepo` — pnpm workspace，生成完整 Svelte 示例插件与普通共享包

除 `view-only` 和 `--minimal` 外，每个模板都会生成可构建的示例：标准页模板包含
`src/commands/example.ts`、`src/themes/example.ts`、`src/icons/example.ts`、
`src/activation.ts` 和 `src/configuration.ts`，其他模板也包含对应的命令、主题、图标主题、
激活事件和设置。示例文件用注释说明自动发现位置、id/title 回退和显式配置的覆盖优先级，
构建安装后可直接看到 "Example view"/"Example command"，也可以就地改成自己的实现。

## 常用参数

- `--template <name>` — 选择模板，默认 `standard-preact`
- `--name <package-name>`、`--id <author.tool>` — 覆盖包名与 manifest id
- `--platforms <list>` — 逗号分隔的平台，默认 `windows,macos,linux`
- `--minimal` — 只保留视图骨架与空目录（仅单插件模板）
- `--svelte-ai` / `--no-svelte-ai` — Svelte 与 monorepo 模板是否附带官方 AI 工具，默认附带
- `--no-install`、`--no-git`、`--force`、`--yes`
- `--package-manager <pnpm|npm|yarn|bun>` — monorepo 模板要求 pnpm

生成项目的依赖固定在仓库已验证的版本，清单见 `src/pins.ts`；`pins.test.ts` 会在版本漂移时失败。

## Svelte AI 设施

`svelte` 模板默认生成官方 Svelte AI 工具链，`--no-svelte-ai` 可关闭；monorepo 模板把同一套文件生成在 workspace 根，其他模板不生成这些文件。

- `.mcp.json` — 启动 `npx -y @sveltejs/mcp` stdio 服务器；
- `AGENTS.md`、`.claude/CLAUDE.md` — 约束 Svelte 5 写法与 MCP 工具用法；
- `.claude/agents/svelte-file-editor.md` — 面向 `.svelte`/`.svelte.ts` 的编辑子代理；
- `.claude/skills/` — `svelte-code-writer` 与 `svelte-core-bestpractices` 两个官方 skill。

生成项目的 README 会列出各家 harness 的接入步骤：Claude Code 首次打开时批准项目
`svelte` MCP 服务器（选择 "Use this and all future MCP servers" 可长期启用）；Cursor、
VS Code、Codex CLI、GitHub Copilot CLI 需要按 README 手动添加一次
`npx -y @sveltejs/mcp` stdio 服务器。`.mcp.json` 有意保持上游未锁版本的
`npx -y @sveltejs/mcp`，需要可复现工具链时自行 pin 版本。上游说明见
[svelte.dev/docs/ai](https://svelte.dev/docs/ai)。

文件从 [sveltejs/ai-tools](https://github.com/sveltejs/ai-tools) vendoring，来源 commit
记录在 `src/svelte-ai.ts` 顶部。升级时复制上游 `tools/instructions`、`tools/skills` 与
`tools/agents`，更新 commit 注释，并单独提交 + 跑 `scaffold.test.ts` 的文件快照。

## 生成的 tsconfig

单插件模板生成 solution + 三个 project，按运行环境分开检查：

- `tsconfig.backend.json`：`src/**`（排除 `src/views`），只有 ECMAScript lib，后端用 `document`、`process` 会报错；
- `tsconfig.views.json`：标准页检查 `src/views/**` 且不提供 DOM lib；自定义页检查 `src/views/**` 并允许 DOM，Svelte/Vue/React 各自补框架类型与 JSX；
- `tsconfig.node.json`：Vite/Vitest 配置、`tests/**` 以及测试 import 的后端源码，允许 Node 全局；
- `tsconfig.json`：solution，只放 `references`；`tsc -b` 一次检查全部 project。

`pnpm run typecheck` 已按模板改写：Svelte 先跑 `svelte-check --tsconfig ./tsconfig.views.json`，Vue 先跑
`vue-tsc -p tsconfig.views.json`，再对 backend/node 跑 `tsc -b`；其余模板直接 `tsc -b`。

阶段一不提供 `URL`、`URLSearchParams` 等平台全局的 ambient 类型，后端不要用 DOM/Node 类型兜底；
等 `@bilimusic/plugin-runtime/globals` 发布后进入阶段二。

## 生成后

CLI 结束时会按模板打印下一步、查看 demo 的顺序和常用命令。单插件项目：

```sh
pnpm install
pnpm run dev          # 自定义页：打开 Vite 地址下的 /src/views/home/
pnpm run test
pnpm run typecheck
pnpm run build        # 标准页：生成 .bmplugin 后在 BiliMusic 安装
```

自定义页（svelte、react、vue、vanilla-ts、view-only）可以直接在浏览器里看 demo；
标准页由宿主渲染，Vite dev server 单独打开看不到页面，需要构建 `.bmplugin` 后在
BiliMusic 里安装并打开设置页。示例会按模板生成：标准模板始终带示例，svelte、react、vue、vanilla-ts 在非 minimal 时带示例，view-only 保持最小。
monorepo 项目在根目录执行 `pnpm install`，随后 `pnpm run dev`、`pnpm run build`、
`pnpm run typecheck` 与 `pnpm run test` 会通过 `scripts/plugins.mjs` 与根 `vitest.config.mts`
覆盖 `packages/*` 中带 `bmplugin.config.ts` 的插件；`pnpm run dev` 会并行启动每个示例插件，
打开对应 Vite 地址下的 `/src/views/home/`。

## 许可证

MIT，见包内 `LICENSE`。
