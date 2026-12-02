/**
 * Vendored copy of `@deepseek-ai/dsh-api-workspace-controller/default-workspace`.
 * That module is published as a pure fold precisely so client bundles inline
 * it rather than requesting a module-table row.
 * @module vendor/default-workspace
 */

/**
 * Leaf directory name of the first-use Workspace under
 * `<Documents>/deepseek-harness`; language-neutral, so one installation keeps
 * one on-disk path across language switches.
 */
export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'

/**
 * The text one Workspace is labeled with. A Workspace still carrying the
 * automatic first-use title reads as the caller's localized default name.
 * @param title - stored Workspace title.
 * @param localizedDefault - the default Workspace name in the active language.
 * @returns the title to display.
 */
export function workspaceDisplayTitle(title: string, localizedDefault: string): string {
  return title === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : title
}
