import {createInterface} from 'node:readline/promises'
import {stdin, stdout} from 'node:process'

export interface PromptChoice {
  value: string
  label: string
}

export interface ScaffoldPrompt {
  readonly interactive: boolean
  text(message: string, fallback: string): Promise<string>
  select(message: string, choices: readonly PromptChoice[], fallback: string): Promise<string>
  confirm(message: string, fallback: boolean): Promise<boolean>
  close(): void
}

export function nonInteractivePrompt(): ScaffoldPrompt {
  return {
    interactive: false,
    text: (_message, fallback) => Promise.resolve(fallback),
    select: (_message, _choices, fallback) => Promise.resolve(fallback),
    confirm: () => Promise.resolve(false),
    close: () => {}
  }
}

export function createPrompt(): ScaffoldPrompt {
  if (!stdin.isTTY) return nonInteractivePrompt()
  const readline = createInterface({input: stdin, output: stdout})
  return {
    interactive: true,
    async text(message, fallback) {
      const answer = (await readline.question(`${message} (${fallback}): `)).trim()
      return answer.length === 0 ? fallback : answer
    },
    async select(message, choices, fallback) {
      stdout.write(`${message}\n`)
      for (const [index, choice] of choices.entries()) stdout.write(`  ${index + 1}) ${choice.label}\n`)
      const fallbackIndex = choices.findIndex(choice => choice.value === fallback) + 1
      while (true) {
        const answer = (await readline.question(`Choice (${fallbackIndex}): `)).trim()
        if (answer.length === 0) return fallback
        const index = Number.parseInt(answer, 10)
        const choice = Number.isSafeInteger(index) ? choices[index - 1] : undefined
        if (choice !== undefined) return choice.value
        const byValue = choices.find(choice => choice.value === answer)
        if (byValue !== undefined) return byValue.value
        stdout.write(`Enter a number between 1 and ${choices.length}.\n`)
      }
    },
    async confirm(message, fallback) {
      const answer = (await readline.question(`${message} (${fallback ? 'Y/n' : 'y/N'}): `)).trim().toLowerCase()
      if (answer.length === 0) return fallback
      return answer === 'y' || answer === 'yes'
    },
    close() {
      readline.close()
    }
  }
}
