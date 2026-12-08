import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {BmpluginError} from './errors.js'

export async function readPackageJson(root: string): Promise<unknown> {
  const file = join(root, 'package.json')
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    throw new BmpluginError(`Missing package.json in ${root}`, {cause: error})
  }
  try {
    return JSON.parse(text) as unknown
  } catch (error) {
    throw new BmpluginError(`Invalid JSON in ${file}`, {cause: error})
  }
}
