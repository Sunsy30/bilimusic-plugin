# packages

工作区包目录。目录名用短名，发布名写在各自的 `package.json`：

| 计划目录           | 包名                        | 说明                            |
| ------------------ | --------------------------- | ------------------------------- |
| `fts`              | `@bilimusic/fts`            | FTS 契约、序列化与查询          |
| `bmfts-minisearch` | `bmfts-minisearch`          | minisearch 引擎适配             |
| `schemas`          | 内部                        | zod 源与生成的 JSON Schema/类型 |
| `testkit`          | 内部                        | 测试工具，是否公开在 G1 决定    |
| `bmknow`           | `bilimusic.bmknow`          | 官方插件，产出 `.bmplugin`      |
| `file-storage`     | `bilimusic.bm-file-storage` | 官方插件，产出 `.bmplugin`      |

规则：

- 只有包含 `bmplugin.config.ts` 的目录才是插件包；共享代码放 `packages/shared/*` 或 `tooling/*`。
- 插件目录的 `package.json` 为 private，只产出 `.bmplugin`，源码以本仓库为准。
- 测试：unit 放 `src/**/*.test.ts`，契约测试放 `test/contract/**`，夹具放 `test/fixtures`。
