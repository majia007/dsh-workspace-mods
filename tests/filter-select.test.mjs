// 带筛选下拉的纯逻辑：多词 AND 过滤、跳过不可选行并环绕走位、视口翻转与边界夹紧。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CARD_GAP, CARD_MARGIN, CARD_MAX_HEIGHT, CARD_MIN_HEIGHT, CARD_MIN_WIDTH,
  filterSelectOptions, placeFilterCard, stepActiveIndex,
} from '../src/client/ui/filter-select.ts'

const options = [
  { value: 'D:/a', label: 'a', title: 'D:/a' },
  { value: 'D:/b', label: 'b', title: 'D:/b' },
  { value: 'D:/c（不在工作区列表中）', label: 'c（不在工作区列表中）', title: 'D:/c', disabled: true },
]

test('filterSelectOptions：空查询保序、大小写不敏感命中 title、多词 AND', () => {
  assert.deepEqual(filterSelectOptions(options, '   ').map(item => item.value), options.map(o => o.value))
  assert.deepEqual(filterSelectOptions(options, 'D:/B').map(item => item.value), ['D:/b'])
  assert.deepEqual(filterSelectOptions(options, 'D:/ nothere'), [])
  assert.deepEqual(filterSelectOptions(options, '不在 列表').map(item => item.value), ['D:/c（不在工作区列表中）'])
})

test('stepActiveIndex：跳过不可选行并环绕，全不可选或空表返回 -1', () => {
  const rows = [
    { value: '1', label: '1' },
    { value: '2', label: '2', disabled: true },
    { value: '3', label: '3' },
  ]
  assert.equal(stepActiveIndex(rows, -1, 1), 0)
  assert.equal(stepActiveIndex(rows, -1, -1), 2)
  assert.equal(stepActiveIndex(rows, 0, 1), 2)
  assert.equal(stepActiveIndex(rows, 2, 1), 0)
  assert.equal(stepActiveIndex(rows, 0, -1), 2)
  assert.equal(stepActiveIndex([{ value: 'x', label: 'x', disabled: true }], -1, 1), -1)
  assert.equal(stepActiveIndex([], -1, 1), -1)
})

test('placeFilterCard：默认下方展开并保最小宽，贴右缘左收不越界', () => {
  const normal = placeFilterCard({ left: 300, top: 200, bottom: 232, width: 180 }, { width: 1200, height: 900 })
  assert.equal(normal.top, 232 + CARD_GAP)
  assert.equal(normal.bottom, null)
  assert.equal(normal.width, CARD_MIN_WIDTH)
  assert.equal(normal.maxHeight, CARD_MAX_HEIGHT)

  const viewport = { width: 1200, height: 800 }
  const rightEdge = placeFilterCard({ left: 1150, top: 100, bottom: 130, width: 400 }, viewport)
  assert.equal(rightEdge.width, 400)
  assert.equal(rightEdge.left, viewport.width - CARD_MARGIN - 400)
  assert.equal(placeFilterCard({ left: 0, top: 0, bottom: 30, width: 2000 }, viewport).width, viewport.width - CARD_MARGIN * 2)
})

test('placeFilterCard：下方不够翻转上方，上下都挤时留下方并夹紧顶边', () => {
  const flipped = placeFilterCard({ left: 100, top: 700, bottom: 740, width: 200 }, { width: 1000, height: 800 })
  assert.equal(flipped.top, null)
  assert.equal(flipped.bottom, 800 - 700 + CARD_GAP)
  assert.equal(flipped.maxHeight, Math.min(CARD_MAX_HEIGHT, 700 - CARD_GAP - CARD_MARGIN))

  const crampedViewport = { width: 800, height: 120 }
  const cramped = placeFilterCard({ left: 0, top: 10, bottom: 40, width: 200 }, crampedViewport)
  assert.equal(cramped.bottom, null)
  assert.equal(cramped.maxHeight, CARD_MIN_HEIGHT)
  assert.equal(cramped.top, Math.min(40 + CARD_GAP, crampedViewport.height - CARD_MARGIN - CARD_MIN_HEIGHT))
})
