# bilimusic-plugin

BiliMusic 插件开发 monorepo。这里承载插件工具链、实用插件源码（个人命名空间 `sunsy30.*`，投稿到 [BiliMusic-Plugins](https://github.com/licpp/BiliMusic-Plugins)）与跨仓契约测试；宿主应用（[licpp/BiliMusic-Desktop](https://github.com/licpp/BiliMusic-Desktop)）只消费发布产物与 `plugin.json` 元数据。

## 状态

工作区、工具链、本地门禁与 CI 已就位。`@sunsy30-repo/bmfts`、`@sunsy30-repo/bmfts-minisearch`、
`@bilimusic/vite-bmplugin` 与 `create-bmplugin` 已有 npm 发布，`@bilimusic/plugin-testbed-client`
尚待首次发布；各包可用版本以 npm 与 [Releases](https://github.com/Sunsy30/bilimusic-plugin/releases) 为准。
发布 workflow、tag 约定与首次发布步骤见 [版本与发布](docs/releasing.md)；
`@bilimusic/vite-bmplugin` 与 `create-bmplugin` 的 npm Trusted Publisher 已配置，后续 tag 发布走 OIDC。

## 环境

- Node.js 22.18 或更高（`>=22.18`；CI 使用 22.x 与 24）
- pnpm 12.26.0（通过 `corepack` 或 `npm i -g pnpm@12.26.0`）

## 安装

从 npm 安装，运行时依赖和开发依赖分开装：

<!-- install:npm:start -->

```sh
# pnpm
pnpm add @sunsy30-repo/bmfts@^0.4.1 @sunsy30-repo/bmfts-minisearch@^0.7.0
pnpm add -D @bilimusic/vite-bmplugin@^0.3.0 create-bmplugin@^0.3.0 @bilimusic/plugin-testbed-client@^0.1.0

# npm
npm install @sunsy30-repo/bmfts@^0.4.1 @sunsy30-repo/bmfts-minisearch@^0.7.0
npm install --save-dev @bilimusic/vite-bmplugin@^0.3.0 create-bmplugin@^0.3.0 @bilimusic/plugin-testbed-client@^0.1.0
```

<!-- install:npm:end -->

npm 上还没有的版本（包括尚未首次发布的包），可以直接安装
[Releases](https://github.com/Sunsy30/bilimusic-plugin/releases) 里对应 tarball 的 URL，npm 与 pnpm 都支持：

<!-- install:tarball:start -->

```sh
# pnpm
pnpm add https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-v0.4.1/sunsy30-repo-bmfts-0.4.1.tgz
pnpm add https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-minisearch-v0.7.0/sunsy30-repo-bmfts-minisearch-0.7.0.tgz
pnpm add -D https://github.com/Sunsy30/bilimusic-plugin/releases/download/vite-bmplugin-v0.3.0/bilimusic-vite-bmplugin-0.3.0.tgz
pnpm add -D https://github.com/Sunsy30/bilimusic-plugin/releases/download/create-bmplugin-v0.3.0/create-bmplugin-0.3.0.tgz
pnpm add -D https://github.com/Sunsy30/bilimusic-plugin/releases/download/plugin-testbed-client-v0.1.0/bilimusic-plugin-testbed-client-0.1.0.tgz

# npm
npm install https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-v0.4.1/sunsy30-repo-bmfts-0.4.1.tgz
npm install https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-minisearch-v0.7.0/sunsy30-repo-bmfts-minisearch-0.7.0.tgz
npm install --save-dev https://github.com/Sunsy30/bilimusic-plugin/releases/download/vite-bmplugin-v0.3.0/bilimusic-vite-bmplugin-0.3.0.tgz
npm install --save-dev https://github.com/Sunsy30/bilimusic-plugin/releases/download/create-bmplugin-v0.3.0/create-bmplugin-0.3.0.tgz
npm install --save-dev https://github.com/Sunsy30/bilimusic-plugin/releases/download/plugin-testbed-client-v0.1.0/bilimusic-plugin-testbed-client-0.1.0.tgz
```

<!-- install:tarball:end -->

脚手架用 `pnpm create bmplugin` 或 `npx create-bmplugin`；只发 Release 的版本用上面的 URL
安装后执行 `pnpm exec create-bmplugin`。`publish_npm=false` 的提前体验版本
只以 URL 依赖的方式发布；URL 固定在那个 tarball 上，升级时改地址。各包 README 的安装
示例会在发布时替换成当次版本号与下载地址。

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
pnpm check:package    # 构建公开包并校验 npm tarball 内容
pnpm check:host-snapshot # 校验已安装宿主 SDK 与 host-sdk.json 快照一致
pnpm cpd              # jscpd 重复代码扫描
pnpm e2e              # 契约 E2E（stub wire、fake testbed 子进程、fake adb；真实宿主需 BILIMUSIC_TESTBED_BIN）
pnpm ci               # pr 门禁：push 的全部检查（含 E2E）+ audit
pnpm ci:full          # 发布前门禁：同 pr（保留给 release workflow）
```

## 创建插件

`create-bmplugin` 提供单插件模板（`standard-preact`、`vanilla-ts`、`svelte`、`react`、`vue`、`view-only`）和
`monorepo` 模板。已发布到 npm，可以直接创建项目：

```sh
pnpm create bmplugin@latest my-plugin
# 或
npx create-bmplugin@latest my-plugin
pnpm create bmplugin@latest my-plugins --template monorepo
```

只发 Release 的版本用上文 URL 安装后执行 `pnpm exec create-bmplugin`。在仓库内开发时，
先构建再运行本地 CLI：

```sh
pnpm --filter create-bmplugin build
node packages/create-bmplugin/dist/cli.js my-plugin
node packages/create-bmplugin/dist/cli.js my-plugins --template monorepo
```

单插件项目生成后可直接 `pnpm install && pnpm run dev`；`--minimal` 只对单插件模板生效。
monorepo 模板生成 `packages/example`（完整 Svelte 示例插件）和 `packages/shared/utils`
（普通共享包），共享包不会被视为插件；该模板要求 pnpm。生成项目的根命令
`dev`/`build`/`typecheck` 由 `scripts/plugins.mjs` 分发，测试由根 `vitest.config.mts`
聚合，详见下文目录规则。

## 发布产物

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

CI 与本地跑同一组命令（`scripts/dev/ci-local.ts`）；CI 在 Ubuntu Node 24 上运行完整的 `push`（含契约 E2E），Windows 与 Node 22 只运行与平台或 Node 版本相关的 `push-runtime`（`build`、`typecheck`、`test`、`package`），平台无关检查不重复执行；本地 pre-push 始终运行完整的 `push`。本地确实无法执行的步骤应报 `blocked`，不要伪装成通过。

## 目录

```
packages/                  公开包与插件源码；目录用短名，发布名写在 package.json
packages/create-bmplugin/  create-bmplugin 的 CLI、模板与工具链版本 pin
e2e/                       契约 E2E 与夹具（MCP 客户端 ↔ mock host）
scripts/dev/               本地门禁
types/                     全局类型声明的占位目录
```

插件包的目录规则：只有包含 `bmplugin.config.ts` 的目录才是插件包；共享代码放
`packages/shared/*` 或 `tooling/*`。生成的 monorepo 里，`scripts/plugins.mjs` 枚举
`packages/*` 的直接子目录并按 `bmplugin.config.ts` 判定插件，根 `vitest.config.mts`
复用同一枚举聚合各插件的测试。

## 版本与发布

- 各包独立 semver；npm 包、payload `schemaVersion`、信封 `format` 与 `engine.version` 是四个独立版本轴。
- 发布只从受保护的 GitHub environment 手工触发；PR 不能发布任何产物。
- 已发布版本不可撤回，只能 deprecate 并升版本。

版本轴、兼容策略、发布前检查与 deprecate/回滚步骤见 [docs/releasing.md](docs/releasing.md)。

Testbed 合同版本、宿主版本、客户端版本与已知缺口见 [docs/testbed-compatibility.md](docs/testbed-compatibility.md)。

## 许可证

MIT，见 [LICENSE](LICENSE)。
