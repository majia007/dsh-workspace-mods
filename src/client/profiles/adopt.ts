/**
 * 「换工作区时保留工作组归属」的判定（纯函数，单测直读）。
 *
 * 规则：当前主视图会话是**空白会话**且绑定了工作组时，如果新工作区属于同一个工作组
 * 的目录集合，就让新会话沿用该工作组、主目录 = 新工作区；否则交给宿主原逻辑，不改
 * 目标已有的归属。判断只用当前会话原本绑定的那个组，不按目录反查——同一目录可能属于
 * 多份工作组，反查必然只能挑一份。
 * @module client/profiles/adopt
 */
import { profileContainsPath } from './paths.ts'

/** 一次换工作区时要用的判定输入。 */
export interface AdoptWorkspaceInput {
  /** 当前页面主视图持有的会话 id。 */
  readonly currentSessionId: string | undefined
  /** 当前会话是不是空白会话（hero 场景）；非空白时不动，保持「显式工作区不继承归属」。 */
  readonly blank: boolean
  /** 当前会话绑定的工作组 id（快照或本机认领）。 */
  readonly profileId: string | undefined
  /** 工作组配置（目录集合）；配置已删时为 undefined。 */
  readonly profile: { readonly root: string; readonly extras: readonly { readonly path: string }[] } | undefined
  /** 宿主选中的目标工作区目录。 */
  readonly targetPath: string | undefined
  /** 该会话正在移出工作组（本机意图）——此时按未归属处理。 */
  readonly unbinding: boolean
}

/**
 * 换工作区后是否把新会话沿用当前工作组。
 * @param input - 判定输入。
 * @returns 是否沿用。
 */
export function shouldAdoptWorkspaceChange(input: AdoptWorkspaceInput): boolean {
  if (input.unbinding) return false
  if (!input.blank) return false
  if (typeof input.currentSessionId !== 'string' || input.currentSessionId === '') return false
  if (input.profileId === undefined) return false
  if (input.profile === undefined) return false
  if (typeof input.targetPath !== 'string' || input.targetPath === '') return false
  return profileContainsPath(input.profile, input.targetPath)
}
