import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import {pathToFileURL} from 'node:url'

export interface McpServerConfig {
  command?: string
  env?: Record<string, string>
  [key: string]: unknown
}

export interface McpProjectConfig {
  mcpServers?: Record<string, McpServerConfig>
  [key: string]: unknown
}

/** Fills the cclsp config path into a project template, keeping every other entry. */
export function renderMcpConfig(template: McpProjectConfig, configPath: string): McpProjectConfig {
  const cclsp = template.mcpServers?.cclsp ?? {command: 'cclsp'}
  return {
    ...template,
    mcpServers: {
      ...template.mcpServers,
      cclsp: {...cclsp, env: {...cclsp.env, CCLSP_CONFIG_PATH: configPath}}
    }
  }
}

// `.mcp.json` is ignored because it carries a machine-specific absolute path.
// Every checkout renders it from the committed template at install time.
export function syncMcpConfig(root: string): boolean {
  const templatePath = path.join(root, '.mcp.json.template')
  if (!existsSync(templatePath) || !existsSync(path.join(root, 'cclsp.json'))) return false

  const mcpPath = path.join(root, '.mcp.json')
  const template = JSON.parse(readFileSync(templatePath, 'utf8')) as McpProjectConfig
  const rendered = `${JSON.stringify(renderMcpConfig(template, path.join(root, 'cclsp.json')), null, 2)}\n`
  if (existsSync(mcpPath) && readFileSync(mcpPath, 'utf8') === rendered) return false

  writeFileSync(mcpPath, rendered)
  return true
}

const entry = process.argv[1]
if (!process.env.CI && entry && import.meta.url === pathToFileURL(entry).href) {
  syncMcpConfig(path.resolve(import.meta.dirname, '../..'))
}
