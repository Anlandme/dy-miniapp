'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { buildTrendSheetChart, drawTrendSheetChunk } = require('../miniprogram/utils/trendSheetChart')

function points(values) {
  return values.map((probability, hour) => ({ dataDate: '2099-01-01', hour, probability,
    hourLabel: `${String(hour).padStart(2, '0')}:00`, dateLabel: '1月1日', shortDateLabel: '1/1', showDateLabel: hour === 0 }))
}

test('曲线按小时分块高清绘制，缺失时刻断线，孤立数据保留标记', () => {
  const model = buildTrendSheetChart(points([20, 50, null, 80]))
  const calls = { curves: 0, dots: 0 }
  const ctx = new Proxy({}, { get(target, key) {
    if (key === 'bezierCurveTo') return () => { calls.curves++ }
    if (key === 'arc') return () => { calls.dots++ }
    if (key === 'createLinearGradient') return () => ({ addColorStop() {} })
    return target[key] ?? (() => {})
  } })
  const canvas = { getContext: () => ctx }
  drawTrendSheetChunk(canvas, model, model.chunks[0], 3)
  assert.equal(canvas.width, 4 * 36 * 2)
  assert.equal(canvas.height, 320)
  assert.equal(calls.curves, 2, '仅第一对连续点各绘制一次填充与曲线')
  assert.equal(calls.dots, 2, '选中点和缺测之后孤立的点都可见')
  assert.equal(model.view.bestProbability, 80)
  assert.equal(model.view.selectedProbability, 20)
})
