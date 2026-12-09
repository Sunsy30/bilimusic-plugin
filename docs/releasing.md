# 版本与发布

本文件说明各版本轴、兼容策略、发布前检查和 deprecate/回滚步骤。发布动作仍然只从受保护的
GitHub environment 手工触发，PR 不能发布任何产物。

## 版本轴

| 轴           | 位置                                                              | 规则                                                                     |
| ------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| npm 包版本   | `@bilimusic/vite-bmplugin`、`create-bmplugin`、`bmfts-minisearch` | 各自独立 semver，独立发版；一个包升级不要求另一个同步升级                |
| 工具链依赖   | `@bilimusic/plugin-sdk`、`@bilimusic/plugin-tools`                | 由 `packages/create-bmplugin/src/pins.ts` 固定版本，本仓库不随其版本联动 |
| 宿主 API     | manifest `hostApiVersion`、`minAppVersion`                        | 描述插件与宿主应用的 API 契约，升级需要宿主侧同步                        |
| 插件产物契约 | payload `schemaVersion`、信封 `format`、`engine.version`          | 各自独立；任一变化都必须显式升级并说明迁移方式                           |

跨包升级依赖时，同时更新 `pins.ts`、生成模板和本文件，`pins.test.ts` 会拦住漂移。

## 兼容策略

- 0.x 阶段允许破坏性变更，但必须升 minor 并在发布说明中写明迁移方式。
- `@bilimusic/vite-bmplugin` 把 Vite 声明为 `peerDependencies: vite ^8.0.0`；扩大或收紧
  peer 范围视为兼容性变更。
- manifest、payload 或信封格式的语义变化必须提升对应版本轴，不能只改实现。
- 已发布版本不可撤回：只能 `npm deprecate` 并发布修复版本。
- 生成的模板锁定仓库验证过的版本；升级模板依赖需要同时通过 `pnpm ci:full`。
- 宿主仓库自己的 npm 包（`plugin-sdk`、`plugin-tools`）有独立的白名单与 sourcemap 规则，
  本仓库的 `check-package` 只适用于 `packages/*` 下的公开包。
- `@bilimusic/fts` 的唯一运行时依赖是 `@bufbuild/protobuf`（信封编解码）；新增其他运行时依赖
  属于契约变更，需要单独评审并在发布说明中写明。
- `bmfts-minisearch` 运行时依赖 `minisearch`（精确锁版本）、`@bilimusic/fts` 与
  `@bufbuild/protobuf`（信封编解码，版本与 `@bilimusic/fts` 保持一致）；升级
  `minisearch` 或信封依赖必须重跑索引兼容测试，并按需要提升 `engine.version`。
- 不引入 `lodash-es` 一类的通用工具库。去重、分组、分页、排序都用原生
  `Set` / `Map` 与显式循环：它们不增加插件产物体积和 QuickJS 启动开销，也便于
  钉住跨平台行为。若 bmfts 或 bmknow 的算法确实需要深合并、深比较、防抖等
  非平凡工具，先单独提案，走本节的依赖评审、catalog 精确锁版本和
  `THIRD_PARTY_NOTICES.md`，并测量插件体积与启动开销。

## 发布前检查

```sh
pnpm install --frozen-lockfile
pnpm ci:full
pnpm check:package
```

`pnpm check:package` 会构建每个公开包并运行 `npm pack --dry-run`，校验：

- tarball 自动包含 `LICENSE` 与 `README.md`；
- 不包含任何 `*.map`（包括 `*.d.ts.map`）、测试文件或测试目录；
- `license` 为 MIT，`engines.node` 与根 `package.json` 一致，`repository` 指向本 monorepo；
- `bin` 目标存在且首行是 shebang。

任一违规都会以非 0 退出。`files` 白名单决定打包内容，`dist/` 目录本身不是判断依据。

## deprecate 与回滚

1. 发现坏版本时先停止继续发布，确认受影响的版本号。
2. 执行 `npm deprecate <package>@<version> "<原因与替代版本>"`，不要删除或重发该版本。
3. 在修复分支上升级版本并发布新版本；消费者通过新版本升级，而不是重新安装旧版本。
4. 如果 `latest` dist-tag 指向坏版本，把 `latest` 指回最近一个稳定版本，再 deprecate 坏版本。
5. 在仓库 issue/发布说明中记录时间、影响范围、替代版本和处理人。

同一版本号永远不会重新发布：npm 拒绝覆盖，强制覆盖会破坏缓存与锁文件的完整性。
