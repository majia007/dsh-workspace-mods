# 子代理配置、创建、读取与档位联动

本插件（`dsh-workspace-mods`）在侧栏 fork、工作组与会话工具之外，另提供一套**子代理编排**能力：
具名子代理配置、创建本地子代理的 `session_spawn`、读取任意会话的 `session_read`、子代理运行时
上下文（初始身份说明与使用说明）、按登记关闭工作区指令（AGENTS.md 闸门），以及在
`dsh-session-context-config`（下称 scc）可用时通过 Host 服务 `sessionContextProfiles` 联动档位。

本文是这块知识的模块文档；配置页的整体版式、状态文件与路由见 [display-config.md](display-config.md)，
工具的参数与错误码总表见 [session-tools.md](session-tools.md)（`session_read` 与 `session_spawn`
两节的完整契约以该文档为准，本文不重复抄参数表）。

## 文件锚点

| 文件 | 职责 |
|---|---|
| `src/subagent-config.ts` | Host/Client 共用纯函数：具名配置与描述信息/上下文提示类型、读入归一化 `normalizeSubagentsConfig`、保存严格校验 `validateSubagentsForSave`、身份模板 `renderAutoIdentity` / `renderSubagentIdentity`、会话登记 `normalizeSubagentSessions` / `upsertSubagentSession` / `removeSubagentSession`、选项归一化 `normalizeSubagentOptions` 与 `EMPTY_SUBAGENT_OPTIONS` |
| `src/host/subagent-create.ts` | `session_spawn` 工具：参数校验、配置解析与覆盖、能力预检、档位指派、登记与启动、失败回滚、回执与 `ignored` |
| `src/host/session-read.ts` / `src/host/session-read-model.ts` | `session_read` 工具：参数/等待/状态/读取；消息派生纯函数（body/full、配对、截断） |
| `src/host/subagent-context.ts` | 两个运行时上下文的名字与文本渲染、`filterAgentsMdMessages` 闸门过滤 |
| `src/host/subagent-options.ts` | 快照 `subagentOptions` 的三类目录采集与逐类降级 |
| `src/host/runtime.ts` | `saveSubagents` / `rememberSubagentSession` / `forgetSubagentSession` / `setSubagentSessionName` / `subagentSessionOf` 的唯一写入口（均在 `commit` 中同步落盘） |
| `src/host/profiles.ts` / `src/host/state-store.ts` | 状态 `version: 4` 的 `subagents` / `subagentSessions` 段、读盘归一化、`workspace-mods.json` 读写与旧文件迁移 |
| `src/host/routes.ts` | 快照 `version` / `subagents` / `subagentOptions` 与 `subagents` POST 动作 |
| `src/index.ts` | 会话工具注册、两个上下文注册、`agent/created` 闸门、`agent/disposed` 撤销、子代理登记接入工具 |
| `src/client/config/ConfigPage.tsx` + `page-model.ts` + `ConfigPage.module.css` | 配置页（含「子代理」页签及其余页签）的渲染、草稿/校验/保存与选项联动 |
| `tests/subagent-config.test.mjs` / `subagent-options.test.mjs` / `subagent-context.test.mjs` / `subagent-create.test.mjs` / `subagent-routes.test.mjs` / `runtime-subagents.test.mjs` / `subagent-integration.test.mjs` / `session-read.test.mjs` / `config-page-model.test.mjs` | 本模块的单测与接线测试 |

## 配置模型

### 具名子代理与默认描述信息

状态里 `subagents` 是一段纯配置（保存它**不会创建子代理**，只是给 `session_spawn` 的 `config`
参数提供模板）：

```ts
interface SubagentRoute { provider: string; model: string; reasoningEffort?: string }
type SubagentDescription =
  | { mode: 'custom'; text: string }
  | { mode: 'auto' }
  | { mode: 'none' }
type SubagentContextPrompt =
  | { mode: 'none' | 'description' }
  | { mode: 'custom'; text: string }
interface NamedSubagent {
  name: string                 // 去空白后 1..64 字符，唯一
  preset?: string              // agent 预设 id，1..120 字符
  route?: SubagentRoute        // provider 与 model 成对（各 ≤200 字符）；reasoningEffort 可选（省略 = 模型默认档）
  injectAgentsMd?: boolean     // 未配置 = 默认注入（仍受档位 workspaceInstructionsOff 影响）
  contextProfile?: string      // scc 档位 id（≤200 字符）；未配置 = 不显式指派
  description?: SubagentDescription   // 给调用方看的描述信息；未配置 = 跟随 identityFallback
  contextPrompt?: SubagentContextPrompt // 注入给子代理的上下文提示；未配置 = 使用描述信息
}
interface SubagentsConfig {
  identityFallback: 'auto' | 'none'  // 默认 auto：默认生成描述；none：不生成描述（描述跟随默认时用）
  items: NamedSubagent[]
}
```

- **字段缺省表示「未配置」**：由 `session_spawn` 的工具参数或默认值补。字段名叫 `contextProfile`
  而不是 `profile`，与工作组配置里的 `profile` 区分（工作组的 `profile` 是宿主已占词，也是工作组记录）。
- **模型路由沿用宿主语义**：`provider` 与 `model` 必须成对；`reasoningEffort` 可选，省略即该模型默认档；
  显式给了路由但没给思考等级时，创建工具会向子级传 `reasoningEffort: undefined` 清掉继承（详见下文）。
- **描述信息与上下文提示分离**：`description` 是给调用方（父代理目录）看的——`custom`（固定文本，去空白后
  1..2000 字符，目录里写原文）、`auto`（由已设置字段自动拼一行摘要）、`none`（不向调用方提供描述）；
  缺省跟随 `identityFallback`（`auto` = 默认生成描述，`none` = 不生成）。`contextPrompt` 是实际注入给
  子代理的提示：`none`（不注入）、`description`（使用描述信息，按描述渲染）、`custom`（固定文本，
  1..2000 字符）；缺省 = 使用描述信息。存量状态里旧键 `identity` 读入时按 `description` 兼容，保存后写新键。
- **注入解析**：上下文提示自定义 → 注自定义文本原文；上下文提示不注入 → 不注入；使用描述信息（或缺省）时
  注组装文本 `你是{name}：{描述正文}`（名字取渲染时实际名，正文为空时只注 `你是{name}` 不带冒号）；
  描述与提示都未设置时才轮到工具参数 `identity`（原文直注）/ `identity_mode`（`auto` 按生效字段拼
  标准格式正文后同样组装），再否则按 `identityFallback`。描述或提示任一已设置时，对应工具参数进 `ignored`。
  登记里该路径记 `auto` + 正文（组装在渲染时做）；存量无正文的 `auto` 登记仍渲染下方确定性模板。
- **`auto` 模板**（`renderAutoIdentity`）：有具名配置时为
  `你的身份说明：你是子代理「<名称>」，担任具名配置「<配置名>」。请以该身份完成父代理委派的任务；任务内容见父代理发来的消息。`；
  没有具名配置时为 `你的身份说明：你是父代理委派的子代理「<名称>」，请专注完成本轮委派任务。`。
  名称优先取宿主 `subagents.namesOf(agent)` 的 `self`，其次登记里的 `name`，再退会话 id。
- **不注入只决定本插件不注入身份说明上下文**（上下文提示选「不注入」时；选「使用描述信息」则按描述渲染注入），不关闭宿主自己的 `subagent:identity` / `subagent:delegation`
  上下文，也不改工具表或人设段。
- **与宿主 `subagentModelSelection` 的关系**：配置页的模型目录**不强制**宿主
  `subagentModelSelection` 白名单——那个设置只约束宿主官方委派工具的参数，本插件的具名配置是用户
  显式配置；创建时的模型/预设由宿主 `subagents` 服务与能力预检把关。因此配置页可能列出官方委派工具
  当前不允许选的模型，选后由 `session_spawn` 的预检或宿主 `startActivation` 给出明确失败。

### 读入归一化与保存严格校验（两道）

- `normalizeSubagentsConfig`（读盘/旧快照）：坏字段静默丢弃、未知字段忽略、重名保留第一条、超过
  `SUBAGENT_CONFIG_LIMIT`（100）截断；非对象回落空配置。
- `validateSubagentsForSave`（保存）：拒绝未知键、非法类型、越界、重名、空名称、路由不成对、自定义描述
  信息或上下文提示为空或超长、`description` / `contextPrompt` 与路由/字段形状不合法，返回中文错误；`identityFallback` 省略时补 `auto`，
  但传 `null` 或其它值会被拒绝（`name` 同理必须非空）。条目里的可选字段省略或传 `null` 视为「未配置」
  （客户端本来就不发送空串键）。
- 两道归一化共用同一份规则（`src/subagent-config.ts`），客户端提交前调一次、Host 落盘前再调一次；
  `POST action: 'subagents'` 校验失败返回 **400 + 错误原文，且不写状态**（其余配置段不受影响）。
- 保存成功后返回完整快照（含 `subagents` 与 `subagentOptions`）；配置页的子代理页签据此更新基线。

## `session_spawn` 工具

完整参数表、输出 schema 与错误码清单在 [session-tools.md](session-tools.md) 的「`session_spawn`」节；
这里记机制与优先级。工具名 `session_spawn`，`isConcurrencySafe: () => false`（写操作，不与其他调用并行）。

### 生效优先级与 `ignored`

字段级优先级：**具名配置里已设置的字段 → 工具参数 → 默认值**。「已设置」以字段存在（非 `undefined`）
为准，不做值相等判断；配置已设置时对应工具参数一律忽略并逐项进 `ignored`。没有 `config` 或 `config`
空白时按未指定处理；指定了不存在的配置名报 `SESSION_SPAWN_UNKNOWN_CONFIG`（消息列出现有配置名或
「（无）」）。

| 字段 | 具名配置已设置 | 具名配置未设置 / 未用配置 |
|---|---|---|
| agent 预设 | `preset` 覆盖 `agent_preset` | `agent_preset`，否则继承父会话（不传 `agentPreset`） |
| 模型路由 | `route` 覆盖 `provider` / `model` / `reasoning_effort` | 工具 `provider` + `model`（+ 可选 `reasoning_effort`），否则继承父会话（不传 `agentOptions`）；有路由但无 effort 时向子级传 `reasoningEffort: undefined`，清掉继承、按模型默认档 |
| 注入 AGENTS.md | `injectAgentsMd` 覆盖 `inject_agents_md` | `inject_agents_md`，否则默认注入（true） |
| 档位 | `contextProfile` 覆盖 `context_profile` | `context_profile`，否则父会话当前档位（档位服务可用时） |
| 上下文提示 | `contextPrompt` 自定义/不注入直接生效；使用描述信息（或缺省）时按 `description` 渲染，`description` 已设置时覆盖 `identity` / `identity_mode` | 描述与提示都未设置时：工具 `identity`（自定义文本）或 `identity_mode`（`auto` / `none`，二者互斥），否则 `identityFallback` |

- `ignored` 每项是 `{ field, provided, effective, reason? }`，字段名用**工具参数名**；`provided` 与
  `effective` 统一文本化（字符串原样、布尔 `String`、对象 `JSON.stringify`、`undefined` 写「未设置」）。
  固定顺序：`agent_preset` → `provider` → `model` → `reasoning_effort` → `inject_agents_md` →
  `context_profile` → `identity` → `identity_mode`。
- 档位服务不可用/版本不匹配/指派失败时，`ignored` 里会出现 `field: 'context_profile'`、
  `effective: '未指派'` 与 `reason`；**显式候选与父会话回退的指派失败都记录**（父回退的
  `provided` 是父会话档位 id）。配置与工具同时传 `context_profile` 时合并成一条记录：
  `provided` 取被忽略的工具参数，失败时附带 `reason`。
- `inject_agents_md` 的 `effective` 是**最终生效值**：工具或配置显式写了 `true` 但档位
  `workspaceInstructionsOff` 关闭了工作区指令时，`effective` 为 `"false"` 且附带原因
  「档位关闭了工作区指令，最终不注入」。

### 执行顺序与预检

1. 取调用方：必须有 `exec.agent` 且 `exec.agent.session.id` 是非空字符串，否则
   `SESSION_SPAWN_MISSING_AGENT`（完整的 `exec.agent` 原样作为 `parent` 传入）。
2. 参数校验（未知字段、类型、必填、`identity` 与 `identity_mode` 互斥、路由成对、`name` 规则等）：
   任何错误都在触达宿主前报 `SESSION_SPAWN_INVALID_ARGS`。
3. 解析具名配置与字段（含描述信息与上下文提示）。
4. **能力预检，全部在生成 `childId` 与写登记之前完成，失败零副作用**：
   - `subagents` 服务存在且 `startActivation` / `getProvider` / `resolveMaxDepth` 都是函数，否则
     `SESSION_SPAWN_UNAVAILABLE`；
   - `getProvider('spawn')` 可用，否则 `SESSION_SPAWN_PROVIDER_UNAVAILABLE`；工具固定使用本地
     `spawn` 后端，外部后端不在范围内；
   - 显式预设：spawn 后端要有 `agentPreset` 能力（否则 `SESSION_SPAWN_UNSUPPORTED`）且 `agentPresets`
     服务在位（否则 `SESSION_SPAWN_PRESET_UNAVAILABLE`）；
   - 显式路由：后端要有 `agentOptions` 能力（否则 `SESSION_SPAWN_UNSUPPORTED`）且 `llm` 服务可读
     （否则 `SESSION_SPAWN_MODEL_UNAVAILABLE`）；
   - 深度：`resolveMaxDepth(undefined)` 返回数字时必须传 `maxDepth` 且后端要有 `depthLimit` 能力，否则
     `SESSION_SPAWN_UNSUPPORTED`。
5. 解析档位候选（见下节），生成 `childId = randomUUID()`，`assign(childId, profileId)`。
6. 计算生效 AGENTS 开关（见下节）。
7. 写登记（`rememberSubagentSession`，同步落盘）**先于** `startActivation`：闸门与运行时上下文要在
   子代理首个请求前就能按会话 id 查到开关与身份。
8. `startActivation({ provider: 'spawn', childId, label, name?, prompt: [{type:'text', text: prompt}],
   parent, signal, delivery: 'parent', agentPreset?, agentOptions?, maxDepth? })`。
   **不 await `result`**：完成通知由宿主在 `delivery: 'parent'` 下自动送回父会话，工具立即返回。
9. 用 `startActivation` 返回的实际名称回填登记并写进回执；回填失败只记诊断，不把创建变失败。
10. 失败回滚：`startActivation` 抛错时，先 `forgetSession(childId)` 删登记，再 `release(childId)` 释放
    已指派的档位；返回 `SESSION_SPAWN_FAILED`，保留宿主错误原文与错误码（释放也失败时在消息末尾
    追加「档位释放失败：…」，原错误与错误码仍是主因）。写登记失败（落盘失败）不启动子代理，已指派
    的档位同样释放。

`label`：用配置时取配置名，否则取 `prompt` 首行去空白截 80 字符，空则「子代理任务」。
`name`：可选，必须匹配 `^[a-z][a-z0-9-]{0,31}$` 且不能是 `lead`（根代理保留名）；省略时由宿主分配
`agent-N`。回执的 `name` 取实际激活名，其次请求名，都没有时回退 `session_id`（与回执文案一致）。
文本类参数按配置同口径限长（名称 64、预设 120、路由字段 200、自定义描述/上下文提示与身份文本 2000），超长在触达宿主前报
`SESSION_SPAWN_INVALID_ARGS`。

### 生效 AGENTS 开关

```
显式 false（配置或工具） → false
否则 成功指派档位且该档位 workspaceInstructionsOff === true → false
否则 → true
```

即「不注入」既能由配置/工具显式关闭，也能由档位关闭工作区指令通道间接得到。生效值写进会话登记，
闸门只看登记里的 `injectAgentsMd`。指派成功后若档位摘要读不到（`currentProfileOf` 与
`listProfiles` 都失败/未命中），按 `workspaceInstructionsOff: true` 保守处理：子代理最终不注入
AGENTS.md，避免档位实际关闭工作区指令时闸门漏注册。

## 会话登记 `subagentSessions`

创建时算定的快照按会话 id 登记在状态文件 `subagentSessions` 段（有界映射）：

```ts
interface SubagentSessionRecord {
  configName?: string
  injectAgentsMd: boolean       // 创建时算定的生效开关；false = 闸门剔除工作区指令
  identity: { mode: 'custom' | 'auto' | 'none'; source: 'config' | 'tool' | 'default'; text?: string }
  name?: string                 // 激活返回的实际子代理名（启动成功后回填）
  createdAt: string             // ISO 时间；淘汰顺序与展示都不依赖它以外的字段
}
```

- **有界 500**：`normalizeSubagentSessions` 与 `upsertSubagentSession` 都按 `createdAt` 升序淘汰最旧
  （时间相同保留原顺序），超过 `SUBAGENT_SESSION_LIMIT` 的旧条目被丢弃。读盘与写入都归一化；坏条目
  整条丢弃。
- 写入口只有 `runtime.ts`：`rememberSubagentSession`（创建前写，**同步落盘**）、
  `forgetSubagentSession`（启动失败回滚，失败只记诊断）、`setSubagentSessionName`（回填名称，失败只
  记诊断）、`subagentSessionOf`（读）。这些写操作走 `commit(..., 'none')`：不触发工作组目录刷新与
  `workspaceGroups` 通知。
- 登记**只在创建时写一次**：之后改配置、改档位不会改已创建子代理的登记。恢复旧会话（resume，同 id
  重新 `agent/created`）时按登记重新注册闸门，上下文按登记求值。
- 会话列表 `session_list` 不列子代理；子代理 id 由 `session_spawn` 回执给出，或用
  `session_read` 读取。

## 运行时上下文

两个独立上下文（`ctx.systemPrompt.context`），都是全局动态函数、`interpolate: false`、`required: true`，
按 `context.agent.session.id` 查登记，**非登记会话返回 `''`**（空文本由宿主渲染过滤掉）。order 取宿主
`systemPrompt.getContextOrder('SUBAGENT_DELEGATION')`（读不到时按 120 兜底）后分别 **+1** 与 **+2**，
紧跟宿主子代理委派上下文；宿主的 `subagent:identity` / `subagent:delegation` 保持原样，本插件只做补充。

| 上下文名 | 内容 |
|---|---|
| `workspace-mods:subagent-identity` | 初始身份说明。`custom` 输出登记里创建时复制的文本；`auto` 带描述正文时组装 `你是{name}：{正文}`（正文为空只注名字）、无正文的存量登记按 `renderAutoIdentity(name, configName)` 生成；`none` 返回空串（不注入）。 |
| `workspace-mods:subagent-profile` | 使用说明：子代理名称、具名配置（未用则「未使用」）、生效预设（会话头 `agentPreset`，否则「继承父会话」）、生效模型（`context.modelSelection` 优先、回落 `agent.options`；provider 与 model 都有时写 `provider/model（思考等级：<effort>|模型默认）`，否则「继承父会话」）、AGENTS.md 注入（「注入」/「不注入」）、档位（服务不可用写「档位服务不可用」；`currentProfileOf(sessionId)` 有名称写名称，否则「未指派」）。 |

除上述两个上下文外，`session_spawn` 的工具定义还带一段宿主 `guidance`（段名默认 `tool:session_spawn`，order `TOOL_SUBAGENT`）：正文按顺序拼三段、每段独立容错：可用具名配置目录（`renderSubagentCatalog`：配置名 + 已设置字段一行摘要，路由写 id、描述自定义时把描述原文写进目录（那是给调用方选配置用的），档位能解析到显示名时显名否则显 id）、可用 agent 预设（`agentPresets.list()`，异步预取缓存）与可用会话档位（`listProfiles()` 同步读取，写「id（名称）」）；每次装配按当前目录求值，三段都为空时整段不出现。宿主只在当前作用域能解析到该工具时渲染它（工具被限制/隐藏即不出现）；scc 侧同名 `tool:` 段是配套段，档位关闭工具终态（`OFF`）时一并撤回、`defer` 保留。目录不走 `systemPrompt.context`：运行时上下文在 scc 侧只有按名手动开关、没有工具绑定，工具关掉目录还会注入。

`required: true` 让两者在 `includeRuntimeContext: false` 的预设与压缩后仍保留（与宿主 `subagent:identity`
同口径）。它们不改工具表、不写事件；`none` 不关宿主身份段。

## AGENTS.md 闸门

对**登记且 `injectAgentsMd === false`** 的子代理，本插件在 `agent/created` 时于该 agent 自己的作用域
注册一个 `agent/pre-step` 过滤器：

- 注册形态：`agent.ctx.on('agent/pre-step', listener, { prepend: true })`；`prepend` 让它包住预设阶段
  挂载的注入器（如以 `prepend` 注册的 `time-context`）。**已知局限见下文**。
- 过滤逻辑：先 `await next()`；`payload.signal?.aborted` 中止、`decision.kind === 'reject'`、
  `decision.messages` 不是数组时**原样返回**；否则删掉 `source.kind` 属于
  `agent-instructions` 或 `workspace-sidebar-instructions` 的消息（宿主工作区指令 + 本插件附加目录指令
  两类一起关），其它消息原样保留。全部被过滤时返回新的 `{ ...decision, messages }`，没有可删项时返回
  原 decision。
- 只改**本轮准入消息**：不写状态、不改已落盘的历史，也不改会话头或绑定（被剔掉的消息不会进入本轮
  请求）。
- 生命周期：`agent/disposed` 时释放该会话的闸门；resume（同 id 再次 `agent/created`）时按登记重新
  注册；插件卸载时释放全部闸门。若同一会话已有闸门挂在旧 agent 上，先释放旧的在挂新的。
- `agent.ctx.on` 不可用或注册抛错时记诊断（`subagent gate`），子代理照常运行，只是不拦截。

**已知局限**（设计取舍，不做掩盖）：

1. **后注册的 `prepend: true` 注入器仍可能在外层**：宿主预设插件在 setup 阶段挂载、先于
   `agent/created`；`prepend` 是 unshift，本插件注册晚于预设阶段，因此能包住预设的注入器；
   但若别的插件在本插件之后又 `prepend` 注册，它会包在本闸门外面，其注入的消息不受过滤。需要
   最外层时只能把闸门注册再提前（当前实现只在 `agent/created` 做）。
2. **登记被 500 淘汰后恢复旧会话**：该会话失去闸门、身份说明与使用说明（上下文按登记求值，查不到
   即空串）；旧子代理的后续恢复不会补回。需要长期保留的子代理只能避免登记被挤出（当前无按需保留
   开关）。
3. **创建时算定、不随后改**：创建后修改具名配置的 `injectAgentsMd` 或身份说明不影响已创建的子代理；
   档位关闭工作区指令也只在该档位被成功指派时计入 `injectAgentsMd`。
4. **只按来源 kind 整体剔除**：不区分单个 AGENTS.md 文件，也无法保留同一批消息里的某一段；与宿主
   「工作区指令只能整组关」同口径。

## 与 scc 档位联动（`sessionContextProfiles` 协议 v1）

> 本节是跨插件契约在本地文档的完整副本（同步自根仓 `_docs/` 与 scc 文档）；提供方为
> `dsh-session-context-config`，本插件是可选消费方。

### 提供方（scc）契约

scc 通过 `ctx.provide('sessionContextProfiles', api)` 对外提供协议 v1 服务：

```ts
interface ContextProfileSummary {
  id: string
  name: string
  description: string                // 缺失时为空串
  workspaceInstructionsOff: boolean  // 该档位 channels.workspaceInstructions === 'off'
}
interface SessionContextProfilesApi {
  readonly protocolVersion: 1
  listProfiles(): ContextProfileSummary[]                                  // 按 state.profiles 数组顺序，不含 none
  assign(sessionId: string, profileId: string): Promise<void>              // 写 assignments（LRU 有界 500）并防抖落盘；有 live 非根 Agent 时套用
  release(sessionId: string): void                                         // 清 assignments 并撤销 live 非根 Agent 的运行时套用
  assignmentOf(sessionId: string): string | null                           // 只读 assignments，不回落根 sessions
  currentProfileOf(sessionId: string): ContextProfileSummary | null        // applied > assignments > 根 sessions，跳过空/none/未知档位
}
```

- `assign` 先落盘持久指派，再对 live 子代理 `ensureChannelFilter` + `await applyTo`；`applyTo` 抛错
  **原样抛给调用方且不回滚**指派。空参数抛 `SESSION_CONTEXT_INVALID_ARGS`，未知档位或 `none` 抛
  `SESSION_CONTEXT_UNKNOWN_PROFILE`。LRU 淘汰等价 release（被挤掉的 live 子代理撤销运行时套用）。
- `release` 只撤 live 非根 Agent 的运行时套用，不动根会话。
- 持久指派只在 `release()` 或 LRU 淘汰时清除；`agent/disposed` 只释放运行时，同 id resume 时
  `agent/created` 重新套用。
- scc 状态 `version: 5`，新增 `assignments`（sessionId → profileId，有界 500，读入丢弃空键/空值/`none`/
  未知档位）；`sessions` 仍是根会话记录，二者不互替。
- 显式指派的子代理按该档位套用**工具表、人设、段/上下文开关、通道过滤与附加规则**；未指派子代理维持
  原状（附加规则沿 `parentSession` 跟随所属根会话，解析不到时回落顶层 `baseline`）。仍是根专属：工作区
  默认档位、fork 认亲、根面板 `live` 列表、输出截断自动续轮；`POST /session-context-config/api/session`
  遇到 live 非根子代理会话返回 400 `{ ok: false, error: '子代理会话的档位由显式指派决定，不能直接切换' }`，
  不写 `sessions`/工作区默认档位。
- scc 卸载后服务消失，本插件其余功能照常；已派生子会话除 scc 运行时套用随其卸载释放外不受影响。

### 本插件的消费方式

- **可选服务**：不写进静态 `inject`，执行期 `ctx.get('sessionContextProfiles')`；校验对象、
  `protocolVersion === 1` 且 `listProfiles` / `assign` / `release` / `currentProfileOf` / `assignmentOf`
  五个方法都是函数。缺失、版本不匹配、缺方法都不抛错，只降级。
- **候选优先级**：显式候选取 `contextProfile ?? context_profile`（配置优先）；没有显式候选且服务可用
  时回退父会话当前档位（`currentProfileOf(parentSessionId)`）。没有候选就不指派。
- **指派时机**：在生成 `childId` 之后、`rememberSubagentSession` 与 `startActivation` **之前**调
  `assign(childId, profileId)`。子代理的 `agent/created` 在启动时触发，scc 按 `assignments` 命中即可
  为它套用档位并注册通道过滤器（此时不依赖本插件再做什么）。指派成功后读摘要（优先
  `currentProfileOf(childId)`，其次 `listProfiles()`，最后退回候选摘要/id），用来算 `workspaceInstructionsOff`
  与回执里的 `context_profile` 名称；摘要读取失败不回滚已成功的指派。
- **降级**：显式档位在服务不可用/版本不匹配时进 `ignored`（`reason` 写原因）；指派抛错时进 `ignored`
  （`reason` 取 `error.message`，空消息退回 `error.code` 再退回兜底文本）并继续创建；父会话回退的指派
  失败不写 `ignored`。启动失败时 `release(childId)`（见「失败回滚」）。
- **配置页选项**：`subagentOptions.profiles` 由 `collectProfiles` 采集——服务存在、`protocolVersion === 1`
  且 `listProfiles` 可调才 `available: true`；`items` 只映射 `id`/`name`/`description`，跳过 `id === 'none'`
  的条目；不可用时 `reason` 写明「档位服务不可用」「档位服务协议版本不匹配（需要 1，实际 X）」
  「档位服务缺少 listProfiles」「档位列表读取失败：…」，并在 `protocolVersion` 是数字时带出版本。
  页面的 `profilesUnavailableReason` 再兜底补「协议版本不匹配」提示。
- **运行时上下文**：`workspace-mods:subagent-profile` 用同一服务 `protocolVersion === 1` +
  `currentProfileOf(sessionId)` 查询并展示当前档位名；不可用写「档位服务不可用」，未指派写「未指派」。
- **卸载**：scc 被卸载后，服务从 `ctx.get` 变 `undefined`，后续创建按降级处理；已有子代理的档位
  运行时随 scc 自身卸载释放。

## 配置页「子代理」页签

「工作台配置」是独立全页配置页（`sidebar.panellist` 入口 + `main` keyed 页面，详见
[display-config.md](display-config.md)）。「子代理」页签内容：

- **默认描述信息**卡片：`未配置描述信息时的默认行为`（`data-field="subagents.identityFallback"`），
  选项「默认生成描述」= `auto`、「不生成描述」= `none`；说明里写明具名子代理的「描述信息」选
  「跟随默认」时使用这里的设置，上下文提示选「使用描述信息」时注入也按同一设置渲染。
- **具名子代理**卡片：空列表显示「还没有具名子代理。点「添加子代理」新建一个。」；每条是一块编辑区
  （`data-subagent-index`），字段：
  - 布局自上而下：名称、描述信息与上下文提示是「标签在左、控件在右」的行内布局（两行各自选
    「自定义」时文本框出现在其控件列的下一行），其余字段用紧凑网格；阅读顺序为名称、描述信息、
    上下文提示、模型路由、
    agent 预设、注入 AGENTS.md、档位；
  - 名称（`data-field="subagents.item.<i>.name"`，占位 `1–64 个字符，名称唯一`）；
  - 描述信息（给调用方看，`subagents.item.<i>.descriptionMode`：跟随默认 / 自定义 / 默认生成 / 不携带；
    选「自定义」时文本框 `subagents.item.<i>.descriptionText` 落在控件列下一行）；
  - 上下文提示（注入给子代理，`subagents.item.<i>.contextPromptMode`：未配置 = 使用描述信息 / 不注入 /
    自定义；选「自定义」时文本框 `subagents.item.<i>.contextPromptText` 同样落在控件列下一行）；
    两行模式说明都随选中项显示在下拉右侧（option 带同文 `title`），不单列提示段；名称输入框与两个
    下拉同宽（320px），文本域占满控件列；
  - 模型路由：提供方（`subagents.item.<i>.provider`，空值 = 未配置（继承父会话））、模型
    （`subagents.item.<i>.model`）、思考等级（`subagents.item.<i>.reasoningEffort`，空值 = 模型默认（不指定））；
    切换提供方/模型时按目录联动，不在目录里的当前值合成「（当前值）」选项保留，不静默丢值；
  - agent 预设（`subagents.item.<i>.preset`；空值 = 继承父会话）；
  - 注入 AGENTS.md（`subagents.item.<i>.injectAgentsMd`；未配置（默认注入）/ 注入 / 不注入）；
  - 档位（`subagents.item.<i>.contextProfile`；空值 = 未配置（不指派档位））；
  - 每条右上「删除」按钮（`data-action="remove-subagent"`、`data-index="<i>"`）；卡片底部「添加子代理」。
    每条默认折叠：点标题或标题行右侧「编辑」展开、点「收起」折叠（`aria-expanded` 同步），只有本次
    新建（基线里无同名条目）的条目默认展开；折叠只隐藏字段区，草稿保留。
- **选项不可用降级**：预设不可用禁用预设下拉、模型目录不可用禁用提供方/模型/思考等级、档位不可用禁用
  档位下拉，并在对应字段下以 `data-reason="presets" | "models" | "profiles"` 显示「不可用：<原因>」；
  其余字段仍可编辑与保存。选项来自快照 `subagentOptions`（见下节），不缓存在客户端。
- **保存与草稿**：与其他页签一致——只改本地草稿，`保存` 只提交当前页签动作 `{ action: 'subagents',
  subagents: <严格校验后配置> }`；`还原` 回到基线；未保存时页签圆点与「有未保存的改动」状态行；保存
  失败保留草稿并显示 Host 原文。客户端先调 `validateSubagentsForSave` 拦下非法输入（不产生请求），
  错误写在本页签状态行。
- 子代理草稿的脏判定按归一化后的值比较（文本去首尾空白、下拉值按原始值、`custom` 之外忽略
  `descriptionText` / `contextPromptText`），所以「改过又还原」能判回干净。保存期间该页签又被改过时保留更新的草稿。

### 快照 `subagentOptions`

```ts
interface SubagentOptions {
  presets:  { available: boolean; reason?: string; items: { id: string; name?: string; description?: string }[] }
  models:   { available: boolean; reason?: string;
              items: { provider: string; providerName?: string;
                       models: { id: string; name?: string; description?: string;
                                 efforts: { id: string; name?: string; description?: string; default?: boolean }[] }[] }[] }
  profiles: { available: boolean; reason?: string; protocolVersion?: number;
              items: { id: string; name: string; description?: string }[] }
}
```

- 三类各自独立容错：某一类缺失/读失败只让该类 `available: false` 并带 `reason`，不拖垮其余两类，
  也不影响配置读取/保存；客户端 `normalizeSubagentOptions` 把旧 Host 缺字段/坏值一律回落
  `available: false`（缺字段时无 `reason`，页面用兜底原因：预设「当前宿主未提供 agent 预设目录」、
  模型「当前宿主未提供模型目录」、档位「档位服务不可用（未安装「上下文档位」插件或尚未启动）」）。
  `EMPTY_SUBAGENT_OPTIONS` 是同结构的空选项常量。
- 预设：`agentPresets.list()`，跳过带 `broken` 的条目，按 `order` 升序（无 order 排最后、同序保持原序）；
  服务缺失 `agent 预设服务不可用`、读取失败 `agent 预设目录读取失败：…`。
- 模型：`llm.listProviders()` → 每个 provider `llm.listModels(provider)` → `llm.resolveModelInfo(provider, model)`
  取 `reasoning.efforts`（带 `defaultEffort` 的标 `default`）；单个 provider 失败跳过、全部失败才
  `available: false`（`模型目录读取失败：…`）；单个模型的思考等级读失败仍保留模型（efforts 为空 = 模型
  默认档）；`llm` 缺失 `LLM 模型目录服务不可用`。不强制 `subagentModelSelection` 白名单（见上）。
- 档位：见「与 scc 档位联动」；`available: true` 时带 `protocolVersion: 1`。

## 状态数据（v4）

本插件状态文件 `$DSH_HOME/workspace-mods.json`（未设置 `DSH_HOME` 时为 `~/.dsh/workspace-mods.json`），
`version: 4`。子代理相关两段：

```jsonc
{
  "version": 4,
  "profiles": [], "sessions": {}, "worktrees": {}, "display": {}, "messaging": {}, "worktree": {},
  "subagents": {
    "identityFallback": "auto",
    "items": [
      {
        "name": "reviewer",
        "preset": "lean",
        "route": { "provider": "deepseek", "model": "deepseek-chat", "reasoningEffort": "high" },
        "injectAgentsMd": false,
        "contextProfile": "lean",
        "identity": { "mode": "custom", "text": "你是代码评审子代理，只读审查并回报问题。" }
      }
    ]
  },
  "subagentSessions": {
    "<sessionId>": {
      "configName": "reviewer",
      "injectAgentsMd": false,
      "identity": { "mode": "custom", "source": "config", "text": "你是代码评审子代理，只读审查并回报问题。" },
      "name": "reviewer-1",
      "createdAt": "2026-01-01T00:00:00.000Z"
    }
  }
}
```

- 旧状态（v1–v3）缺 `subagents` / `subagentSessions` 时读入补默认空段，不改任何既有值；读入接受
  v1–v4，输出恒为 v4。
- 首次加载若新文件不存在而旧 `workspace-sidebar.json` 存在：读入归一化（v1–v4）后写
  `workspace-mods.json`，并把旧文件改名 `workspace-sidebar.json.migrated`（保留作回滚备份）。旧文件
  损坏时记诊断并回落默认，不覆盖新文件。
- 会话登记的 `source` 标明身份说明来源：`config`（具名配置）/ `tool`（工具 `identity` 或
  `identity_mode`）/ `default`（`identityFallback`）。

## 已知限制

- **`injectAgentsMd: false` 的闸门局限**：后注册的 `prepend: true` 注入器仍可能在本闸门外层（见
  「AGENTS.md 闸门」）；登记被 500 淘汰后恢复的旧会话失去闸门、身份与使用说明。
- **配置只在创建时取值**：改具名配置不影响已创建子代理的登记、身份说明与闸门开关。
- **`session_spawn` 固定本地 spawn 后端**，不接外部后端；不 await 子代理结果，完成通知自动回父会话。
- **档位服务降级**：scc 未安装、版本不匹配、档位被删或指派失败时创建仍成功，档位项进 `ignored`；
  档位 `workspaceInstructionsOff` 只在指派成功时影响 `injectAgentsMd`。
- **`session_read` 读到的 `user` 条目是会话记录里的原始准入消息**：可能包含运行时上下文、技能目录、
  工作区指令、时间采样、`session_send` 的来源头等注入消息，不区分「人类输入」与「注入」；正文模式
  工具结果并入助手工具调用行、不单独成条，完整模式单独成条；两者都受单条 8000 字与总量 50000 字上限
  截断（超限置 `truncated: true`）。
- **子代理不在 `session_list` 里**：子代理 id 由 `session_spawn` 回执给出；`session_list` 只列主会话、
  默认不含子代理与已归档会话。
- **模型/预设目录不可用时的降级**：配置页对应下拉禁用并显示原因，已有配置值仍保留（合成「（当前值）」），
  保存不因选项不可用而失败；创建时由能力预检/宿主 `startActivation` 验证实际值。
- **`name` 规则**：`1–32` 位小写字母、数字或连字符，以字母开头，不能是 `lead`；省略时宿主分配 `agent-N`。
- **`identity` 文本**：去空白后 1–2000 字符；与 `identity_mode` 互斥。`identity` 传空白文本直接报
  `SESSION_SPAWN_INVALID_ARGS`，不静默当省略。
- **scc 侧仍是根专属的行为**：工作区默认档位、fork 认亲、根面板 `live` 列表、自动续轮、面板直接切
  live 子代理档位（被拒绝）。
- **单测与真机**：单测与离线接线只证明模块求值、注册与调用面；真机渲染/拦截/档位套用以实测为准。

## 真机核对锚点

以下锚点均可在代码中 grep 到（未列出的真机结果一律「待真机核对」）：

| 核对项 | 锚点 | 期望（待真机核对） |
|---|---|---|
| 配置页入口 | `sidebar.panellist` 的 id `workspace-mods`、label「工作台配置」；`main` 的 key `workspace-mods` | 侧栏全局面板列表出现「工作台配置」，点击进入配置页 |
| 页面根与页签 | `data-config-page="workspace-mods"`；页签 `data-tab="display|messaging|worktree|subagents|workgroups"`、`data-dirty`；面板 id `workspace-mods-panel-<tab>` | 各页签可切换；带草稿页签未保存时出现圆点，工作组页签无圆点 |
| 子代理字段 | `data-field="subagents.identityFallback"`、`data-field="subagents.item.<i>.*"`、`data-action="remove-subagent"`、`data-subagent-index`、`data-reason="presets|models|profiles"` | 增删改具名配置；选项不可用时对应下拉禁用并显示原因 |
| 保存/还原/重新读取 | 状态行 `data-kind`、`role="status"|"alert"`；页脚按钮文本「重新读取」；按钮「保存」「还原」 | 保存只提交当前页签；还原回基线；重新读取丢弃带草稿页签的草稿 |
| 注册闸门 | `workspace-mods:subagent-identity`、`workspace-mods:subagent-profile`；`agent/pre-step` 上 `{ prepend: true }` 注册的过滤器；`workspace-sidebar-instructions`、`agent-instructions` | 登记且 `injectAgentsMd === false` 的子代理本轮请求里不含两类工作区指令；`injectAgentsMd !== false` 的照常包含 |
| 注入身份 | 自定义描述/上下文提示输出原文；使用描述信息时组装 `你是{name}：{正文}`（正文为空只注名字）；无正文的存量 `auto` 走 `你的身份说明：` 模板；`子代理运行信息（由 workspace-mods 在创建时登记）：` | 登记子代理的请求里出现对应的注入身份与使用说明；非登记会话没有 |
| 档位联动 | 快照 `subagentOptions.profiles`、`protocolVersion: 1`；回执 `effective.context_profile`、`ignored[].field === 'context_profile'` | 配置页档位下拉列出 scc 档位；创建时显式档位被指派；scc 卸载后下拉禁用并显示原因、创建仍成功 |
| 状态文件 | `$DSH_HOME/workspace-mods.json` 的 `version: 4`、`subagents`、`subagentSessions`；旧文件改名 `workspace-sidebar.json.migrated` | 旧配置首次启动自动迁移；新配置写新文件 |
| 工具 | `session_spawn`、`session_read`；`subagents` 快照段与 `POST action: "subagents"` | 工具出现在工具表；配置保存 400/200 行为与单测一致 |

真机操作步骤（由用户执行）：先 `pnpm build`，Host 改动按 `plugin_manager` 的 `set_plugin` 对
`include:workspace-mods`（与 `include:session-context-config`）关→开，`application: applied` 为准，
**不刷新页面**。步骤建议：

1. 侧栏打开「工作台配置」→ 逐个页签切一遍，确认各页签可切换且字段齐全（工作组页签只有打开对话框的按钮）；
   已保存的子代理条目默认折叠，点「编辑」展开；改一个值保存后确认侧栏/工具行为变化；
   制造两个页签的脏草稿后点「重新读取」，确认都被丢弃。
2. 在「子代理」页签建一条具名配置（如 `reviewer`，`injectAgentsMd` 设「不注入」，描述信息设「自定义」），
   保存；再建一条不设 `injectAgentsMd` 的配置。
3. 在某个会话里让模型调用 `session_spawn`（`config: "reviewer"`，`prompt` 给它一个只读任务），
   确认回执含 `session_id`、`effective`、`ignored`；用回执的 `session_id` 调 `session_read` 查看进展；
   子代理完成后父会话应自动收到完成通知。
4. 验证闸门：子代理的请求/会话记录里不含 `agent-instructions` 与 `workspace-sidebar-instructions` 两类
   来源的 user 消息，而另一条未关闭注入的子代理照常有；父会话不受影响。
5. 若装了 scc：给 `reviewer` 选一个档位（例如关闭工作区指令的档位），保存并用它创建子代理，确认回执
   `effective.context_profile` 与 `agents_md_injected` 符合预期；卸载/停用 scc 后再建一个带 `config`
   的具名配置（配置里有 `contextProfile`）或传 `context_profile`，确认 `ignored` 里出现原因且创建成功。
6. 重启桌面后配置仍在（`workspace-mods.json`）；旧 `workspace-sidebar.json` 首次启动后应变成
   `workspace-sidebar.json.migrated`。

## 验证

- 单测（直读 `src`，无需先 build）：`tests/subagent-config.test.mjs`（归一化/校验/身份模板/登记/
  选项）、`tests/subagent-options.test.mjs`（三类选项与降级）、`tests/subagent-context.test.mjs`（闸门
  过滤与上下文文本）、`tests/subagent-create.test.mjs`（参数/覆盖/预检/档位/回滚/回执）、
  `tests/subagent-routes.test.mjs`（快照与 `subagents` 动作）、`tests/runtime-subagents.test.mjs`
  （`saveSubagents`、登记落盘与有界、v4 归一化）、`tests/subagent-integration.test.mjs`（上下文与闸门
  接线、会话工具经 Host 注册并可执行）、`tests/session-read.test.mjs`（读取/等待/截断）、
  `tests/config-page-model.test.mjs`（子代理草稿/脏判定/保存输入/状态机）。
- 构建与门禁：`pnpm build` → `pnpm run typecheck` → `pnpm test`（默认门禁层，含 `scripts/harness.mjs`；本模块测试跑 `pnpm run test:subagent`，全量跑 `pnpm run test:all`）；产物断言
  在 `tests/client-artifact.test.mjs`（`ConfigPage.module.css` 在 `CSS_SHEET_ORDER`、`configPage*` 类名、
  `subagents.item.` 等字段锚点、旧配置槽与旧路由不再出现）。
- scc 侧回归（提供方）：`tests/profiles-service.test.mjs`、`tests/routes.test.mjs`、
  `tests/baseline-runtime.test.mjs`、`tests/auto-continue.test.mjs`（以 scc 仓库为准）。
