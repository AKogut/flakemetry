export declare const TEST_TIMEOUT_MS: number

export declare const sourceFiles: (directory: string) => string

export declare const coverage: (include?: string[]) => {
  provider: 'v8'
  include: string[]
  exclude: string[]
  reporter: ('text-summary' | 'json-summary' | 'html')[]
}
