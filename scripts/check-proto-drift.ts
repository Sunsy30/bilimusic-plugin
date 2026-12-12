#!/usr/bin/env node
// Regenerates the FTS protobuf code into a temporary directory and compares it
// with the committed file, so editing a .proto without its output cannot land.
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter, join, relative, resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import process from 'node:process'

const PACKAGE_DIRECTORY = 'packages/fts'
const REGENERATE = 'run pnpm --filter @sunsy30-repo/bmfts run generate:proto and commit the result'

export function normalize(text: string): string {
  const lineEndings = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  const trimmed = lineEndings
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd()
  return trimmed + '\n'
}

export function generatedFiles(directory: string): string[] {
  const files: string[] = []
  function walk(current: string): void {
    for (const entry of readdirSync(current, {withFileTypes: true})) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else files.push(relative(directory, path).split('\\').join('/'))
    }
  }
  walk(directory)
  return files.sort((left, right) => left.localeCompare(right))
}

export function compareGenerated(committed: string, generated: string): string[] {
  if (!existsSync(committed)) return [`committed output directory ${committed} is missing; ${REGENERATE}`]
  const committedFiles = new Set(generatedFiles(committed))
  const generatedFilesSet = new Set(generatedFiles(generated))
  const problems: string[] = []
  for (const path of generatedFilesSet) {
    if (!committedFiles.has(path)) {
      problems.push(`generated file ${path} is not committed; ${REGENERATE}`)
      continue
    }
    const committedText = normalize(readFileSync(join(committed, path), 'utf8'))
    const generatedText = normalize(readFileSync(join(generated, path), 'utf8'))
    if (committedText !== generatedText) {
      problems.push(`${path} differs from the committed output; ${REGENERATE}`)
    }
  }
  for (const path of committedFiles) {
    if (!generatedFilesSet.has(path)) {
      problems.push(`committed file ${path} is no longer generated; remove it, then ${REGENERATE}`)
    }
  }
  return problems
}

function run(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): void {
  const result = spawnSync(command, args, {cwd, encoding: 'utf8', env})
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || '').trim()
    throw new Error(`${command} ${args.join(' ')} failed${detail.length > 0 ? ': ' + detail : ''}`)
  }
}

function main(): void {
  const root = process.cwd()
  const packageDirectory = join(root, PACKAGE_DIRECTORY)
  const committed = join(packageDirectory, 'src/gen')
  const temporary = mkdtempSync(join(tmpdir(), 'bmfts-proto-'))
  try {
    const generated = join(temporary, 'gen')
    // buf only takes the output path from its template, so point the committed
    // template at the temporary directory instead of writing into src/gen.
    const source = readFileSync(join(packageDirectory, 'buf.gen.yaml'), 'utf8')
    if (!source.includes('out: src/gen')) {
      throw new Error('buf.gen.yaml must keep "out: src/gen" so the drift check can redirect it')
    }
    const template = source.replace('out: src/gen', `out: '${generated.split('\\').join('/')}'`)
    const templatePath = join(temporary, 'buf.gen.yaml')
    writeFileSync(templatePath, template)
    const binDirectory = join(packageDirectory, 'node_modules/.bin')
    const env = {...process.env, PATH: binDirectory + delimiter + (process.env.PATH ?? '')}
    // Linting needs no baseline; the breaking check needs --against and stays manual.
    run(process.execPath, [join(packageDirectory, 'node_modules/@bufbuild/buf/bin/buf'), 'lint'], packageDirectory, env)
    run(
      process.execPath,
      [join(packageDirectory, 'node_modules/@bufbuild/buf/bin/buf'), 'generate', '--template', templatePath],
      packageDirectory,
      env
    )
    run(
      process.execPath,
      [join(root, 'node_modules/oxfmt/bin/oxfmt'), '-c', join(root, '.oxfmtrc.json'), generated],
      root
    )
    const problems = compareGenerated(committed, generated)
    if (problems.length === 0) {
      console.log(`✓ FTS proto is up to date (${String(generatedFiles(committed).length)} generated files)`)
      return
    }
    console.error('✗ FTS proto drift')
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exitCode = 1
  } catch (error) {
    console.error(`✗ FTS proto drift: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  } finally {
    rmSync(temporary, {recursive: true, force: true})
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}
