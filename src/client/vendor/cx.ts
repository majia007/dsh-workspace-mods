/**
 * Minimal `clsx` stand-in. `clsx` is not a browser module-table row, so the
 * bundle cannot request it; the upstream code only ever calls it with plain
 * strings and falsy guards.
 * @module vendor/cx
 */

type ClassValue = string | false | null | undefined

/**
 * Join the truthy class names.
 * @param values - class names and falsy guards.
 * @returns the space-joined class attribute.
 */
export default function cx(...values: ClassValue[]): string {
  return values.filter(Boolean).join(' ')
}
