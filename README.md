# bilimusic-plugin

BiliMusic 插件开发 monorepo。这里承载插件工具链、官方插件源码与跨仓契约测试；宿主应用（[licpp/BiliMusic-Desktop](https://github.com/licpp/BiliMusic-Desktop)）只消费发布产物与 `plugin.json` 元数据。

## 状态

初始化基线：工作区、工具链、本地门禁与 CI 已就位。`@bilimusic/vite-bmplugin` 已加入 `packages/vite-bmplugin`（尚未发布），带 67 个测试；其余包按后续 PR 逐个加入。

## 环境

- Node.js 24（`>=24 <25`）
- pnpm 12.26.0（通过 `corepack` 或 `npm i -g pnpm@12.26.0`）

## 常用命令

```sh
pnpm prepare          # 开发准备
```

```sh
pnpm install          # 安装依赖，并把 .githooks 装成 pre-push 钩子
pnpm typecheck        # TypeScript 7（tsgo 别名）做类型检查
pnpm lint             # ESLint + 按规则锁定的 warning 预算，基线为空
pnpm lint:update-budget  # 只在下调预算后重写基线
pnpm format           # oxfmt 格式化
pnpm test             # Vitest unit + contract
pnpm cpd              # jscpd 重复代码扫描
pnpm e2e              # 契约 E2E（mock host）
pnpm ci               # pr 门禁：secrets、lint、format、typecheck、test、audit
pnpm ci:full          # 追加 E2E
```

Vite 插件的发布是显式命令，`vite build` 不会触发：

```sh
pnpm --filter <plugin> exec vite-bmplugin publish --dry-run --registry-dir <registry-checkout>
pnpm --filter <plugin> exec vite-bmplugin publish --repo licpp/BiliMusic-Plugins
```

`publish` 只读取已经构建好的 `.bmplugin`，不隐式构建或上传 Release；`--dry-run` 只做本地预览，
不写 PR。

`typescript` 目录固定 6.0.3，因为 typescript-eslint 8.x 只支持 <6.1.0；类型检查用
`tsgo` 别名（`npm:typescript@7.0.2`）。警告预算按规则逐条比较，出现任何未记录的
warning 都会失败，修掉之后再用 `lint:update-budget` 锁住下降后的基线。

CI 与本地跑同一组命令（`scripts/dev/ci-local.ts`）；本地确实无法执行的步骤应报 `blocked`，不要伪装成通过。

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
