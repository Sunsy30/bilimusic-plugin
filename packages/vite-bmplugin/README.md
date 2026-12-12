# @bilimusic/vite-bmplugin

BiliMusic 的 Vite 适配器：把插件的入口、视图、命令与资源构建成一个可执行的
`.bmplugin` 包，并在构建期校验 manifest、贡献与 slot。

## 标准页与自定义页

标准页的业务入口是 `src/main.ts`。在 `manifest.contributes.views` 中声明
`renderer: 'standard'`、`registration` 和 `uiEntry: 'code/ui.js'`。
适配器独立编译 `src/ui/ui.tsx`、`.ts` 或 `.js` 等入口。保留一个默认导出，
把 SDK 调用放在业务入口。标准页仅将 `preact` 核心交给宿主提供，其他依赖随标准页打包。使用 Vue 单文件组件时将 `uiPlugins: () => [vue()]`
传给 `bilimusic()`。标准页不需要空的 HTML 文件。

自定义页沿用 `src/views`。混合包把两种页面写入同一份清单，声明两种渲染权限。
图标文档放在 `src/icons`，通过 `contributes.icons` 声明局部名称。
投稿前填写仓库和问题反馈地址，用 `vite-bmplugin publish --dry-run --registry-dir <path>` 检查合并结果。

## 安装

在 `package.json` 里像普通开发依赖一样写版本：

```json
{
  "devDependencies": {
    "@bilimusic/vite-bmplugin": "^{{version}}"
  }
}
```

本次 GitHub Release 的 tarball 也可以直接作为依赖地址，npm 与 pnpm 都支持：

```json
{
  "devDependencies": {
    "@bilimusic/vite-bmplugin": "{{release-url}}"
  }
}
```

然后执行 `pnpm install` 或 `npm install`。peer 依赖 `vite` 仍需按插件项目自己的版本安装。
示例中的版本与下载地址在发布时替换为当次 tag。

## 使用

`vite.config.ts`：

```ts
import {defineConfig} from 'vite'
import {bilimusic} from '@bilimusic/vite-bmplugin'

export default defineConfig({
  plugins: [bilimusic({entry: './src/main.ts', views: './src/views'})]
})
```

`bmplugin.config.ts`：

```ts
import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'

export default defineBmpluginConfig({
  manifest: {id: 'author.tool', platforms: ['windows', 'macos', 'linux']},
  marketplace: {name: 'Tool', description: 'Example', category: 'tool'}
})
```

命令通过虚拟模块注册，在 `src/env.d.ts` 中引入类型：

```ts
/// <reference types="vite/client" />
import '@bilimusic/vite-bmplugin/client'
```

## 子路径

- `.` — `bilimusic()` 插件与构建选项
- `./config` — `defineBmpluginConfig`
- `./client` — `virtual:bmplugin/commands` 的类型声明
- `./view` — `defineView`
- `./theme` — `defineTheme`
- `./icon-theme` — `defineIconTheme`
- `./command` — `defineCommand`
- `./event` — `defineActivationEvents`
- `./configuration` — `defineConfiguration`、`SettingsOf`

## 构建与发布

```sh
pnpm --filter @bilimusic/vite-bmplugin run build
pnpm --filter <plugin> exec vite-bmplugin publish --dry-run --registry-dir <registry-checkout>
pnpm --filter <plugin> exec vite-bmplugin publish --repo licpp/BiliMusic-Plugins
```

`publish` 只读取已构建好的 `.bmplugin`，不会隐式构建或上传 Release。发布流程与版本策略见
仓库根的 `README.md` 与 `docs/releasing.md`。

## 许可证

MIT，见包内 `LICENSE`。
