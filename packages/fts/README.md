# @bilimusic/fts

BiliMusic 全文检索的契约包：纯 TypeScript 类型、错误码与后续的配置指纹、
信封编解码。不包含引擎、存储或 UI 实现。

契约来源是设计文档的 FTS 契约（类型、错误码与版本规则）；本包只发布类型
和少量运行时常量，因此没有运行时依赖。

## 使用

```ts
import type {FtsEngine, IndexDescriptor, IndexStore} from '@bilimusic/fts'
import {FTS_ERROR_CODES, type FtsErrorCode} from '@bilimusic/fts'

const codes: readonly FtsErrorCode[] = FTS_ERROR_CODES
```

`FtsEngine` 由具体引擎实现（`bmfts-minisearch`）提供；`IndexStore` 由调用方
注入，契约层不依赖 `@bilimusic/plugin-sdk`。索引与产物的字节格式不在本包
定义。

错误以 `throw` 抛出，调用方按 `error.code` 分支，不解析 `message`。
错误码新增属于契约变更，必须同步升级本包版本。

## 版本

0.x 阶段按 semver 发布：新增可选类型或错误码升 minor，破坏性类型变更升
major。索引 `format`、payload `schemaVersion` 与引擎版本是独立的版本轴，
不以包版本推断兼容性。
