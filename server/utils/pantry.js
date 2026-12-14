// 冰箱的存放日期与批次口径共享给查询、写入和种子，不依赖请求状态。
import { readFileSync } from 'node:fs'

import { addDays, addMonths } from '../../src/utils/date.js'
import { normalizeFoodName } from '../../src/utils/foodCategory.js'
import { canMerge, normalize } from '../../src/utils/unit.js'
import { badRequest } from './errors.js'

// 启动时读取已审核的本地规则表，不访问外站；生成这个 JSON 的脚本不在请求链路上。
const catalog = JSON.parse(
  readFileSync(new URL('../db/data/foodkeeper.json', import.meta.url), 'utf8'),
)
const byId = new Map(catalog.rules.map((rule) => [rule.id, rule]))
const units = { hours: '小时', days: '天', weeks: '周', months: '个月', years: '年' }
const conditions = {
  ripe: '放至成熟',
  package: '以包装标注为准',
  notRecommended: '不建议此存放方式',
  indefinite: '原资料无固定期限',
}
const unknown = '请按包装标注及食材实际状态选择存放方式；暂无该食材的可靠保存时长建议。'
// 冰箱库存使用 INT UNSIGNED；验证后再写入，避免溢出时只完成批量的一部分。
export const MAX_PANTRY_AMOUNT = 4294967295

/**
 * 从有依据的存放方式选默认值；不存在规则时只预填可编辑的冷藏。
 * @param {string} name 要查询的食材名称
 * @returns {object} 默认存放方式及是否有规则依据
 */
export function getDefaultStorage(name) {
  const label = normalizeFoodName(name)
  const product = Object.hasOwn(catalog.names, label) ? byId.get(catalog.names[label]) : null
  const recommended = ['chilled', 'ambient', 'frozen'].find((method) => {
    // 室温放至成熟是已核验的方式，但不能据此推算到期日。
    const rule = product?.storage[method]
    return rule && !rule.conditional && (Object.hasOwn(units, rule.kind) || rule.kind === 'ripe')
  })
  return { storageMethod: recommended || 'chilled', hasStorageAdvice: Boolean(recommended) }
}

/**
 * 包装日期优先，旧留底日期不作为可用库存的依据。
 * @param {object} row 数据库批次
 * @returns {string|null} 包装到期日、建议日或未知；不修改库存
 */
export function getEffectiveExpiry(row) {
  return row.package_expires_at ?? row.suggested_at
}

/**
 * 整段区间用于展示，区间短端用于推算建议日期。
 * @param {string} name 食材名称
 * @param {string} storageMethod 选中的存放方式
 * @param {string} [boughtAt] 入库日期，未传可只看文字指导
 * @returns {object} 参考文字、建议日期和规则来源；不写库存
 */
export function getStorageAdvice(name, storageMethod, boughtAt) {
  const label = normalizeFoodName(name)
  const product = Object.hasOwn(catalog.names, label) ? byId.get(catalog.names[label]) : null
  const rule =
    product && Object.hasOwn(product.storage, storageMethod) ? product.storage[storageMethod] : null
  // 未匹配不猜保存时长；没有建议日期仍允许记录批次。
  if (!rule) return { text: unknown, note: '', state: '', suggestedAt: null, ruleSource: null }

  // 保留区间供阅读；只有起点和单位都明确、且可表达为日历日期时才计算日期。
  const { kind, min, max, field, note, conditional } = rule
  const duration = max === null || min === max ? `${min}` : `${min}–${max}`
  const text = units[kind] ? `${duration} ${units[kind]}` : conditions[kind]
  let suggestedAt = null
  if (boughtAt && !conditional) {
    if (kind === 'days' || kind === 'weeks')
      suggestedAt = addDays(boughtAt, min * (kind === 'weeks' ? 7 : 1))
    if (kind === 'months' || kind === 'years')
      suggestedAt = addMonths(boughtAt, min * (kind === 'years' ? 12 : 1))
  }
  return {
    text,
    note,
    state: product.state,
    suggestedAt,
    ruleSource: `v${catalog.version}:${product.id}:${field}`,
  }
}

/**
 * 只有身份、入库日、存放方式、到期依据和单位都相容才合并。
 * @param {object} row 同家庭已有批次
 * @param {object} item 待入库批次
 * @returns {boolean} 是否可以累加；不修改两份输入
 */
export function isCompatibleBatch(row, item) {
  // 没有字典身份时才比较原名称；不把不明食材偷偷并到新识别的字典食材。
  const sameIngredient =
    item.ingredientId === null
      ? row.ingredient_id === null && normalizeFoodName(row.name) === normalizeFoodName(item.name)
      : Number(row.ingredient_id) === Number(item.ingredientId)
  // 同字典的不同状态可能有不同规则，即使碰巧同天到期也不应覆盖来源。
  return (
    sameIngredient &&
    row.bought_at === item.boughtAt &&
    row.storage_method === item.storageMethod &&
    row.package_expires_at === item.packageExpiresAt &&
    row.storage_rule === item.ruleSource &&
    row.suggested_at === item.suggestedAt &&
    canMerge(row.unit, item.unit)
  )
}

/**
 * 手动和采购共用入库。调用方先锁家庭，统一提交库存和对应业务变更。
 * @param {object} conn 调用方的事务连接
 * @param {number} familyId 已认证并锁定的家庭
 * @param {object} payload 已校验的名称、日期、存放方式和基准单位数量
 * @returns {Promise<object>} 批次 ID、名称及是否合并；会写库存，不单独提交
 */
export async function addPantryBatch(conn, familyId, payload) {
  // 先筛出同日、同身份的批次，再复用到期、存放和单位的相容检查。
  const [rows] = await conn.query(
    `SELECT * FROM pantry_items WHERE family_id = ? AND bought_at = ?
     AND storage_method = ? AND ingredient_id <=> ? ORDER BY id FOR UPDATE`,
    [familyId, payload.boughtAt, payload.storageMethod, payload.ingredientId],
  )
  const batch = rows.find((row) => isCompatibleBatch(row, payload))
  if (batch) {
    // 合并只改变数量和基准单位，原批次标识及到期依据不变。
    const previous = normalize(batch.amount, batch.unit)
    const amount = previous.amount + payload.amount
    if (amount > MAX_PANTRY_AMOUNT) throw badRequest('合并后的数量超出上限')
    await conn.query(
      'UPDATE pantry_items SET amount = ?, unit = ? WHERE family_id = ? AND id = ?',
      [amount, previous.unit, familyId, batch.id],
    )
    return { id: batch.id, name: batch.name || payload.name, merged: true }
  }

  // 不相容就新增批次，不覆盖当日已存在的其他记录。
  const [result] = await conn.query(
    `INSERT INTO pantry_items (family_id, ingredient_id, name, category_id, amount, unit,
      bought_at, storage_method, package_expires_at, suggested_at, storage_rule)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      familyId,
      payload.ingredientId,
      payload.name,
      payload.categoryId,
      payload.amount,
      payload.unit,
      payload.boughtAt,
      payload.storageMethod,
      payload.packageExpiresAt,
      payload.suggestedAt,
      payload.ruleSource,
    ],
  )
  return { id: result.insertId, name: payload.name, merged: false }
}
