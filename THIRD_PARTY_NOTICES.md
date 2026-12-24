# 第三方声明

本仓库发布的 npm 包只包含第一方代码；第三方依赖通过 `package.json` 声明，在安装时从 npm
获取，不随包附带源码。许可证全文以安装后的包内文件为准。

## 运行时与 peer 依赖

- `@bilimusic/plugin-sdk`、`@bilimusic/plugin-tools` — 第一方包，由独立仓库维护。
- `vite`（MIT）— `@bilimusic/vite-bmplugin` 的 peer dependency。
- `minisearch` 7.2.0（MIT）— `@sunsy30-repo/bmfts-minisearch` 的引擎依赖。
- `fflate` 0.8.4（MIT，Copyright (c) 2026 Arjun Barrett）— `@sunsy30-repo/bmfts-minisearch` 的 payload 压缩依赖；随插件 bundle 发布。
- `@yoch/frozenminisearch` 1.13.0（MIT，Copyright 2022 Luca Ongaro；Copyright 2026 Yoch (Contributions)）— `@sunsy30-repo/bmfts-minisearch` 的 Frozen 快照依赖；随插件 bundle 发布。
- `@msgpack/msgpack` 3.1.3（ISC）— `bmknow` 的 manifest payload 编解码；随插件 bundle 发布，不单独发包。

## 构建、测试与模板工具链（不随包发布）

| 包                           | 版本   | 许可证     |
| ---------------------------- | ------ | ---------- |
| vite                         | 8.4.1  | MIT        |
| vitest                       | 5.1.2  | MIT        |
| typescript                   | 6.0.3  | Apache-2.0 |
| react、react-dom             | 19.3.1 | MIT        |
| @vitejs/plugin-react         | 6.3.1  | MIT        |
| vue                          | 3.5.47 | MIT        |
| @vitejs/plugin-vue           | 6.1.1  | MIT        |
| vue-tsc                      | 3.4.1  | MIT        |
| svelte                       | 5.60.2 | MIT        |
| @sveltejs/vite-plugin-svelte | 7.3.3  | MIT        |
| svelte-check                 | 4.7.9  | MIT        |
| saxes                        | 6.0.0  | ISC        |

这些包只用于构建、测试和 `create-bmplugin` 生成的模板；版本以 `pins.ts` 与 pnpm catalog 为准。

`create-bmplugin` 的 Svelte 模板附带来自
[github.com/sveltejs/ai-tools](https://github.com/sveltejs/ai-tools)（MIT）的 AGENTS.md 说明、
`svelte-file-editor` 子代理与两个 Svelte skills，固定在上游 commit
5c3ad9bac30f332e3e539d0a36a2c7822c44def2。

上游版权行与许可证全文：

```text
MIT License

Copyright (c) 2026 [Svelte Contributors](https://github.com/sveltejs/ai-tools/graphs/contributors)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 计划中的第三方组件（随对应包引入时补齐）

- @bufbuild/protobuf（FTS 信封，`@sunsy30-repo/bmfts` 与 `@sunsy30-repo/bmfts-minisearch`）
- msgpack（索引 payload）
