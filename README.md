# bilimusic-plugin

BiliMusic 插件开发 monorepo。这里承载插件工具链、官方插件源码与跨仓契约测试；宿主应用（[licpp/BiliMusic-Desktop](https://github.com/licpp/BiliMusic-Desktop)）只消费发布产物与 `plugin.json` 元数据。

## 状态

初始化基线：工作区、工具链、本地门禁与 CI 已就位，包目录按后续 PR 逐个加入。当前没有可发布的包，`pnpm test` 以 0 个测试通过。

## 环境

- Node.js 24（`>=24 <25`）
- pnpm 12.26.0（通过 `corepack` 或 `npm i -g pnpm@12.26.0`）

## 常用命令

```sh
pnpm install          # 安装依赖，并把 .githooks 装成 pre-push 钩子
pnpm typecheck        # tsgo（TypeScript 7 原生预览）做类型检查
pnpm lint             # ESLint，0 告警
pnpm format           # oxfmt 格式化
pnpm test             # Vitest unit + contract
pnpm e2e              # 契约 E2E（mock host）
pnpm ci               # pr 门禁：secrets、lint、format、typecheck、test、audit
pnpm ci:full          # 追加 E2E
```

CI 与本地跑同一组命令（`scripts/dev/ci-local.mjs`）；本地确实无法执行的步骤应报 `blocked`，不要伪装成通过。

## 目录

```
packages/    公开包与插件源码；目录用短名，发布名写在 package.json
e2e/         契约 E2E 与夹具（MCP 客户端 ↔ mock host）
scripts/dev/ 本地门禁
types/       全局类型声明的占位目录
```

插件包的目录规则：只有包含 `bmplugin.config.ts` 的目录才是插件包；共享代码放 `packages/shared/*` 或 `tooling/*`。

## 版本与发布

- 各包独立 semver；npm 包、payload `schemaVersion`、信封 `format` 与 `engine.version` 是四个独立版本轴。
- 发布只从受保护的 GitHub environment 手工触发；PR 不能发布任何产物。
- 已发布版本不可撤回，只能 deprecate 并升版本。

## 许可证

MIT，见 [LICENSE](LICENSE)。
