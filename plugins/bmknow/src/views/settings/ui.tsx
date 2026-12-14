import {Button, Grid, Input, Stack, Tabs, Text} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'
import {DEFAULT_DRAFT, KIND_ITEMS, type SettingsState, type SourceDraft} from '../../settings/defaults.ts'

const initial: SettingsState = {revision: 0, draft: {...DEFAULT_DRAFT}, error: '', output: '', recoverable: false}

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

export default defineStandardView<SettingsState>({
  title: '知识库设置',
  components: [Button, Grid, Input, Stack, Tabs, Text],
  ui: ({state}) => {
    const {revision = 0, draft = DEFAULT_DRAFT, error = '', output = '', recoverable = false} = state ?? initial
    return (
      <Stack direction="column" gap="medium" padding="medium">
        <Text value="知识库来源" />
        <Text value="配置知识来源与分块参数。" tone="secondary" />
        <Grid columns={2} gap="small">
          {field('来源 ID', 'id', draft.id, revision)}
          {field('名称', 'title', draft.title, revision)}
          <Stack direction="column" gap="none">
            <Text value="类型" tone="secondary" />
            <Tabs items={[...KIND_ITEMS]} selected={draft.kind} onChange={kind => ({action: 'kind', payload: kind})} />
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
          <Button label="恢复默认" tone="secondary" onPress={() => 'reset'} />
          {recoverable ? <Button label="覆盖损坏配置" tone="danger" onPress={() => 'overwrite'} /> : null}
        </Stack>
        {output.length > 0 ? <Text value={output} /> : null}
      </Stack>
    )
  }
})
