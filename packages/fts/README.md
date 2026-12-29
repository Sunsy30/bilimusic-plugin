# bmfts

BiliMusic 全文检索的契约包：纯 TypeScript 类型、错误码、配置指纹与
信封编解码。不包含引擎、存储或 UI 实现。

契约来源是设计文档的 FTS 契约（类型、错误码与版本规则）。`./envelope`
子路径发布信封的 Protobuf 编解码；唯一运行时依赖是 `@bufbuild/protobuf`。

## 安装

在 `package.json` 里像普通依赖一样写版本：

```json
{
  "dependencies": {
    "@sunsy30-repo/bmfts": "^{{version}}"
  }
}
```

尚未发布到 npm 的版本，也可以直接使用对应 GitHub Release 的 tarball 作为依赖地址，
npm 与 pnpm 都支持：

```json
{
  "dependencies": {
    "@sunsy30-repo/bmfts": "{{release-url}}"
  }
}
```

然后执行 `pnpm install` 或 `npm install`。示例中的版本与下载地址在发布时替换为当次 tag；
URL 依赖固定在这个 tarball 上，升级时改地址。

## 使用

```ts
import type {FtsEngine, IndexDescriptor, IndexStore} from '@sunsy30-repo/bmfts'
import {FTS_ERROR_CODES, type FtsErrorCode} from '@sunsy30-repo/bmfts'

const codes: readonly FtsErrorCode[] = FTS_ERROR_CODES
```

## 配置指纹

`computeConfigHash` 按契约 §4.1 计算索引的 `configHash`，覆盖 `idField`、
`fields`、`storeFields`、`tokenizerId` 与 `processTermId`。`normalizeFtsConfig`
先应用默认值（`idField: 'id'`、`storeFields: []`、`processTermId:
'lowercase-v1'`）、校验并冻结配置。

```ts
import {computeConfigHash, normalizeFtsConfig} from '@sunsy30-repo/bmfts'

const config = normalizeFtsConfig({fields: ['title', 'body'], tokenizerId: 'cjk-bigram-v1'})
const hash = computeConfigHash(config) // 'fnv1a32:...'
```

对象属性顺序、JSON 空白和配置来源不影响结果；`fields` / `storeFields` 的
数组顺序参与指纹，改变顺序必须重建索引。哈希对规范化 JSON 的 UTF-8 字节
做 FNV-1a 32 位，输出 `fnv1a32:<8 位小写十六进制>`。它只用于一致性拒绝，
不是安全校验。

信封：

```ts
import {IndexEnvelopeSchema} from '@sunsy30-repo/bmfts/envelope'
import {create, toBinary} from '@bufbuild/protobuf'
```

`FtsEngine` 由具体引擎实现（`@sunsy30-repo/bmfts-minisearch`）提供；`IndexStore` 由调用方
注入，契约层不依赖 `@bilimusic/plugin-sdk`。索引与产物的字节格式不在本包
定义。

错误以 `throw` 抛出，调用方按 `error.code` 分支，不解析 `message`。
错误码新增属于契约变更，必须同步升级本包版本。

## 信封

信封的唯一 schema 信源是 `contracts/proto/bmfts/v1/envelope.proto`，该文件随包发布。
生成代码提交在 `src/gen/`，不要手工修改：改动 proto 后运行
`pnpm --filter @sunsy30-repo/bmfts run generate:proto`，再用 `pnpm check:proto-drift`
确认提交的生成物与 proto 一致。v1 的字段号已冻结。

## 版本

0.x 阶段按 semver 发布：新增可选类型或错误码升 minor，破坏性类型变更升
major。索引 `format`、payload `schemaVersion` 与引擎版本是独立的版本轴，
不以包版本推断兼容性。
