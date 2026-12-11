// 「带筛选的下拉」的纯函数：关键词筛选、高亮走位、浮层定位。
//
// 组件（`FilterSelect.tsx`）只做渲染与事件，判定都在这里，便于直接单测（node 的类型
// 擦除不支持 .tsx，纯逻辑与渲染分开是前提）。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CARD_GAP, CARD_MARGIN, CARD_MAX_HEIGHT, CARD_MIN_HEIGHT, CARD_MIN_WIDTH,
  edgeActiveIndex, filterSelectIndexOf, filterSelectOptions, initialActiveIndex,
  placeFilterCard, samePlacement, stepActiveIndex,
} from '../src/client/ui/filter-select.ts'

const options = [
  { value: 'D:/a', label: 'a', title: 'D:/a' },
  { value: 'D:/b', label: 'b', title: 'D:/b' },
  { value: 'D:/c（不在工作区列表中）', label: 'c（不在工作区列表中）', title: 'D:/c', disabled: true },
]

test('filterSelectOptions 空查询不筛，保持顺序', () => {
  assert.deepEqual(filterSelectOptions(options, '   ').map(item => item.value), ['D:/a', 'D:/b', 'D:/c（不在工作区列表中）'])
})

test('filterSelectOptions 大小写不敏感，且命中 title（长路径里任意一段）', () => {
  assert.deepEqual(filterSelectOptions(options, 'D:/B').map(item => item.value), ['D:/b'])
  assert.deepEqual(filterSelectOptions(options, 'd:/c').map(item => item.value), ['D:/c（不在工作区列表中）'])
})

test('filterSelectOptions 多个关键词之间是 AND', () => {
  assert.deepEqual(filterSelectOptions(options, 'D:/ nothere').map(item => item.value), [])
  assert.deepEqual(filterSelectOptions(options, '不在 列表').map(item => item.value), ['D:/c（不在工作区列表中）'])
})

test('filterSelectOptions 不命中时返回空表', () => {
  assert.deepEqual(filterSelectOptions(options, 'zzz'), [])
})

test('filterSelectIndexOf 空值与非表内值都是 -1', () => {
  assert.equal(filterSelectIndexOf(options, 'D:/a'), 0)
  assert.equal(filterSelectIndexOf(options, ''), -1)
  assert.equal(filterSelectIndexOf(options, 'D:/x'), -1)
})

test('stepActiveIndex 跳过不可选行并环绕', () => {
  const rows = [
    { value: '1', label: '1' },
    { value: '2', label: '2', disabled: true },
    { value: '3', label: '3' },
  ]
  assert.equal(stepActiveIndex(rows, -1, 1), 0, '没有高亮时向下进入第一行')
  assert.equal(stepActiveIndex(rows, -1, -1), 2, '没有高亮时向上从末尾进入')
  assert.equal(stepActiveIndex(rows, 0, 1), 2, '跳过中间的不可选行')
  assert.equal(stepActiveIndex(rows, 2, 1), 0, '到底后环绕')
  assert.equal(stepActiveIndex(rows, 0, -1), 2, '到顶后环绕')
  assert.equal(stepActiveIndex([{ value: 'x', label: 'x', disabled: true }], -1, 1), -1, '全是不可选行时没有落点')
  assert.equal(stepActiveIndex([], -1, 1), -1, '空表没有落点')
})

test('edgeActiveIndex 取第一个/最后一个可选行', () => {
  const rows = [
    { value: '1', label: '1', disabled: true },
    { value: '2', label: '2' },
    { value: '3', label: '3' },
    { value: '4', label: '4', disabled: true },
  ]
  assert.equal(edgeActiveIndex(rows, 'first'), 1)
  assert.equal(edgeActiveIndex(rows, 'last'), 2)
  assert.equal(edgeActiveIndex([{ value: 'x', label: 'x', disabled: true }], 'first'), -1)
})

test('initialActiveIndex 优先当前值那一行', () => {
  assert.equal(initialActiveIndex(options, 'D:/b'), 1)
  assert.equal(initialActiveIndex(options, 'D:/c（不在工作区列表中）'), 0, '当前值不可选时退回第一行可选行')
  assert.equal(initialActiveIndex(options, ''), 0)
})

test('placeFilterCard 下方放得下就在下方，左边界夹在视口里', () => {
  const placement = placeFilterCard(
    { left: 300, top: 200, bottom: 232, width: 180 },
    { width: 1200, height: 900 },
  )
  assert.equal(placement.top, 232 + CARD_GAP)
  assert.equal(placement.bottom, null)
  assert.equal(placement.left, 300)
  assert.equal(placement.width, CARD_MIN_WIDTH, '窄触发器不把卡片压到 216px 以下')
  assert.equal(placement.maxHeight, CARD_MAX_HEIGHT)
})

test('placeFilterCard 贴右边缘时向左收，卡片不越过视口右缘', () => {
  const viewport = { width: 1200, height: 800 }
  const placement = placeFilterCard(
    { left: 1150, top: 100, bottom: 130, width: 400 },
    viewport,
  )
  assert.equal(placement.width, 400, '卡片跟着触发器宽度，不会被拉到可用宽度')
  assert.equal(placement.left, viewport.width - CARD_MARGIN - 400)
  // 触发器比可用宽度还宽时（跨屏窗口）才收缩到可用宽度。
  assert.equal(placeFilterCard({ left: 0, top: 0, bottom: 30, width: 2000 }, viewport).width, viewport.width - CARD_MARGIN * 2)
})

test('placeFilterCard 下方不够就翻到上方，并按上沿定位（卡片向上长）', () => {
  const placement = placeFilterCard(
    { left: 100, top: 700, bottom: 740, width: 200 },
    { width: 1000, height: 800 },
  )
  assert.equal(placement.top, null)
  assert.equal(placement.bottom, 800 - 700 + CARD_GAP)
  assert.equal(placement.maxHeight, Math.min(CARD_MAX_HEIGHT, 700 - CARD_GAP - CARD_MARGIN))
})

test('placeFilterCard 上下都挤时留在下方，并把顶边夹进视口', () => {
  // 视口极矮：下方不足 CARD_MIN_HEIGHT、上方也不比下方宽裕 → 不翻。
  const placement = placeFilterCard(
    { left: 0, top: 10, bottom: 40, width: 200 },
    { width: 800, height: 120 },
  )
  assert.equal(placement.bottom, null)
  assert.equal(placement.maxHeight, CARD_MIN_HEIGHT)
  const viewport = { width: 800, height: 120 }
  assert.equal(placement.top, Math.min(40 + CARD_GAP, viewport.height - CARD_MARGIN - CARD_MIN_HEIGHT))
})

test('samePlacement 只认完全相同的坐标与尺寸', () => {
  const base = { left: 1, top: 2, bottom: null, width: 3, maxHeight: 4 }
  assert.equal(samePlacement(base, { ...base }), true)
  assert.equal(samePlacement(base, { ...base, top: 9 }), false)
  assert.equal(samePlacement(null, base), false, '还没有定位时不算相同，必须先落一次')
})
