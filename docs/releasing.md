# 版本与发布

本文件说明各版本轴、兼容策略、每个包的发布 workflow、发布前检查和 deprecate/回滚步骤。
发布动作只从受保护的 GitHub environment 触发：PR 不能发布任何产物；tag push 先完成
`pack`，再停在 `npm-release` 的审批上，批准后才执行 `npm publish`。

## 版本轴

| 轴           | 位置                                                                                                                                       | 规则                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| npm 包版本   | `@sunsy30-repo/bmfts`、`@sunsy30-repo/bmfts-minisearch`、`@bilimusic/vite-bmplugin`、`create-bmplugin`、`@bilimusic/plugin-testbed-client` | 各自独立 semver，独立发版；一个包升级不要求另一个同步升级                                       |
| 工具链依赖   | `@bilimusic/plugin-sdk`、`@bilimusic/plugin-tools`                                                                                         | 由 `packages/create-bmplugin/src/pins.ts` 固定版本，本仓库不随其版本联动                        |
| 宿主 API     | manifest `hostApiVersion`、`minAppVersion`                                                                                                 | 描述插件与宿主应用的 API 契约，升级需要宿主侧同步                                               |
| 插件产物契约 | payload `schemaVersion`、信封 `format`、`engine.id`                                                                                        | 各自独立；任一变化都必须显式升级并说明迁移方式；`engine.version` 只记录写入版本，不参与兼容判断 |

跨包升级依赖时，同时更新 `pins.ts`、生成模板和本文件，`pins.test.ts` 会拦住漂移。

## 发布单元与顺序

每个公开包都有自己的 tag、workflow 和 npm trusted publisher：

| 包                                 | tag                                | workflow                            | 顺序 |
| ---------------------------------- | ---------------------------------- | ----------------------------------- | ---- |
| `@sunsy30-repo/bmfts`              | `bmfts-v<version>`                 | `release-bmfts.yml`                 | 1    |
| `@sunsy30-repo/bmfts-minisearch`   | `bmfts-minisearch-v<version>`      | `release-bmfts-minisearch.yml`      | 2    |
| `@bilimusic/vite-bmplugin`         | `vite-bmplugin-v<version>`         | `release-vite-bmplugin.yml`         | 3    |
| `create-bmplugin`                  | `create-bmplugin-v<version>`       | `release-create-bmplugin.yml`       | 4    |
| `@bilimusic/plugin-testbed-client` | `plugin-testbed-client-v<version>` | `release-plugin-testbed-client.yml` | 5    |

- 顺序由已发布依赖决定：`@sunsy30-repo/bmfts-minisearch` 的 `@sunsy30-repo/bmfts` 范围、生成模板里固定的
  `@bilimusic/vite-bmplugin` 版本都必须先能安装；倒序发布会留下装不上的版本。
- tag 必须指向 `main` 上包含该版本 `package.json` 的提交。workflow 会校验 tag 与版本、
  `repository.url`，并拒绝不在 `main` 历史里的 tag。
- `@bilimusic/plugin-testkit` 保持 `private: true`，只在本工作区使用，不参与发布。
- `workflow_dispatch` 有两个输入：`publish_npm`（默认 false）决定是否把 tarball 发布到
  npm；`version` 只用于直接在 `main` 上运行、不从 tag 运行的场合，必须是 semver 并与该包
  的 `package.json` 一致。同时给出 tag ref 与 `version` 时两者必须对得上。无论是否发布
  npm，最后都会创建或更新同名 GitHub Release 并挂上 tarball；tag push 与聚合发布都发布
  npm（聚合发布以 `publish_npm=true` 调用）。
- 每个包只有触发器和包名写在自己的 `release-<包>.yml` 里，打包与发布流程放在共享的
  `release-package.yml`（`workflow_call`）。npm trusted publishing 校验的是**调用方**的
  文件名，所以 npmjs.com 上仍填各自的 `release-<包>.yml`；调用方与共享 workflow 都需要
  `id-token: write`。

## 发布流程

1. 在 `main` 上修改目标包的 `version`（连带 `pins.ts`、生成模板与测试），合并并等待 CI 通过。
2. 在包含该版本的 `main` 提交上打 tag：`git tag bmfts-v0.4.0 && git push origin bmfts-v0.4.0`。
3. `pack` job 先校验 tag 指向 `main`、tag 与 `package.json` 版本一致，再执行
   `pnpm install --frozen-lockfile`、`pnpm ci:full` 和
   `node scripts/release/npm-package.ts pack`，把同一个 tarball 上传为 artifact。
4. `publish` job 需要 `npm-release` environment 审批，然后执行
   `npm publish <tarball> --provenance --access public`，并在 registry 暴露
   `dist.integrity` 后核对它与本地 tarball 一致。npm 有时会先接受上传、稍后才
   提供版本元数据；发布命令成功时不会因短暂的 `undefined` 失败，而是带着警告继续
   创建 Release，`--skip-existing` 的补发也会在元数据出现后按相同字节跳过。
5. 无论 npm publish 是否执行，最后都把该 tarball 挂到同名 GitHub Release，供直接下载安装。
6. 从 `main` 触发（`workflow_dispatch`）的发布会把根 `README.md` 的安装命令同步到本次版本
   并提交到 `main`；tag 触发的发布只由 `ci:full` 里的 `pnpm check:readme` 校验，不改写分支。

同一版本已经以相同字节发布时，workflow 会跳过 npm publish（用于首次发布后补建
Release 或失败重跑）；字节不同则直接失败，不会覆盖已发布版本。

## CHANGELOG 与 Release notes

五个公开包各自维护 `CHANGELOG.md`，格式遵循 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)：

- `## [Unreleased]` 记录尚未发布的改动；发版时把条目移到 `## [<version>] - <YYYY-MM-DD>`。
- 分类只使用 `### Added`、`Changed`、`Deprecated`、`Removed`、`Fixed`、`Security`。
- 已发布版本必须有日期和至少一条以 `-` 开头的条目；`Unreleased` 不带日期。

检查分三层，脚本都在 `scripts/release/changelog.ts`：

1. `.github/workflows/release-changelog.yml` 在 PR 改到 `packages/**` 时运行
   `check-changed --base FETCH_HEAD`：改了包源码却没有 `Unreleased` 条目，或版本号变了却没有
   对应版本小节，都会失败。文档、测试和 README 改动不要求条目。
2. `pnpm check:changelog`（也在 `ci:push` / `ci:full` 里）运行 `check-all`：每个公开包当前
   `package.json` 版本都必须有非空小节。
3. `release-package.yml` 的 `pack` job 对本次发布的精确版本再跑一次 `check`；`publish` job
   用 `notes` 把该小节渲染成 GitHub Release 正文。

Release 正文包含该版本的 changelog 条目、npm 安装命令、tarball 地址和 CHANGELOG 链接；已有
Release 重跑时会更新正文并覆盖 tarball。包没有 `CHANGELOG.md` 时回退到 GitHub 自动生成的
notes，但 `check-all` 会先把缺失文件拦下来。版本号变更时不要忘记：
`CHANGELOG.md` → `package.json` →（如适用）`create-bmplugin/src/pins.ts` → `pnpm release:readme`。

## 聚合发布

只推一个 `release-v<date>` tag，就能按顺序发布所有版本尚未进入 npm 的包：

```sh
git tag release-v2026-12-11
git push origin release-v2026-12-11
```

`release-train.yml` 会：

1. 校验 tag 在 `main` 历史里；
2. 读取各包 `package.json` 的版本，用 `npm view <pkg>@<version>` 判断这个精确版本是否已在
   npm；
3. 只对版本号有变更（npm 上还没有该版本）的包，按 `@sunsy30-repo/bmfts` → `@sunsy30-repo/bmfts-minisearch` → vite-bmplugin
   → create-bmplugin → plugin-testbed-client 的顺序，在同一个提交上创建 `<包名>-v<版本>` tag，并用
   `workflow_dispatch` 调用该包的 workflow（`publish_npm=true`）；
4. 版本号没变的包保持原样，不构建、不发布；
5. 对需要发布的包，等它的 run 结束（含 `npm-release` 审批），并确认 npm 上出现该版本后，
   再处理下一个；
6. 任何一步失败就停止，后面的包不会发布。

每个包仍然需要一次 `npm-release` 审批。用 `workflow_dispatch` 手动运行 train 时默认只打印
计划，取消 `dry_run` 才会真正发布。

`GITHUB_TOKEN` 创建的 tag 不会触发 `push` workflow，train 用 `workflow_dispatch` 显式调用，
不会重复发布；train 本身只负责建 tag、调度和等待，不直接执行 `npm publish`。

## 不发 npm 的发布（提前体验）

需要先给用户体验、但暂时不发布到 npm 时，只产出 GitHub Release：

```sh
gh workflow run release-bmfts.yml --repo Sunsy30/bilimusic-plugin --ref main \
  -f version=0.4.1 -f publish_npm=false
```

- 在 `main` 上运行时，workflow 用 `version` 拼出 tag（`bmfts-v0.4.1`），创建 Release 时由
  `GITHUB_TOKEN` 补建该 tag；这类 tag 不会触发 `push` workflow。
- `version` 必须与 `main` 上该包的 `package.json` 一致，否则 tag 校验直接失败。
- `publish` job 仍需一次 `npm-release` 审批；`main` 已在 environment 的允许分支里。
- 每个包的 concurrency group 定义在调用方、跨 ref 共用：一次停在 `npm-release` 审批上的
  `main` 运行会挡住这个包后续的 tag 发布，直到它被批准或取消；不同包之间互不阻塞。
- 用户从 Release 页面下载 tarball 安装，命令见各包 README 的“安装”一节。

之后要正式发到 npm，再对同一个 tag 运行一次：

```sh
gh workflow run release-bmfts.yml --ref bmfts-v0.4.1 -f publish_npm=true
```

已有 Release 时只更新资产；`--skip-existing` 保证字节一致时不重复发布。tag push 仍然发布
npm（聚合发布也走 `publish_npm=true`）；`workflow_dispatch` 默认（`publish_npm=false`）
只创建 Release，要发布 npm 需显式传 `publish_npm=true`。

## 首次发布

npm 的 Trusted Publisher 只能配置在已存在的包上，OIDC 不能创建新包。五个包的首次发布
由拥有对应包发布权限的维护者手工完成，顺序同上：

```sh
pnpm install --frozen-lockfile
pnpm ci:full
node scripts/release/npm-package.ts pack --package @sunsy30-repo/bmfts --out-dir .release
npm publish .release/sunsy30-repo-bmfts-0.4.0.tgz --access public
```

也可以先运行对应 workflow 的 `workflow_dispatch`，下载它上传的 tarball 再执行
`npm publish`——字节与正式发布完全相同。首次发布没有 provenance，属预期。

首次发布完成后即可配置 Trusted Publisher：新建配置必须在 2 天内完成一次经该 workflow 的
`npm publish` 才会绑定，过期后只能删除重建。首次发布版本对应的 tag 运行只会跳过 npm publish
并补建 Release，不会完成绑定，所以绑定要等该包的下一个版本。

2026-12-12：`@sunsy30-repo/bmfts` 与 `@sunsy30-repo/bmfts-minisearch` 首次发布到 npm。
2026-12-13：`@bilimusic/vite-bmplugin` 与 `create-bmplugin` 的 0.2.0 由维护者手工首次发布，
同日按“维护者一次性配置”的字段添加了 Trusted Publisher。这两个包的下一次版本发布（0.3.0）
是第一次走 OIDC，发布产物带 npm provenance attestation；发布日志里出现 `ENEEDAUTH` 时，
先按“OIDC 发布的实现要求”排查仓库、workflow 文件名与环境名是否与调用方一致。

截至 2026-12-29，`@sunsy30-repo/bmfts`、`@sunsy30-repo/bmfts-minisearch`、`@bilimusic/vite-bmplugin`
与 `create-bmplugin` 已在 npm 发布过版本（npm 上的最新版本分别为 0.4.1、0.6.1、0.3.0、0.3.0，
均带 provenance attestation）；`@bilimusic/plugin-testbed-client` 尚待首次发布。工作区版本号可能
领先于 npm（例如尚未发布的 `@sunsy30-repo/bmfts-minisearch` 0.7.0），未发布版本可按“不发 npm 的发布”
先产出 GitHub Release tarball。`@bilimusic/plugin-testbed-client` 的首次发布仍按上面的手工流程，
发布完成并配置 Trusted Publisher 后再迁移到 OIDC。

## 维护者一次性配置

GitHub 仓库：

1. Settings → Environments → 新建 `npm-release`。
2. Required reviewers 至少一名维护者；建议开启 Prevent self-review。
3. Deployment branches and tags 允许 `main` 分支与 `*-v*` tag，其他 ref 不能进入发布 job。
4. Actions 默认权限保持只读；发布 workflow 的 `publish` job 自己声明
   `id-token: write` 与 `contents: write`。

npm（每个包，包管理员）：

1. 打开 `https://www.npmjs.com/package/<包名>` 的 Settings → Publishing access。
2. 添加 Trusted Publisher → GitHub Actions。
3. 填入 `Sunsy30`、`bilimusic-plugin`、对应**调用方** workflow 的文件名（只写文件名，
   如 `release-bmfts.yml`，不是共享的 `release-package.yml`）、环境名 `npm-release`。
4. 如果默认只允许 staged publish，显式启用 `npm publish`。
5. 这些字段区分大小写且保存时不校验，拼错要到下一次发布才暴露；配置后需要在 2 天内
   完成一次通过该 workflow 的发布，npm 才会绑定并生效，过期后只能删除重建。
6. 已创建的连接不能修改字段，只能删除重建；workflow 文件名因此不要改，改名会中断发布。
7. 绑定后停用 token 发布，并撤销首次发布用的临时 token。

### OIDC 发布的实现要求

- `publish` job 的 `setup-node` 必须设置 `registry-url`，否则 npm 不会发起 OIDC 交换。
  setup-node 同时会写入一行空的 `_authToken`（`NODE_AUTH_TOKEN` 未设置时展开为空），
  npm 会把它当成已配置的 token 认证并报 `ENEEDAUTH`，所以发布前要删掉这一行。
- OIDC 交换失败时 npm 只报 `ENEEDAUTH`。带 OIDC token 直接
  `POST https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/<包名>` 能看到原因，
  例如 `package not found` 表示该包没有匹配 repo、workflow 文件名与环境名的 Trusted Publisher。
- npm 索引新版本可能需要一两分钟，发布脚本最多轮询 3 分钟再判定失败。

## 发布前检查

```sh
pnpm install --frozen-lockfile
pnpm release:readme        # 改了 version 之后同步根 README 的安装命令
pnpm ci:full
pnpm check:package
```

发布 workflow 的 `pack` job 会先跑同样的门禁，再打包。

`pnpm check:package` 会构建每个公开包并运行 `npm pack --dry-run`，校验：

- tarball 自动包含 `LICENSE` 与 `README.md`，且 README 里没有已渲染的 Release 下载地址
  （出现真实版本号说明占位符被提交了）；
- 不包含任何 `*.map`（包括 `*.d.ts.map`）、测试文件或测试目录；
- `license` 为 MIT，`engines.node` 与根 `package.json` 一致，`repository` 指向本 monorepo；
- `bin` 目标存在且首行是 shebang。

任一违规都会以非 0 退出。`files` 白名单决定打包内容，`dist/` 目录本身不是判断依据。

## 根 README 的安装命令

根 `README.md` 的安装示例放在两个标记之间：`<!-- install:npm:start -->` 与
`<!-- install:tarball:start -->`。`node scripts/release/readme.ts sync`（`pnpm release:readme`）
按各包 `package.json` 的版本和仓库地址重新生成 npm 与 pnpm 的安装命令，也就是本次发布的
版本号和 tarball URL；`pnpm check:readme` 在 CI 与 `ci:full` 里校验，版本变了却没同步会
直接失败。标记之外的文字手写，标记之内的内容不要手改。

## 包 README 的安装示例

各包 README 的安装示例用占位符写版本与下载地址：`{{package}}`、`{{version}}`、`{{tag}}`、
`{{tarball}}`、`{{repository}}`、`{{release-url}}`，以及引用其它公开包的
`{{<tag 前缀>.version}}` 与 `{{<tag 前缀>.release-url}}`（例如 `{{bmfts.release-url}}`
在打包 bmfts-minisearch 时填成 bmfts 当前版本的 Release 地址，overrides 示例也用它）。
这两个值取自工作区的 `package.json`，不会检查被引用的版本是否已经有 Release，所以要先发布
被依赖的包；发布顺序由聚合发布与各包 tag 的顺序保证。`npm-package.ts pack` 在打包前按本次
tag 渲染 README，打包后（包括收到 `SIGINT`/`SIGTERM` 时）恢复仓库文件，因此 npm 页面和
Release 上看到的是当前版本，仓库里保持占位符。新增安装示例时只用这些占位符，不要写死版本号；未知占位符
会原样保留，拼错时能直接看出来。

## 从 GitHub Release 直接安装

发布成功后 tarball 挂在同名 Release 上，可以把它的 URL 直接写成依赖，npm 与 pnpm 都支持；
`publish_npm=false` 的提前体验版本也只能这样安装：

```sh
pnpm add -D https://github.com/Sunsy30/bilimusic-plugin/releases/download/vite-bmplugin-v0.1.0/bilimusic-vite-bmplugin-0.1.0.tgz
npm install --save-dev https://github.com/Sunsy30/bilimusic-plugin/releases/download/vite-bmplugin-v0.1.0/bilimusic-vite-bmplugin-0.1.0.tgz
```

- URL 依赖固定在这个 tarball 上，升级时改地址；lockfile 记录它的 integrity，字节变化会
  被重新校验。
- 带 `bin` 的包（`create-bmplugin`、`vite-bmplugin`）安装后直接 `pnpm exec <bin>`。

安装时运行时依赖仍从 npm registry 解析，所以依赖包必须先发布：`@sunsy30-repo/bmfts-minisearch` 需要
`@sunsy30-repo/bmfts`，`create-bmplugin` 生成的模板需要 `@bilimusic/vite-bmplugin` 与宿主工具链。

被依赖的包也只有 Release 时，两个包管理器的处理不同：

- npm：把两个 tarball URL 都写进顶层 `dependencies`，npm 会复用顶层版本满足传递依赖的
  范围。
- pnpm 12：`pnpm.overrides` 不再从 `package.json` 读取，要写在 `pnpm-workspace.yaml`，
  并设置 `blockExoticSubdeps: false` 才允许 URL 子依赖：

```yaml
blockExoticSubdeps: false
overrides:
  '@sunsy30-repo/bmfts': https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-v0.4.0/sunsy30-repo-bmfts-0.4.0.tgz
```

如果按发布顺序先发布 `@sunsy30-repo/bmfts`，直接用上面的简单写法即可，不需要 override。

## deprecate 与回滚

1. 发现坏版本时先停止继续发布，确认受影响的版本号。
2. 执行 `npm deprecate <package>@<version> "<原因与替代版本>"`，不要删除或重发该版本。
3. 在修复分支上升级版本并发布新版本；消费者通过新版本升级，而不是重新安装旧版本。
4. 如果 `latest` dist-tag 指向坏版本，把 `latest` 指回最近一个稳定版本，再 deprecate 坏版本。
5. 在仓库 issue/发布说明中记录时间、影响范围、替代版本和处理人。

同一版本号永远不会重新发布：npm 拒绝覆盖，强制覆盖会破坏缓存与锁文件的完整性。
