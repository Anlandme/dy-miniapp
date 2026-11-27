'use strict'

/**
 * @file observationPointParser 观测点 Markdown 解析器
 * @module yunhaiPointManager/observationPointParser
 * @description
 * 把维护者书写的 Markdown 表格解析为结构化观测点对象，被 yunhaiPointManager/index.js 调用。
 *
 * 维护源表头固定为 SOURCE_FIELDS（地点 / 海拔 / 省 / 市 / 区/县 /
 * WGS84 纬经度 / GCJ-02 纬经度 / 特色描述）。解析时严格校验表头与每行字段数、
 * 海拔范围（可留空；有值时 -500~9000）、坐标范围（纬度 ±90，经度 ±180），并用 名称+行政区划+坐标
 * 做 md5 主键，避免重复维护同一观测点。
 *
 * toObservationPoint 把数据库记录或 Markdown 解析结果裁剪为对外的观测点结构，
 * 同时保留 WGS84（用于直线距离）与 GCJ-02（用于前端地图展示）两套坐标。
 */

const crypto = require('crypto')

// 已上线地点更正名称、行政区或坐标时，保留既有 ID 以延续查看次数和预测缓存身份。
// 键只使用在当前清单中唯一的地点、省、市；新增同名点前需显式消歧。
const preservedDocumentIds = Object.freeze({
  '大地基乡|云南省|楚雄彝族自治州': 'obs_8b5609cdbf7b5ef7',
  '木梨硔村|安徽省|黄山市': 'obs_b1b381e0f9e4e4d9',
  '九华山（十王峰）|安徽省|池州市': 'obs_6d3f9a81aa1998dc',
  '明梅顶（大明山）|广西壮族自治区|贺州市': 'obs_d56aeae8fa77f3a7',
  '姑婆山（天堂顶）|广西壮族自治区|贺州市': 'obs_19bfbeee9bd563eb',
  '大芹山|福建省|漳州市': 'obs_433bcc6a35b3030b',
  '老王山|贵州省|六盘水市': 'obs_7f74172515662ad5',
  '筑峰顶（双溪草山）|江西省|赣州市/吉安市': 'obs_669e9e5ddbb9586e',
  '始祖山山顶轩辕阁|河南省|郑州市': 'obs_970b29fe145326a1',
  '牵牛岗|浙江省|杭州市': 'obs_db4b41d5f8247f55',
  '饭甑尖|安徽省|宣城市': 'obs_44298d4dba2946b6',
  '汉中龙头山旅游度假区|陕西省|汉中市': 'obs_b8af31674b8dd32a',
  '太子尖|浙江省|杭州市': 'obs_bc3e8c1534470cd2',
  '妙峰山（主峰）|北京市|北京市': 'obs_52a9195edaac5e9f',
  '石镬坳|广东省|茂名市': 'obs_517627edac0216f0',
  '信宜石镬坳|广东省|茂名市': 'obs_dd6184d03f475bed',
  '武功山金顶（白鹤峰）|江西省|萍乡市': 'obs_93d46df35c4c485b'
})

/**
 * 维护源 Markdown 表头字段名（顺序固定）。
 * 任何表头顺序/字段名变更都会让 parseMarkdownPoints 直接抛错，强制维护者感知。
 */
const SOURCE_FIELDS = Object.freeze([
  '地点',
  '海拔',
  '省',
  '市',
  '区/县',
  'WGS84纬度',
  'WGS84经度',
  'GCJ-02纬度',
  'GCJ-02经度',
  '特色描述'
])

/**
 * 把单行 Markdown 表格按 "|" 拆分为单元格并去首尾空白与首尾空 pipe。
 * @param {string} line - 原始行
 * @returns {string[]} 单元格数组
 */
const splitMarkdownRow = (line) => line
  .replace(/^\s*\|/, '')
  .replace(/\|\s*$/, '')
  .split('|')
  .map(cell => cell.trim())

/**
 * 判断是否为 Markdown 表格分隔行（如 "|---|---|"）。
 * @param {string[]} cells - 拆分后的单元格
 * @returns {boolean}
 */
const isSeparatorRow = cells => cells.every(cell => /^:?-{3,}:?$/.test(cell))

/**
 * 解析形如 "30°N 102°E" 的度分符号坐标为数值。
 * 同时校验纬度 ≤ 90、经度 ≤ 180，S/W 方向自动取负数。
 * @param {string} coordinateText - 原始坐标文本
 * @returns {{latitude: number, longitude: number}|null} 无法解析或越界时返回 null
 */
const parseCoordinate = (coordinateText) => {
  const matches = String(coordinateText || '').match(/(-?\d+(?:\.\d+)?)\s*°?\s*([NSEW])/gi)
  if (!matches || matches.length !== 2) return null

  const values = matches.map((value) => {
    const match = value.match(/(-?\d+(?:\.\d+)?)\s*°?\s*([NSEW])/i)
    let number = Number(match[1])
    const direction = match[2].toUpperCase()
    // S/W 方向坐标取负数，便于后续直接参与距离计算。
    if (direction === 'S' || direction === 'W') number = -Math.abs(number)
    return { number, direction }
  })
  const latitudeValue = values.find(value => value.direction === 'N' || value.direction === 'S')
  const longitudeValue = values.find(value => value.direction === 'E' || value.direction === 'W')
  if (!latitudeValue || !longitudeValue) return null
  if (Math.abs(latitudeValue.number) > 90 || Math.abs(longitudeValue.number) > 180) return null

  return {
    latitude: latitudeValue.number,
    longitude: longitudeValue.number
  }
}

/**
 * 把纯数字坐标文本（如 "30.5"）解析为数值，按纬度/经度做范围校验。
 * @param {*} value - 原始数值或字符串
 * @param {'latitude'|'longitude'} type - 坐标类型
 * @returns {number|null} 无效或越界时返回 null
 */
const parseCoordinateNumber = (value, type) => {
  const number = Number(value)
  const limit = type === 'latitude' ? 90 : 180
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null
}

const isMissingAltitude = value => value == null || (typeof value === 'string' && value.trim() === '')

/**
 * 解析海拔数值，合法范围 -500~9000 米（覆盖死海到珠峰）；缺失值返回 null。
 * @param {*} value - 原始海拔
 * @returns {number|null}
 */
const parseAltitude = (value) => {
  if (isMissingAltitude(value)) return null
  const altitude = Number(value)
  return Number.isFinite(altitude) && altitude >= -500 && altitude <= 9000 ? altitude : null
}

/**
 * 用 名称+省+市+区+原始 WGS84 经纬度 做 md5 生成观测点主键。
 * 这样同一观测点重复维护会得到相同主键，解析时就能直接报重错而不会写两份。
 * @param {Object} point - 解析后的单行字段映射
 * @returns {string} 形如 "obs_xxxx"
 */
const createDocumentId = (point) => {
  const stableKey = [point['地点'], point['省'], point['市']].join('|')
  if (preservedDocumentIds[stableKey]) return preservedDocumentIds[stableKey]
  const identity = [
    point['地点'],
    point['省'],
    point['市'],
    point['区/县'],
    point['WGS84纬度'],
    point['WGS84经度']
  ].join('|')
  return `obs_${crypto.createHash('md5').update(identity).digest('hex').slice(0, 16)}`
}

/**
 * 解析 Markdown 文本中的观测点表格，返回 {documentId, data} 数组。
 * 严格校验表头、字段数、必填字段、海拔与坐标范围、主键冲突；海拔未核实时允许留空。
 * 任意一项不符即抛错，
 * 避免维护者手抖把脏数据带进云函数。
 * @param {string} content - Markdown 文本
 * @returns {Array<{documentId: string, data: Object}>}
 * @throws {Error} 表格不存在、表头不符、字段数不符、空字段、海拔/坐标非法、主键冲突
 */
const parseMarkdownPoints = (content) => {
  const lines = String(content || '').split(/\r?\n/)
  const tableRows = lines
    .map((line, index) => ({ line, lineNumber: index + 1 }))
    .filter(({ line }) => /^\s*\|/.test(line))

  if (tableRows.length === 0) throw new Error('观测点文件中未找到 Markdown 表格')

  const header = splitMarkdownRow(tableRows[0].line)
  if (header.length !== SOURCE_FIELDS.length || header.some((field, index) => field !== SOURCE_FIELDS[index])) {
    throw new Error(`观测点表头必须严格为：${SOURCE_FIELDS.join(' | ')}`)
  }

  const points = []
  const documentIds = new Set()
  for (const { line, lineNumber } of tableRows.slice(1)) {
    const cells = splitMarkdownRow(line)
    if (isSeparatorRow(cells)) continue
    if (cells.length !== SOURCE_FIELDS.length) {
      throw new Error(`第 ${lineNumber} 行字段数为 ${cells.length}，应为 ${SOURCE_FIELDS.length}`)
    }

    const point = Object.fromEntries(SOURCE_FIELDS.map((field, index) => [field, cells[index]]))
    const emptyField = SOURCE_FIELDS.find(field => field !== '海拔' && !point[field])
    if (emptyField) throw new Error(`第 ${lineNumber} 行“${emptyField}”为空`)
    const altitude = parseAltitude(point['海拔'])
    if (altitude == null && !isMissingAltitude(point['海拔'])) {
      throw new Error(`第 ${lineNumber} 行“海拔”必须是 -500 到 9000 之间的纯数字：${point['海拔']}`)
    }
    const coordinateFields = [
      ['WGS84纬度', 'latitude'],
      ['WGS84经度', 'longitude'],
      ['GCJ-02纬度', 'latitude'],
      ['GCJ-02经度', 'longitude']
    ]
    const invalidCoordinate = coordinateFields.find(([field, type]) => parseCoordinateNumber(point[field], type) == null)
    if (invalidCoordinate) {
      const [field] = invalidCoordinate
      throw new Error(`第 ${lineNumber} 行“${field}”格式无效：${point[field]}`)
    }

    const documentId = createDocumentId(point)
    // 主键重复说明同一观测点被维护了两遍，直接抛错让维护者去重。
    if (documentIds.has(documentId)) throw new Error(`第 ${lineNumber} 行与已有观测点主键重复：${point['地点']}`)
    documentIds.add(documentId)
    points.push({ documentId, data: { ...point, '海拔': altitude } })
  }

  if (points.length === 0) throw new Error('观测点表格没有可导入的数据行')
  return points
}

/**
 * 把数据库记录或 Markdown 行记录裁剪为对外的观测点结构。
 * 同时输出 WGS84（用于直线距离/逆地理）与 GCJ-02（用于前端地图展示）两套坐标。
 * 坐标或非空海拔非法时整体返回 null，由上层过滤；未核实的海拔保留 null。
 * @param {Object} record - 含 SOURCE_FIELDS 字段的记录
 * @returns {Object|null} 观测点对象；字段非法时返回 null
 */
const toObservationPoint = (record) => {
  const latitude = parseCoordinateNumber(record['WGS84纬度'], 'latitude')
  const longitude = parseCoordinateNumber(record['WGS84经度'], 'longitude')
  const mapLatitude = parseCoordinateNumber(record['GCJ-02纬度'], 'latitude')
  const mapLongitude = parseCoordinateNumber(record['GCJ-02经度'], 'longitude')
  const altitude = parseAltitude(record['海拔'])
  if ([latitude, longitude, mapLatitude, mapLongitude].some(value => value == null)) return null
  if (altitude == null && !isMissingAltitude(record['海拔'])) return null
  return {
    pointId: record._id,
    name: record['地点'],
    province: record['省'],
    city: record['市'],
    district: record['区/县'],
    region: [record['省'], record['市'], record['区/县']].filter(Boolean).join(''),
    latitude,
    longitude,
    mapLatitude,
    mapLongitude,
    altitude,
    altitudeText: altitude == null ? '' : `${altitude}米`,
    description: record['特色描述']
  }
}

module.exports = {
  SOURCE_FIELDS,
  createDocumentId,
  parseAltitude,
  parseCoordinate,
  parseCoordinateNumber,
  parseMarkdownPoints,
  toObservationPoint
}
