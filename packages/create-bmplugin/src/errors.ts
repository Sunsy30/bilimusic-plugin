/** An expected scaffold failure; the CLI prints the message without a stack. */
export class ScaffoldError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScaffoldError'
  }
}

export function fail(message: string): never {
  throw new ScaffoldError(message)
}
