# create-bmplugin

创建 BiliMusic 插件项目的脚手架。0.1.0 尚未发布到 npm；发布前请在仓库内使用：

```sh
pnpm --filter create-bmplugin run build
node packages/create-bmplugin/dist/cli.js my-plugin
node packages/create-bmplugin/dist/cli.js my-workspace --template monorepo
```

发布后可使用 `pnpm create bmplugin` 或 `npx create-bmplugin@latest`。

## 模板

- `svelte`（默认，推荐）— TypeScript 后端与 Svelte 5 视图，附 Svelte 官方 AI 工具
- `vanilla-ts` — TypeScript 后端与普通 TypeScript 视图
- `react`、`vue` — 对应框架的视图；已存在但不在第一批推荐范围内
- `view-only` — 最小后端入口加一个视图
- `monorepo` — pnpm workspace，生成完整 React 示例插件与普通共享包

## 常用参数

- `--template <name>` — 选择模板
- `--name <package-name>`、`--id <author.tool>` — 覆盖包名与 manifest id
- `--platforms <list>` — 逗号分隔的平台，默认 `windows,macos,linux`
- `--minimal` — 只保留视图骨架与空目录（仅单插件模板）
- `--svelte-ai` / `--no-svelte-ai` — Svelte 模板是否附带官方 AI 工具，默认附带
- `--no-install`、`--no-git`、`--force`、`--yes`
- `--package-manager <pnpm|npm|yarn|bun>` — monorepo 模板要求 pnpm

生成项目的依赖固定在仓库已验证的版本，清单见 `src/pins.ts`；`pins.test.ts` 会在版本漂移时失败。

Svelte 模板默认额外写入 `.mcp.json`、`AGENTS.md`、`.claude/CLAUDE.md`、
`.claude/agents/svelte-file-editor.md` 与 `.claude/skills/` 下的两个官方 skills；
`--no-svelte-ai` 可跳过这些文件。生成项目的 README 会列出各家 harness 的接入步骤：
Claude Code 首次打开时批准项目 `svelte` MCP 服务器（选择 "Use this and all future
MCP servers" 可长期启用）；Cursor、VS Code、Codex CLI、GitHub Copilot CLI 需要按 README
手动添加一次 `npx -y @sveltejs/mcp` stdio 服务器。`.mcp.json` 有意保持上游未锁版本的
`npx -y @sveltejs/mcp`，需要可复现工具链时自行 pin 版本。上游说明见
[svelte.dev/docs/ai](https://svelte.dev/docs/ai)。

## 生成后

单插件项目：

```sh
pnpm install
pnpm run dev
pnpm test
pnpm run build
```

monorepo 项目在根目录执行 `pnpm install`，随后 `pnpm run dev`、`pnpm run build`、
`pnpm run typecheck` 与 `pnpm test` 会通过 `scripts/plugins.mjs` 与根 `vitest.config.mts`
覆盖 `packages/*` 中带 `bmplugin.config.ts` 的插件。

## 许可证

MIT，见包内 `LICENSE`。
