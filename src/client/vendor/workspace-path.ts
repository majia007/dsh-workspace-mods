/**
 * Vendored copy of the browser-safe Workspace path helpers this plugin uses
 * (`@deepseek-ai/dsh-util-workspace-path` is not a browser module-table row,
 * so a client bundle must inline the folds instead of requesting it).
 *
 * Kept verbatim from the harness checkout so display text cannot drift from
 * the Host's own labeling. Only the functions this plugin calls are carried.
 * @module vendor/workspace-path
 */

/**
 * Resolve a local working directory from a projection and its fallback.
 * @param projected - Value received from the Session projection stream.
 * @param fallback - Original project directory or a previously listed value.
 * @returns A projected string, otherwise the fallback.
 */
export function resolveWorkingDirectory(projected: unknown, fallback: string | undefined): string | undefined {
  return typeof projected === 'string' ? projected : fallback
}

/**
 * Read one local directory from a Session's catalog row without opening the Session.
 * @param list - Catalog rows; a row carries the Session's projection values once any are known.
 * @param id - Session whose paths the caller resolves.
 * @returns The row's projected working directory, otherwise its original project directory; undefined without a row.
 */
export function listedWorkingDirectory<Id extends string>(
  list: { readonly byId: Readonly<Partial<Record<Id, { cwd?: string; projectionValues?: { workingDirectory?: unknown } }>>> },
  id: Id,
): string | undefined {
  // An id may equal an inherited property name such as `toString`, which is not a row.
  const row = Object.hasOwn(list.byId, id) ? list.byId[id] : undefined
  return resolveWorkingDirectory(row?.projectionValues?.workingDirectory, row?.cwd)
}

/** Whether a path uses a Windows drive or UNC prefix. */
function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

/**
 * Abbreviate a POSIX home directory for display.
 * @param path - Absolute or already-short display path.
 * @param home - Host account home; absent skips abbreviation.
 * @returns `~` or `~/…` for the POSIX home and its descendants, otherwise `path`.
 */
export function abbreviateHomePath(path: string, home?: string): string {
  if (home === undefined || home === '') return path
  if (isWindowsStylePath(path) || isWindowsStylePath(home)) return path
  const root = home.replace(/\/+$/, '')
  if (root === '' || root === '/') return path
  if (path.replace(/\/+$/, '') === root) return '~'
  if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`
  return path
}

/**
 * Read the final non-empty segment of a Workspace path for display.
 * @param path - Workspace directory path using POSIX or Windows separators.
 * @returns the final segment, or an empty string for a separator-only path.
 */
export function workspaceTitleOf(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(separator + 1)
}
