/**
 * Vendored copy of the one pure helper this plugin uses from
 * `@deepseek-ai/dsh-util-values` (not a browser module-table row).
 * @module vendor/values
 */

/**
 * Exhaustiveness backstop for a closed union.
 * @param value - the value that must be unreachable.
 * @param context - optional variant owner named in the failure.
 * @returns never; always throws.
 */
export function assertNever(value: never, context?: string): never {
  const rendered = (JSON.stringify(value) as string | undefined) ?? String(value)
  throw new Error(`unreachable variant${context ? ` in ${context}` : ''}: ${rendered}`)
}
