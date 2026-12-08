export class BmpluginError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'BmpluginError'
  }
}

export function fail(message: string): never {
  throw new BmpluginError(message)
}
