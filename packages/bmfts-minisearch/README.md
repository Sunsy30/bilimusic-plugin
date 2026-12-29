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

尚未发布到 npm 的版本，也可以直接使用对应 GitHub Release 的 tarball 作为依赖地址，
npm 与 pnpm 都支持：

```json
{
  "dependencies": {
    "@sunsy30-repo/bmfts-minisearch": "{{release-url}}"
  }
}
```

然后执行 `pnpm install` 或 `npm install`。它依赖的 `@sunsy30-repo/bmfts` 按普通依赖解析，正常会从
npm 自动安装；如果所用版本尚未发布到 npm、只有 Release tarball，npm 可以把两个 URL 都写进顶层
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
  解码、`format`/`schemaVersion`、`engine.id` 与 `engine.version`、
  `engine.id` 与 payload 体是否匹配、descriptor 形状与信封 header、`configHash`、
  `tokenizerId`、`fields`/`storeFields` 顺序、`stats` 与 payload 一致性，分别映射到
  `parse_error`、`unsupported_format`、`config_mismatch`、`invalid_config`。
  打开前索引必须为空，且只能成功打开一次。`engine.version` 是快照 schema 与
  Frozen 二进制格式轴（包与引擎版本均为 `0.7.0`）：`open()` 要求信封版本与当前
  引擎版本精确相等，其他版本（包括旧 0.6.x 索引）返回 `unsupported_format`；
  改变序列化语义或升级内置 Frozen 快照格式时提升 `engine.version` 并要求按 D1
  重建。`open()` 之后要持久化引擎自己的 `descriptor`（`index.descriptor`），
  不要沿用传入的旧 descriptor：再次 `serialize()` 写的是当前引擎版本，两者混用会被
  header 一致性校验拒绝。
- 引擎 id（FTS-17a）：`engine.id` 与 payload 体严格配对。写 Frozen 快照时写入
  `bmfts.frozen`（导出的 `FROZEN_ENGINE_ID`）；写 BMPC v1 JSON 回退时写入
  `bmfts.minisearch`（`ENGINE_ID`，也是构建期/JSON 回退的 id）。`open()` 接受
  两个 id，但 `bmfts.frozen` 只读 Frozen v3 体，`bmfts.minisearch` 只读 JSON v1
  体或历史无头 JSON；交叉组合（包括旧预发布版本的 `bmfts.minisearch` + Frozen
  体）返回 `unsupported_format`，需要按 D1 重建。
- 排序与分页顺序（FTS-17a）：序列化前的文档排序与搜索命中分数相同时的
  tie-break 共用同一比较器，按 Unicode 码点（code point）升序排列；规范字符串
  等价于 UTF-8 字节序，未配对的代理项使用其自身 UTF-16 码元值，不使用默认
  UTF-16 `<` 或 `localeCompare`。回归覆盖 `U+E000 < U+FF00 < U+1F600`。
- Frozen 与 JSON 回退的已知差异（FTS-17b）：在 `bmfts-reference-tracks-3k`
  参考语料上，两种打开方式的命中集合、命中顺序、每条命中的 `terms` 与
  `stats.documents`/`stats.terms` 一致（`frozen-parity.test.ts` 覆盖 OR/AND、
  boost、分页、filter 与无结果查询）；但 Frozen 内部以 Float32 保存平均字段
  长度，且不对外暴露每词的 `df` 或 `avgFieldLength` 统计，而 MiniSearch JSON
  以 Float64 统计打分，因此跨 codec 的分数可能有约 `1e-7` 绝对（`1e-8` 相对）
  的微小差异（参考语料实测；FTS-15 回归记录的最大值约 `1.43e-7`）。调用方不要
  按位比较跨 codec 的分数；完全相等分数仍按上述码点顺序做 tie-break。
- Frozen 快照（FTS-17a）：构建期保留 MiniSearch 处理 `add`/`remove`/`search`；
  `serialize()` 把源文档按 id 排序后冻结为 `@yoch/frozenminisearch` 1.13.0 的
  Frozen 快照（BMPC v3，默认 raw deflate）。`open()` 加载 Frozen 快照后进入
  **服务期只读**：`add`/`remove` 以及再次 `open()` 都抛 `invalid_config`，需要更新时
  按 source 重建并打开新快照；`open()` 后的 `serialize()` 直接重放打开时的 payload
  字节。Frozen 的 `stats.documents` 等于源文档数，`stats.terms` 与同配置
  MiniSearch JSON 的 `index.length` 对齐。Frozen 内部 `MSv5` 版本或格式修订
  （`unsupported frozen snapshot version` / `MSv5 unsupported format revision`）
  映射为 `unsupported_format`，其余 Frozen 损坏（magic/截断/CRC 等）映射为
  `parse_error`。
- 并发与关闭（FTS-17a）：`open()` 是异步加载；进行期间的 `add`/`remove`/`search`/
  `serialize`/`stats`/再次 `open()` 立即以 `invalid_config` 拒绝，不允许写入或读到
  半初始化状态。`open()` 进行中允许 `close()`，这次 `open()` 在其 await 返回后
  以 `invalid_config` 失败且不会复活已关闭实例；`open()` 成功后再次 `close()` 释放
  只读资源。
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
  返回空结果，需要原文回退的调用方（bmknow）应自行扫描原文。构建期多批
  `add` 的顺序不影响序列化字节：`serialize()` 在冻结前按 id 排序。
- 按需的宿主 KV 存储适配器（`sdk.storage`）。

### 序列化与压缩

`payload` 使用 16 字节 BMPC 头（magic `BMPC`、`payloadFormatVersion`、
codec `0=none` / `1=deflate-raw`、flags=0、headerLength=16，以及 u32 LE 的
`uncompressedLength` 与 `compressedLength`）加 body。

- 默认 `payloadCodec: 'frozen-deflate'`：`serialize()` 按 id 的 Unicode 码点顺序
  排序源文档，交给 `@yoch/frozenminisearch`（browser 入口）`fromDocuments` →
  `saveBinaryAsync({compression:'raw'})`，再以 `payloadFormatVersion=3` 封装；
  body 达到 `payloadCompressionThresholdBytes`（默认 4096）且 raw deflate 后严格
  变小时，用 `fflate` 0.8.4（`payloadCompressionLevel` 默认 6，范围 1..9）压缩，
  否则写 `codec=0`。`'frozen'` 写未压缩 Frozen BMPC v3。同一文档集与配置在不同
  批次 `add`/`remove`、输入顺序和进程中产生相同字节。
- `'json-deflate'` / `'json'` 保留 BMPC v1 的 MiniSearch JSON 回退（开发/调试/
  兼容）；`json-deflate` 使用同一阈值与压缩级别。选项由 `createIndex()` 的 options
  指定，实例生命周期内固定，非法值抛 `invalid_config`；压缩选项不进入
  `configHash`，`open()` 按 payload 头自动识别，不要求与写入方相同。
- 读端先校验头与长度：未知 `payloadFormatVersion`、codec 或非零 flags 映射为
  `unsupported_format`；`uncompressedLength` 超过 32 MiB 或 `compressedLength`
  不符等在分配或解压前映射为 `parse_error`。inflate 使用 `declared + 1` 的有界
  缓冲并校验解压长度，损坏、截断或谎报长度映射为 `parse_error`；当前 raw deflate
  流结束后的多余压缩字节会被忽略并接受（完整字节级拒绝与 fuzz 留给 FTS-18）。
  v3 body 交给 Frozen 加载：`MSv5` 内部快照版本或格式修订不受支持映射为
  `unsupported_format`，magic/长度/CRC 等损坏映射为 `parse_error`；错误消息不包含
  底层异常文本。
- `open()` 成功后只读：`add`/`remove` 与再次 `open()` 抛 `invalid_config`；
  随后 `serialize()` 重放打开时的 payload 字节并用当前元数据重新封装，字节不变。
  `stats.bytes` 始终是完整 `bmfts/1` 信封长度。没有 BMPC magic 的历史无头 UTF-8
  JSON payload 仅作为开发/测试读回退，且只允许 `bmfts.minisearch` 信封读取，
  `bmfts.frozen` 会以 `unsupported_format` 拒绝；由于 `engine.version` 精确匹配，
  旧 0.6.x 生产索引在 payload 解码前就会被拒绝，读端不会写回旧格式。生产写入方
  （`@sunsy30-repo/bmfts`）只生成带 BMPC 头的 payload。
- `@yoch/frozenminisearch` 固定为 `1.13.0`（catalog pin）；`MSv5` 是内部二进制
  格式，升级依赖前须回归兼容测试，不兼容时提升 `engine.version` 并要求重建。
  许可证与版权见仓库 `THIRD_PARTY_NOTICES.md`。

### 基准语料与预算

`fixtures/reference-tracks-3k/` 是 FTS-15 固定参考语料 `bmfts-reference-tracks-3k`
v1（3,000 篇曲目，seed `20261219`，`cjk-bigram-v1`）：`documents.no-lyrics.jsonl`
（字段 `title`/`artist`/`album`）与 `documents.with-lyrics.jsonl`（另含 `body`）。
生成器是 `scripts/dev/bmfts-reference-corpus.ts`（`pnpm corpus:generate`）；
`manifest.json` 固定字段、条数、字节数与 SHA-256，`scripts/dev/bmfts-reference-corpus.test.ts`
会重新生成并逐字节比对，手改 fixture 会直接失败。

`perf-budget.json`（schema 2，`status: measured`，FTS-17b）是对应的门禁与记录：

- 绝对 envelope 硬门禁只覆盖 `no-lyrics` + `storeFields: []` + `frozen-deflate`
  （≤ 100,000 B）；其余组合不设 envelope 硬门禁，只记录绝对字节与相对 Phase 1
  JSON+deflate 的变化（DEC-2 的 144/224/288 KiB 不启用）。
- `frozen`/`frozen-deflate` 的 `open()` 硬门禁：中位数 ≤ 300 ms、峰值堆代理
  中位数 ≤ 8,388,608 B；3k 文档停机设计目标 ≤ 2,000 ms、`serialize()` 软目标
  ≤ 300 ms 只记录。
- Phase 1 相对门禁：`json-deflate` 相对 `json` 的峰值堆 ≤ 1.20× 为硬门禁；
  `open()` ≤ 1.10× 按 host-dev-1 2026-12-25 的 FTS-17b 裁决改为 advisory/非阻断
  记录项（当前 Node 实测 2.257/1.964/1.600/1.573），`--gate` 不再因该比值失败。
  完整方法、逐用例数据与门禁状态见 `bench/README.md`。

`bench/payload-bench.ts` 每次采样都在独立 Node 进程（`--expose-gc`）中执行并交错
运行 16 个组合，`--json` 输出自包含报告。Node 结果只是开发代理；最终验收以
FTS-19 的桌面 `rquickjs` 与 Android/真实 WebView 插件运行时为准。

语料、预算与基准脚本都不进入 npm tarball：包的 `files` 只含 `dist`，`check-package`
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
