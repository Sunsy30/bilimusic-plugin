# bmfts-minisearch

BiliMusic 全文检索契约（[`@bilimusic/fts`](https://www.npmjs.com/package/@bilimusic/fts)）的
MiniSearch 引擎实现，MIT 许可。调用方在构建时 `import`，由插件打包器打进自己的代码。

## 当前范围

FTS-04 提供最小闭环：

- `createIndex(config, {tokenizer, logger?})`：规范化配置、校验 tokenizer、
  计算 FTS-03 配置指纹，并返回 `BmftsIndex`。
- `add` / `remove` / `search` / `stats` / `close`：内存索引、查询与命中裁剪。
  命中只包含 `docId`、`score`、`terms`，不返回原文或 stored fields。
- `search` 的 `limit` 默认 20、上限 100，支持 `offset`、`operator`、`filter`、
  `boost`。
- `descriptor` 记录 `format`、`schemaVersion`、引擎版本、`configHash`、
  `fields` / `storeFields` 与 `tokenizerId`，供 manifest 持久化。

尚未实现：

- 默认分词器 `cjk-bigram-v1` / `unicode-v1`（FTS-05）：当前必须传入自定义
  `Tokenizer`，其 `id` 必须与 `config.tokenizerId` 一致。
- 查询策略细节（FTS-06）。
- 信封序列化与加载（FTS-07）：`serialize()` / `open()` 暂时以
  `unsupported_format` 拒绝。
- `IndexStore` 与 Node/Blob 适配器（FTS-08）。

## 使用

```ts
import {createIndex} from 'bmfts-minisearch'

const tokenizer = {
  id: 'my-tokenizer-v1',
  tokenize(text: string) {
    return text.toLowerCase().split(/\s+/u).filter(Boolean)
  }
}

const index = createIndex(
  {fields: ['title', 'body'], storeFields: ['title'], tokenizerId: 'my-tokenizer-v1'},
  {tokenizer}
)

await index.add([{id: 'a', title: 'Music', body: 'listen to music'}])
const response = await index.search({query: 'music', limit: 10})

// response.hits: [{docId: 'a', score: 1.2, terms: ['music']}]
```

配置非法、tokenizer id 不匹配、文档缺 id、批内重复 id 等情况分别抛出
`invalid_config`、`invalid_document`、`duplicate_id`，调用方按 `error.code`
分支处理。

## 开发

```sh
pnpm --filter bmfts-minisearch run build
npx vitest run --project unit packages/bmfts-minisearch
```
