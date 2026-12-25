# bmknow

BiliMusic 知识库插件。当前已实现清单、标准页设置界面、来源与分块配置校验与持久化、索引构建、检索命中映射、按行读取，并在宿主启用 MCP 服务时通过 SDK 1.7.0 的 `sdk.mcp.registerTool` 注册 `search`、`read`、`context` 与 `status`；已保存来源配置时还会注册 `list-sources` 与 `describe-source`。blob 持久化使用 `sdk.blob`（`storage.blob`）。

## 范围

- `bmplugin.config.ts`：插件身份 `sunsy30.bmknow`、平台、`views.open`、`storage.blob`、`files.read` 与可选的 `mcp.serve` 权限；`minAppVersion` 为 `0.6.2`。`mcp.serve` 声明为 `required: false`：当前宿主仍把 MCP 服务 gate 掉，必需权限会导致清单不可安装；设置页与索引不依赖 MCP，应继续可用。标准页不再手写清单条目，由 `src/views` 自动发现。
- `src/views/settings/ui.tsx`：Standard UI 设置页，用 `defineStandardView` 声明标题与组件白名单，再用 `@bilimusic/plugin-ui` 1.2.0 已发布的 `Button`/`Grid`/`Input`/`Stack`/`Tabs`/`Text` 拼装，不接触 DOM。页面显示当前索引状态与存储配额，列出已配置来源（文档数与字节数），支持编辑、启用/停用、内联确认删除（不依赖未发布的 Dialog）、导入本地 Markdown（已有文档时需再次确认替换）、刷新状态与重建索引。激活时监听 `views.opened`，对 `settings` 调用 `load()` 后通过 `views.post(instance, 'state', state)` 推送初始状态；推送失败时页面仍提供“刷新状态”。
- `src/settings/`：设置页的状态与校验；`editor.ts` 生成 `views.handle` 的 handlers，在插件后端运行。提交时按 id upsert 到 `sources/config`，覆盖已有来源时保留其 `enabled` 标志；并发保存或已有配置损坏时给出可读错误且不覆盖原数据，损坏时页面提供“覆盖损坏配置”按钮，显式丢弃不可读条目后保存可读取的来源与当前表单（同样使用单次读取的 revision 做 CAS）。覆盖只在存储 envelope 可恢复时由服务端放行：完好配置返回无需恢复，未来 schema 拒绝覆盖并保留原数据；恢复入口在编辑/重置草稿及保存冲突后保持，直到保存或覆盖成功。保存、覆盖、启停、删除与本地导入后都会按已存文档重建索引（没有文档时清空指针）；重建失败保留上一代并标记 `needsRebuild`，由“重建索引”重试。
- `src/sources/documents.ts`：按来源持久化文档原文。KV `sources/documents/<sourceId>` 保存 `{schema: 1, sourceId, batch, documents: [{path, title?, lang?, hash, bytes}]}` 信封（CAS），Blob 对象按批次存放在 `bmknow/sources/<sourceId>/<batch>/<index>.bin`；新批次写完后原子提交 KV，再尽力删除旧批次，提交失败回滚新批次。加载时校验大小与 SHA-256；批次隔离避免并发替换时误删新文档。删除先移除 KV 再清理旧批次；损坏的记录仍可删除，以便同一来源 id 重新导入。
- `src/index/rebuild.ts`：设置页使用的重建编排。读取完好来源配置与各自已存文档，跳过没有文档的来源；没有可索引文档时用 CAS 删除 `index/current` 并报告 `cleared`/`hadIndex`，否则以新 generation 调用 `importSources`（`expectedRevision` 取自当前指针）并返回 `statusKnowledge` 摘要。损坏或不支持 schema 的配置会被拒绝，不触碰现有索引；构建失败保留上一代。
- `src/sources/model.ts`：来源（manual / https）与分块参数的校验，重复 id、明文 HTTP、内嵌凭据都会拒绝；不依赖 `URL`，可在 QuickJS 与浏览器两种环境运行。
- `src/sources/local.ts`：本地 Markdown 导入适配器 `pickLocalMarkdown(files, {chunkBytes?})`。调用宿主 `files.pick` 选择 `md`/`markdown`/`txt`（可多选；需要 `files.read` 权限），按 `files.read` 分段读取（`chunkBytes` 1–512 KiB，默认 512 KiB），一直读到 EOF（声明大小过期或偏小不会截断文档），累计原始字节不超过 `MAX_LOCAL_SOURCE_BYTES`（100,000 码点 × 4 字节）；拒绝空文件名、重复名称、空文件和超长读取，读前按已声明大小预检，读后无论成功失败都 `files.release` 所有句柄。返回 `DocumentInput[]`；设置页的“导入本地 Markdown”把它写入来源文档存储并重建索引，未选择文件时不做更改，取消或校验失败不写任何数据。
- `src/tools/descriptor.ts`：D-31 形状的 `ToolDescriptor`（名称、标题、描述、JSON Schema、`risk`、`confirm`、`requiredPermissions`）与参数校验辅助函数；不依赖 SDK 运行时。
- `src/tools/sources.ts`：`list-sources` / `describe-source` 的工具描述符与纯函数 handler，每次调用从 `sources/config` 读取；配置存在且完好时在激活阶段随其余工具一并注册。
- `src/tools/search.ts` / `read.ts` / `context.ts` / `status.ts`：`search`、`read`、`context` 与 `status` 的工具描述符及 handler。参数先按字段校验（未知字段、空查询、`query` 的 1024 单元上限、`limit`/`offset`、行区间、`chunkId`、`before`/`after`、`maxChars`），再委托对应索引函数；`status` 接受空对象、`null` 或省略参数，返回当前代际、计数、体积、tier 与 Blob 配额。它们都需要 `storage.blob`。
- `src/tools/catalog.ts`：`KNOWLEDGE_TOOLS` 汇总全部只读工具，`assertToolCatalog` 检查名称前缀与重复；`src/tools/register.ts` 选取当前可用的工具并在激活时注册。
- `src/contracts/`：`bmknow/1` manifest 的类型、MessagePack 编解码、引擎 descriptor 校验与共享信封读写；不依赖 SDK 或 Blob。
- `src/index/generation.ts`：索引代际仓库。引擎信封与 manifest 写入 `bmknow/index/<generation>/{engine,manifest}.bin`，最后用 KV 指针 `index/current` 原子切换；提交失败保留旧代。指针另带最多 16 项已提交历史（`previous`，新的在前），回滚只从历史里选，完整但从未提交的构建不会顶掉上一代。构建开始时用 `currentRevision()` 取指针版本，提交时作为 `expectedRevision` 传入，晚到的构建会以 `duplicate_id`（`reason: pointer_changed`）失败而不是覆盖新索引。`cleanup` 保留当前代与历史中的 `keepOld` 代；其余代在“早于当前指针或超过 `graceMs`（默认 1 小时）”后回收，因此失败/中断的构建不会长期占用配额。`graceMs` 必须大于最长构建时间，且不要与构建并发调用 `cleanup`，否则可能删掉进行中构建已写入的原文对象（编排层后续用构建租约收紧）。代目录里的原文对象一并删除，所以后续编排必须把 `docStore.prefix` 放在该代目录内，不能跨代共享。当前代不完整时先报 `parse_error`，不删任何东西。读方在指针于两次读取之间变化时重试一次。SDK 的 `blob_revision_conflict` / `not_found` 删除竞态跳过，创建冲突映射为 `duplicate_id`，配额/对象数上限映射为 `storage_quota`。它只依赖 `sdk.blob`/`sdk.storage`，不解析信封；调用方提交前需自行校验 manifest 的 `engineIndex` 与引擎信封一致。
- `src/index/utf8.ts` / `src/index/sha256.ts`：不依赖 `TextEncoder` / `TextDecoder` 或 WebCrypto 的纯 JS UTF-8 与 SHA-256，用于原文、chunk 和对象哈希。`utf8Encode` 把孤立代理项编成 3 字节，与工作区其它编码器一致；`utf8Decode` 是严格解码，拒绝截断、超长编码、代理区与 U+10FFFF 以上的值，非法输入报 `invalid_document`，所以合法 UTF-8 与 `utf8Encode` 往返后字节不变，chunk 区间与哈希不会漂移。
- `src/index/chunk.ts`：按 `maxChars` 连续切分原文，优先段落（LF/CRLF）、再行、最后硬切，产出 UTF-8 字节区间、1-based 行区间、`headingPath` 与 chunk 哈希。区间必须无缝覆盖原文（manifest 契约要求连续），`overlap` 不进入区间，留给后续拼接引擎文本；`headingPath` 条目截断到 200 个 UTF-16 单元且不拆代理对。导入写入原文对象时必须直接存 `utf8Encode(slice)` 的字节（孤立代理项按 3 字节），不要解码后再编码，否则字节区间与哈希会漂移。
- `src/index/text-store.ts`：原文 chunk 按内容哈希写入 `bmknow/index/<generation>/doc/<sha256>.bin`，`docStore.prefix` 指向该目录（随代目录一起被 `cleanup` 删除）；读取校验大小与 SHA-256；窗口读取按字节偏移并按 `ref.bytes` 截断（chunk 末尾可能短于请求长度），窗口切片不重算整块哈希，需要完整性校验时用 `read`。并发创建冲突后会重新 `stat` 并校验大小，避免把错误的同尺寸对象当作本 chunk。`src/index/storage.ts` 统一把 SDK 存储错误映射为 `duplicate_id` / `storage_quota`。
- `src/index/document.ts`：把一份 Markdown 字节准备成 manifest 条目。文档 id 为 `<sourceId>/<path>`（≤256），chunk id 为 `<docId>#<byteStart>`（≤320）；`path` 必须相对来源，绝对路径、Windows 盘符与 `..` 段会被拒绝。标题优先取显式值，其次首个围栏外的 ATX 标题，最后文件名，统一截到 200 个 UTF-16 单元。`overlapTail` 取前一个 chunk 末尾的 N 个码点且不拆代理对，只用于拼引擎文本，不改变连续区间。空文档、非法 UTF-8、超长路径/语言标签都报 `invalid_document`。
- `src/index/import.ts`：一次完整构建。先校验并准备全部来源（空来源、非法 UTF-8、重复来源/文档路径、启用来源超过 20、单来源超过 100,000 码点或总原文超过 300,000 码点都在这里失败；超限报 `source_too_large` 且不认领代目录），再在内存里建索引（`createBmknowEngine()` 显式使用 `payloadCodec: 'frozen-deflate'`；引擎文档 id 就是 chunkId，字段为 title/headingPath/body，overlap 只进 body），`add` 完全部文档后调用 `serialize()` 冻结为 `bmfts.frozen` 只读快照（按 id 码点序，字节确定）并编码 manifest；只有这些都成功后才认领代目录（目录已有对象或并发构建会以 `duplicate_id` 拒绝复用同一 generation id，`build.lock` 是创建型对象），写原文对象，最后通过代际仓库提交并切换指针。来源 `hash` 单个文档时就是文档哈希，多个文档时为排序后哈希以换行连接的 SHA-256；`version` 取导入时间文本；禁用的来源仍然导入，`enabled` 原样写入 manifest。提交失败后先读 `index/current`：只有指针既不是本代、历史里也没有本代时才删除本次认领的代目录（提交错误是二义的，宿主可能已落盘再报错；读指针失败按“可能已提交”处理，不删除）。已知的围栏冲突与写入失败会立即归还配额；若删除本身失败，`cleanup` 仍会兜底，该 generation id 在目录清空前不可复用。提交成功后 `build.lock` 保留为 1 字节对象，随代目录一起回收，仅用于认领阶段的互斥。引擎信封同样受 `MAX_INDEX_BYTES` 限制。
- `src/index/search.ts`：从当前指针加载代，用 `createBmknowEngine()` 打开 `bmfts.frozen` 快照（服务期只读，不调用 `add`/`remove`，修改一律走新 generation 重建），并把每个 hit（引擎文档 id 即 chunkId）映射回 chunk、文档与来源。禁用来源在引擎扫描后过滤；最多扫描引擎契约上限 100 条，`limit` 默认 10、上限 50，`offset` 在过滤后分页，`truncated` 同时考虑引擎扫描与分页。`snippet` 从原文对象读取（校验大小与哈希），围绕第一个命中词取约 60 个码点、压成单行纯文本，截断不拆代理对。返回 `SearchHit` / `SearchResult`（`src/contracts/results.ts`），没有提交代时返回 `generation: null` 的空结果。
- `src/index/read.ts`：按 1-based 行区间或 chunk 锚点读取文档，并实现 `contextDocument`。`read` 允许用 `chunkId` 或显式 `lineStart`/`lineEnd` 选锚点（两者不能同时给），再按 `before`/`after`（默认各 2 行）扩展并夹到文档边界，chunk 锚点读取返回锚点 `chunkId` 与锚点 `headingPath`（即使扩展/截断范围跨越其它标题段），显式行范围仍校验在文档内且 `headingPath` 取返回范围的首个 chunk。读取时按 `byteStart` 排序该文档的 chunk（manifest 按 id 排序，十进制 #偏移不是数值序），读取覆盖行区间的连续 chunk 字节、一次解码后按行裁剪，保留原始 CRLF；最多累计 `maxChars * 4 + 4` 字节，超出后按码点截断并置 `truncated`。`context` 以锚点 chunk 为中心，连同连续同 `headingPath` 的标题段和前后各一个相邻 chunk 合并成最小行区间，再走同一读取与截断逻辑，返回 `chunkId` 和锚点的 `headingPath`；若按合并区间前缀截断会切掉锚点（返回范围未到达锚点首行或未覆盖锚点末行），则从锚点 chunk 本身重新读取，文本从锚点字节起点开始；锚点自身超过 `maxChars` 时仍按字符截断。注意：`before`/`after` 默认各 2 行，因此显式行范围（如 `{lineEnd: 1}`）默认会向前后各扩展 2 行；需要精确范围时传 `before: 0`/`after: 0`。`read`/`context` 都拒绝禁用来源的文档；`maxChars` 默认 4000、上限 8000；未知文档或 chunk 报 `invalid_document`，非法行区间、`chunkId` 与行范围混用、`before`/`after`/`maxChars` 非法报 `invalid_config`，原文对象缺失/损坏报 `parse_error`。
- `src/index/status.ts`：汇总当前指针与 manifest 的 `state`（`empty`/`ready`/`error`）、generation、提交时间、manifest/engine/total 字节、文档/来源/启用来源/chunk 计数、`tier0` 与 `configHash`，并附上每次实时读取的 `sdk.blob.usage()` 配额；配额读取失败、指针或 manifest 损坏时返回 `state: error` 与稳定错误摘要，不抛错，便于诊断。
- 激活时先读取 `sdk.host.getInfo().capabilities['mcp.serve']`，只有 `available` 且 `granted` 时才由 `registerKnowledgeTools` 跑 `assertToolCatalog`，再把 `search` / `read` / `context` / `status` 的 handler 绑定到当前 `sdk.blob` 与 `sdk.storage` 并调用 `sdk.mcp.registerTool`；宿主未提供该能力（或仍 gate 掉）时跳过注册，设置页照常激活。单个工具注册被拒时记录 `mcp.tool.registration_failed` warning（只含工具名与错误码，不含原始错误消息）并继续尝试其余工具，避免 MCP 故障带倒设置页。注销由宿主在插件停用时完成，testkit 也按真实签名提供了幂等的 `unregisterTool`。激活时读取 `sources/config`：存在且完好的配置会追加注册 `list-sources` / `describe-source`（它们只依赖 KV，不需要 `storage.blob`）；配置缺失、损坏或读取失败时仍只注册 `search` / `read` / `context` / `status`；配置损坏记录 `sources.config_invalid` warning（只含问题条数），KV 读取失败记录 `sources.config_unreadable` warning（只含错误码）；诊断字段不记录原始错误消息或内容。contracts 只依赖 `bmfts` 的契约与信封、`@bufbuild/protobuf` 和 `@msgpack/msgpack`，不接触 Blob 或宿主。索引依赖 `@sunsy30-repo/bmfts-minisearch`。
- 运行时约定：`@msgpack/msgpack` 与 `@bufbuild/protobuf` 在模块加载时使用 `TextEncoder`/`TextDecoder`，BiliMusic 的 QuickJS 后端由 `plugin_runtime/platform.js` 注入这两个类。宿主的 `TextEncoder` 只有 `encode`，而 msgpack 对超过 50 个 UTF-16 单元的字符串调用 `encodeInto`（manifest 里的 64 位哈希必然走到），所以 `src/contracts/environment.ts` 在缺失时补一个符合规范的 `encodeInto`；原生运行时已有该方法，不会安装。插件自己的 utf8/哈希实现仍是纯 JS。后端没有 WHATWG `URL`，所以来源与 manifest 的 HTTPS 校验共用 `src/sources/location.ts` 的无 `URL` 解析器，避免配置通过、导入时才失败。

## 校验规则

- 来源 id：`^[a-z][a-z0-9_-]{0,63}$`，同一列表内唯一。
- 名称：1–120 字符；manual 位置：1–2048 字符；http 位置：仅 `https://`，不接受用户名或口令。
- 分块：`maxChars` 200–8000；`overlap` 0–`maxChars / 2`。
- 原文预算：单来源 ≤100,000 Unicode 码点；同一 generation 全部来源合计 ≤300,000 码点；超限 `source_too_large`。
- manifest payload：MessagePack 键排序、表按 id 排序，解码后重新编码字节一致；来源/文档/chunk 的引用、连续字节区间与 `DocumentMeta.byteLength` 逐项校验。
- 信封：`bmknow/1` + Protobuf `IndexEnvelope`；header 必须与 payload 内 descriptor 一致，`stats` 描述被引用的引擎索引；整个信封上限 1 MB（`index_too_large`）。

## 命令

- `pnpm run build` — 生成 `dist/plugin/production/sunsy30.bmknow-<version>.bmplugin`
- `pnpm test` — 运行测试（模型、工具面、设置页 handlers、打包清单）
- `pnpm run typecheck` — 标准页与后端分别做类型检查
- `pnpm run plugin:publish` — 通过 vite-bmplugin 投稿

## 手动验收

1. 构建后装入 0.6.2 及以上宿主，打开“知识库设置”。当前 0.6.2 仍 gate 掉 `mcp.serve`，因此这一步应能在没有 MCP 工具的情况下完成。
2. 分别切换浅色/深色主题，确认字段标签、按钮和错误文字对比度正常；标准组件由宿主渲染，主题应自动跟随。
3. 窄窗口下确认表单可用、无横向滚动。
4. 提交 `id = Manual`、`http://` 地址或 `overlap > maxChars / 2`，确认错误可见；修正后点“保存配置”，确认提示已保存，并在重新激活后于 MCP 客户端看到 `list-sources` / `describe-source`。
5. 点“恢复默认”，确认输入框回到默认值（依赖 `revision` 重建节点）。
6. 在 KV 中写入损坏的 `sources/config` 后点“保存配置”，确认错误提示与“覆盖损坏配置”按钮出现，覆盖后只保留可读来源与当前表单且错误消失。
7. 在设置页确认状态区显示索引状态与存储配额；依次添加两个来源、编辑其中一个、停用/启用、删除（需内联二次确认，取消不删除），每次操作后确认列表与索引摘要更新；停用来源的文档在 MCP `search` 中不出现，删除来源后其文档与配额占用减少。
8. 在“来源 ID”填写 manual 来源并点“导入本地 Markdown”，选择 1–2 个 `.md` 文件；确认列表显示文档数与字节数、状态显示索引已重建。再次对同一来源导入确认出现替换提示，取消不改变文档；取消文件选择显示“未选择文件，未做更改”。重启/重新激活后索引仍可检索，确认文档已持久化。
9. 在已启用 MCP 服务并授予 `mcp.serve` 的宿主上，于 MCP 客户端确认能看到 `sunsy30.bmknow.search`、`sunsy30.bmknow.read`、`sunsy30.bmknow.context` 与 `sunsy30.bmknow.status`，调用 `search` 返回当前代索引的命中，用命中的 `chunkId` 调用 `read` 验证 `before`/`after`（默认各 2 行）扩展与锚点 `headingPath`，再用同一 `chunkId` 调用 `context` 返回标题段与相邻 chunk 合并后的原文，调用 `status` 返回当前 generation、计数、体积与配额；保存过来源配置时还应看到 `sunsy30.bmknow.list-sources` 与 `sunsy30.bmknow.describe-source`，其返回与设置页保存的内容一致。禁用来源的文档应无法通过 `read` / `context` 读取；未启用 MCP 的宿主不显示这些工具，但设置页仍可用。
