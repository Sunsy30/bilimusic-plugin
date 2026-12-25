# bmfts-minisearch

BiliMusic 全文检索契约（[`@sunsy30-repo/bmfts`](https://www.npmjs.com/package/@sunsy30-repo/bmfts)）的
MiniSearch 引擎实现，MIT 许可。调用方在构建时 `import`，由插件打包器打进自己的代码。

## 安装

在 `package.json` 里像普通依赖一样写版本：

```json
{
  "dependencies": {
    "@sunsy30-repo/bmfts-minisearch": "^{{version}}"
  }
}
```

本次 GitHub Release 的 tarball 也可以直接作为依赖地址，npm 与 pnpm 都支持：

```json
{
  "dependencies": {
    "@sunsy30-repo/bmfts-minisearch": "{{release-url}}"
  }
}
```

然后执行 `pnpm install` 或 `npm install`。它依赖的 `@sunsy30-repo/bmfts` 按普通依赖解析：该包已发布
到 npm 时会自动安装；如果它也只有 Release tarball，npm 可以把两个 URL 都写进顶层
`dependencies`，由 npm 复用同一个版本。pnpm 12 需要把 `overrides` 写在 `pnpm-workspace.yaml`
（`package.json` 里的 `pnpm` 字段不再读取），并允许 URL 子依赖：

```yaml
blockExoticSubdeps: false
overrides:
  '@sunsy30-repo/bmfts': '{{bmfts.release-url}}'
```

示例中的版本与下载地址在发布时替换为当次 tag。

## 当前范围

FTS-04 / FTS-05 提供最小闭环：

- `createIndex(config, options?)`：规范化配置、解析 tokenizer、计算 FTS-03
  配置指纹，并返回 `BmftsIndex`。
- 内置 `cjk-bigram-v1` 与 `unicode-v1`（FTS-05）。省略 `options.tokenizer`
  时按 `config.tokenizerId` 解析内置实现；`options.tokenizer` 仍可用于注入
  自定义 `Tokenizer`，其 `id` 必须与 `config.tokenizerId` 一致。
  `cjk-bigram-v1` 做 NFKC 后把 Han 连续串切相邻 bigram、拉丁/数字按整词，
  单字 Han 不入主索引；`unicode-v1` 按 Unicode 词边界切分，汉字连续串视为
  一个词。二者都用 `lowercase-v1` 规范化词项。`lowercaseV1` 与
  `resolveTokenizer` 也作为公开 API 导出。
- `add` / `remove` / `search` / `stats` / `close`：内存索引、查询与命中裁剪。
  命中只包含 `docId`、`score`、`terms`，不返回原文或 stored fields。
- `search` 的 `limit` 默认 20、上限 100，支持 `offset`、`operator`、`filter`、
  `boost`。
- 查询策略（FTS-06）：默认 `OR`，可显式 `AND`；`prefix` / `fuzzy` 固定关闭。
  空或纯空白查询、超过 `MAX_QUERY_LENGTH`（1024 UTF-16 码元，从包入口导出）
  的查询抛 `invalid_config`。整条查询分不出任何索引词项时（内置
  `cjk-bigram-v1` 下的单字 Han 查询），回退扫描保留的文档快照，并同样应用
  `operator`、`filter`、`boost` 与分页。
- 回退策略的已知边界：混合查询（如 `音 music`）只要分出一个索引词项就整体
  走倒排索引，单字 Han 部分被忽略；合并倒排与扫描结果留作后续项。回退的
  扫描串只做 NFKC、不应用 tokenizer 的 `processTerm`，且区分大小写；内置
  `cjk-bigram-v1` 下回退只可能触发在单字 Han 上，因此当前没有实际影响，
  扩展到其他 tokenizer 前需先补规范化。
- 适配器保留每篇文档的浅拷贝用于单字回退（字符串与原文档共享），不进入
  序列化信封。
- `descriptor` 记录 `format`、`schemaVersion`、引擎版本、`configHash`、
  `fields` / `storeFields` 与 `tokenizerId`，供 manifest 持久化。
- 信封（FTS-07）：`serialize()` 输出完整的 `bmfts/1` Protobuf 信封，`stats.bytes`
  是包含 header 的精确信封长度；`open(descriptor, payload)` 按契约顺序校验
  解码、`format`/`schemaVersion`、`engine.id`、descriptor 与信封的 header、`configHash`、`tokenizerId`、
  `fields`/`storeFields` 顺序、`stats` 与 payload 一致性，分别映射到
  `parse_error`、`unsupported_format`、`config_mismatch`、`invalid_config`。
  打开前索引必须为空。`engine.version` 只记录写入版本，不参与兼容判断：
  新版本能打开旧版本写出的索引，旧版本仍会拒绝新版本的信封。改变序列化语义
  必须提升 `format`/`schemaVersion` 或更换 `engine.id`，并补兼容测试与迁移说明。
  `open()` 之后要持久化引擎自己的 `descriptor`（`index.descriptor`），不要沿用传入
  的旧 descriptor：再次 `serialize()` 写的是当前引擎版本，两者混用会被 header 一致性
  校验拒绝。
- 存储（FTS-08）：`createMemoryIndexStore()` 与子路径 `bmfts-minisearch/node` 的
  `createFileIndexStore(directory)` 实现契约的 `read` / `write` / `delete` / `list`。
  内存实现读写在边界复制字节；文件实现把 key 编码为 base64url 文件名，写入
  同目录临时文件后 rename 原子替换，目录懒创建，`list()` 按 key 排序返回
  字节数与 `updatedAt`。两者共用同一套契约测试。key 上限为 UTF-8 180 字节：
  两个实现对超长 key 都抛 `TypeError`，避免内存接受而文件系统拒绝，也保证
  base64url 文件名不超过各平台的文件名上限。
- 存储（FTS-09）：子路径 `bmfts-minisearch/blob` 的
  `createBlobIndexStore(sdk.blob)` 在宿主插件私有 Blob 上实现同一契约，需要
  清单声明 `storage.blob`。它把 key 转义后放进固定的 `fts/` 命名空间，避开
  宿主禁止的空 key、`..`、`:`、`\` 与前导 `/`；1 MiB 以内的值走
  `put`/`get`，更大的值走 `createUpload`/`write`/`finish` 与
  `openRead`/`read`/`closeRead` 分块读写。`list()` 逐页读完再按原 key 排序，
  因此不受转义后的字节序影响。写入不传 `expected`，按宿主 last-writer-wins
  原子覆盖；配额与错误码（如 `storage_full`、`storage_too_large`）原样透传；
  key 在转义后超过
  宿主 256 字节上限时抛 `TypeError`。适配器不声明 `append`、`mutable` 或
  `readRange` 能力：宿主的分块上传是“组装一个新对象”，不是对已有对象的追加。

尚未实现：

- 非 Han CJK（假名、韩文等）的 bigram 处理，以及拉丁/数字的子 token
  （如 `iphone15` → `iphone15` / `iphone` / `15`）：按契约表暂按整词处理，
  后续评估时先补测试。
- 单字回退依赖的内存快照不在信封里，`open()` 之后不恢复；加载后的单字查询
  返回空结果，需要原文回退的调用方（bmknow）应自行扫描原文。多批 `add` 的
  内部 id 顺序由 MiniSearch 决定，只有同一批文档按 id 排序后构建才能保证
  序列化字节稳定。
- 按需的宿主 KV 存储适配器（`sdk.storage`）。

### 序列化与压缩

`payload` 使用 16 字节 BMPC 头（magic `BMPC`、`payloadFormatVersion=1`、
codec `0=none` / `1=deflate-raw`、flags=0、headerLength=16，以及 u32 LE 的
`uncompressedLength` 与 `compressedLength`）加 body。JSON payload 默认
`payloadCodec: 'json-deflate'`：未压缩 JSON 达到
`payloadCompressionThresholdBytes`（默认 4096）且 deflate 后严格变小时，用
`fflate` 0.8.4 raw deflate（`payloadCompressionLevel` 默认 6，范围 1..9），否则写
`codec=0`；`'json'` 总是写未压缩 BMPC。选项由 `createIndex()` 的 options 指定，
实例生命周期内固定，非法值抛 `invalid_config`；压缩选项不进入 `configHash`，
`open()` 按 payload 头自动识别，不要求与写入方相同。

读端先校验头与长度：`uncompressedLength` 超过 32 MiB 或 `compressedLength`
不符时，在分配或解压前抛 `parse_error`；inflate 使用 `declared + 1` 的有界缓冲并
校验解压长度，损坏、截断、谎报长度或非 JSON 内容映射为 `parse_error`；未知
`payloadFormatVersion`、codec 或非零 flags 映射为 `unsupported_format`。没有 BMPC
magic 的历史无头 UTF-8 JSON payload 仍可读（仅开发/测试兼容，读端不写回旧格式）。
写入 BMPC payload 的索引要求支持 BMPC 的读端；增加新的 payload body 时仍需按版本轴
提升 `engine.version` 并要求重建。压缩后 `stats.bytes` 仍是完整 `bmfts/1` 信封
长度，相同输入与选项产生相同 payload 字节。

### 基准语料与预算

`fixtures/music-3k/` 是 3,000 篇曲目的固定基准语料，由 `pnpm corpus:generate`
（`scripts/dev/bmfts-corpus.ts`）按固定 seed 生成。`manifest.json` 记录 seed、
条数与 SHA-256；`scripts/dev/bmfts-corpus.test.ts` 会重新生成并逐字节比对，
手改 fixture 会直接失败。`perf-budget.json` 是对应的容量门禁初稿（D3 数字，
FTS-15/FTS-16 用实测替换；payload 压缩已于 FTS-16 实现，容量门禁收口在 FTS-17b）。

语料与预算都不进入 npm tarball：包的 `files` 只含 `dist`，`check-package`
另外拒绝 `fixtures/`、`bench/`、`scripts/` 目录出现在产物里。

## 使用

```ts
import {createIndex} from '@sunsy30-repo/bmfts-minisearch'

// cjk-bigram-v1 与 unicode-v1 无需传入 tokenizer。
const index = createIndex({
  fields: ['title', 'body'],
  storeFields: ['title'],
  tokenizerId: 'cjk-bigram-v1'
})

await index.add([
  {id: 'a', title: '音乐', body: 'listen to music'},
  {id: 'b', title: '播客', body: 'podcast'}
])
const response = await index.search({query: '音乐', limit: 10})

// response.hits: [{docId: 'a', score: 1.2, terms: ['音乐']}]
```

自定义分词器通过 `options.tokenizer` 注入，`id` 必须与
`config.tokenizerId` 一致；未知 id 且没有对应内置实现时抛
`invalid_config`。

内置 tokenizer 固定使用 `lowercase-v1`。`FtsConfig.processTermId` 当前只作为
声明进入配置指纹；把它与实际 `processTerm` 的语义校验留到 FTS-07 的加载
校验。

配置非法、tokenizer id 不匹配、文档缺 id、批内重复 id 等情况分别抛出
`invalid_config`、`invalid_document`、`duplicate_id`，调用方按 `error.code`
分支处理。

## 开发

```sh
pnpm --filter @sunsy30-repo/bmfts-minisearch run build
npx vitest run --project unit packages/bmfts-minisearch
```
