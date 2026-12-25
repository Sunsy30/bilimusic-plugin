import {Button, Grid, Input, Stack, Tabs, Text} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'
import {
  DEFAULT_DRAFT,
  DEFAULT_REINDEX_POLICY,
  EMPTY_INDEX,
  KIND_ITEMS,
  kindLabel,
  type IndexSummary,
  type SettingsState,
  type SourceDraft,
  type SourceListItem
} from '../../settings/defaults.ts'

const initial: SettingsState = {
  revision: 0,
  draft: {...DEFAULT_DRAFT},
  error: '',
  output: '',
  recoverable: false,
  loaded: false,
  sources: [],
  index: {...EMPTY_INDEX},
  needsRebuild: false,
  confirmDelete: '',
  confirmImport: false,
  reindexServicePolicy: DEFAULT_REINDEX_POLICY
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function indexText(index: IndexSummary): string {
  if (index.state === 'ready') {
    return `索引就绪：${String(index.docs)} 个文档，${String(index.sources)} 个来源（${String(index.enabledSources)} 个启用），${String(index.chunks)} 个片段，占用 ${formatBytes(index.indexBytes)}。`
  }
  if (index.state === 'error') return '索引读取失败。'
  return '尚未构建索引。'
}

function field(label: string, name: keyof SourceDraft, value: string, revision: number) {
  return (
    <Stack direction="column" gap="none">
      <Text value={label} tone="secondary" />
      <Input
        key={name + revision}
        label={label}
        value={value}
        onInput={input => ({action: 'change', payload: {field: name, value: input}})}
        onSubmit={() => 'submit'}
      />
    </Stack>
  )
}

function sourceRow(source: SourceListItem, confirmDelete: string) {
  return (
    <Stack key={source.id} direction="column" gap="none">
      <Text value={`${source.title}（${source.id}）`} />
      <Text
        value={`${kindLabel(source.kind)} · ${source.enabled ? '已启用' : '已停用'} · ${String(source.documents)} 个文档 · ${formatBytes(source.bytes)}`}
        tone="secondary"
      />
      <Text
        value={`位置：${source.location} · 分块 ${String(source.maxChars)} / 重叠 ${String(source.overlap)}`}
        tone="secondary"
      />
      <Stack direction="row" gap="small">
        <Button label="编辑" tone="secondary" onPress={() => ({action: 'edit', payload: source.id})} />
        <Button
          label={source.enabled ? '停用' : '启用'}
          tone="secondary"
          onPress={() => ({action: 'toggle', payload: source.id})}
        />
        <Button label="删除" tone="danger" onPress={() => ({action: 'delete', payload: source.id})} />
      </Stack>
      {confirmDelete === source.id ? (
        <Stack direction="column" gap="none">
          <Text value={`确认删除来源 ${source.id}？其文档与索引内容会被移除。`} tone="danger" />
          <Stack direction="row" gap="small">
            <Button label="确认删除" tone="danger" onPress={() => ({action: 'delete', payload: source.id})} />
            <Button label="取消" tone="secondary" onPress={() => 'cancel'} />
          </Stack>
        </Stack>
      ) : null}
    </Stack>
  )
}

export default defineStandardView<SettingsState>({
  title: '知识库设置',
  components: [Button, Grid, Input, Stack, Tabs, Text],
  ui: ({state}) => {
    const current = state ?? initial
    const {
      revision = 0,
      draft = DEFAULT_DRAFT,
      error = '',
      output = '',
      recoverable = false,
      loaded = false,
      sources = [],
      index = EMPTY_INDEX,
      needsRebuild = false,
      confirmDelete = '',
      confirmImport = false
    } = current
    return (
      <Stack direction="column" gap="medium" padding="medium">
        <Stack direction="column" gap="small">
          <Text value="知识库状态" />
          {loaded ? (
            <Stack direction="column" gap="none">
              <Text value={indexText(index)} tone={index.state === 'error' ? 'danger' : 'secondary'} />
              <Text
                value={`存储配额：已用 ${formatBytes(index.quotaUsed)} / ${formatBytes(index.quotaLimit)}。`}
                tone="secondary"
              />
              {index.state === 'error' && index.error.length > 0 ? (
                <Text value={`索引错误：${index.error}`} tone="danger" />
              ) : null}
              {needsRebuild ? (
                <Text value="来源配置或文档已更改，索引尚未更新；请点击“重建索引”重试。" tone="danger" />
              ) : null}
              <Stack direction="row" gap="small">
                <Button label="刷新状态" tone="secondary" onPress={() => 'refresh'} />
                <Button label="重建索引" onPress={() => 'rebuild'} />
              </Stack>
            </Stack>
          ) : (
            <Stack direction="column" gap="none">
              <Text value="正在读取知识库状态…" tone="secondary" />
              <Stack direction="row" gap="small">
                <Button label="刷新状态" tone="secondary" onPress={() => 'refresh'} />
              </Stack>
            </Stack>
          )}
        </Stack>

        {loaded ? (
          <Stack direction="column" gap="small">
            <Text value="已配置来源" />
            {sources.length === 0 ? <Text value="尚未配置来源。" tone="secondary" /> : null}
            {sources.map(source => sourceRow(source, confirmDelete))}
          </Stack>
        ) : null}

        <Stack direction="column" gap="small">
          <Text value="知识库来源" />
          <Text value="配置知识来源与分块参数；本地文本来源可选择 Markdown 文件导入文档。" tone="secondary" />
          <Grid columns={2} gap="small">
            {field('来源 ID', 'id', draft.id, revision)}
            {field('名称', 'title', draft.title, revision)}
            <Stack direction="column" gap="none">
              <Text value="类型" tone="secondary" />
              <Tabs
                items={[...KIND_ITEMS]}
                selected={draft.kind}
                onChange={kind => ({action: 'kind', payload: kind})}
              />
            </Stack>
            {field('位置', 'location', draft.location, revision)}
            {field('分块上限（字符）', 'maxChars', draft.maxChars, revision)}
            {field('分块重叠（字符）', 'overlap', draft.overlap, revision)}
          </Grid>
          <Text
            value="ID 使用小写字母开头，可含数字、下划线和连字符；HTTPS 来源不接受内嵌账号或口令。"
            tone="secondary"
          />
          {error.length > 0 ? <Text value={error} tone="danger" /> : null}
          {recoverable ? (
            <Text value="覆盖损坏配置会丢弃无法读取的已存条目，只保留可读取的来源和当前表单。" tone="secondary" />
          ) : null}
          <Stack direction="row" gap="small">
            <Button label="保存配置" onPress={() => 'submit'} />
            {draft.kind === 'manual' ? (
              <Button
                label={confirmImport ? '确认导入（替换文档）' : '导入本地 Markdown'}
                tone="accent"
                onPress={() => 'importLocal'}
              />
            ) : null}
            {confirmImport ? <Button label="取消导入" tone="secondary" onPress={() => 'cancel'} /> : null}
          </Stack>
          <Stack direction="row" gap="small">
            <Button label="恢复默认" tone="secondary" onPress={() => 'reset'} />
            {recoverable ? <Button label="覆盖损坏配置" tone="danger" onPress={() => 'overwrite'} /> : null}
          </Stack>
          {output.length > 0 ? <Text value={output} /> : null}
        </Stack>
      </Stack>
    )
  }
})
