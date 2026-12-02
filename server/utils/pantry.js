// 冰箱的存放日期与批次口径共享给查询、写入和种子，不依赖请求状态。
import { readFileSync } from 'node:fs'

import { addDays, addMonths } from '../../src/utils/date.js'
import { normalizeFoodName } from '../../src/utils/foodCategory.js'
import { canMerge } from '../../src/utils/unit.js'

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

/** 包装日期优先，旧留底日期不作为可用库存的依据。 */
export function getEffectiveExpiry(row) {
  return row.package_expires_at ?? row.suggested_at
}

/** 根据已审核名称、实际存放方式和入库日返回参考、日期及可追溯的规则。 */
export function getStorageAdvice(name, storageMethod, boughtAt) {
  const label = normalizeFoodName(name)
  const product = Object.hasOwn(catalog.names, label) ? byId.get(catalog.names[label]) : null
  const rule =
    product && Object.hasOwn(product.storage, storageMethod) ? product.storage[storageMethod] : null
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

/** 同家庭候选行才能比较；已保存的批次不会因编辑而被合并。 */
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
