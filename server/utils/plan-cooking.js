// 预览和确认共用主料、单位及库存口径，路由不信任提交的食材名称或库存值。
import { buildIngredientIndex, WATER_NAME_REGEX } from '../../src/utils/aggregate.js'
import { UNITS } from '../../src/utils/constants.js'
import {
  classifyFoodName,
  FOOD_CATEGORY_ID,
  normalizeFoodName,
} from '../../src/utils/foodCategory.js'
import { getBaseUnit, getUnitFactor, canMerge, normalize } from '../../src/utils/unit.js'
import { getIngredientMap, getRecipeIngredientRowsMap, getRecipeSummaryRows } from './business.js'
import { badRequest } from './errors.js'
import { parseJson } from './mappers.js'
import { getEffectiveExpiry } from './pantry.js'

/**
 * 生成食材匹配键，禁止按相似词扣库存。
 * @param {object|null|undefined} ingredient 已识别的字典食材
 * @param {string} name 没有字典身份时使用的完整名称
 * @returns {string} 区分 ID 和归一名称的键
 */
function identify(ingredient, name) {
  return ingredient ? `ingredient:${ingredient.id}` : `name:${normalizeFoodName(name)}`
}

/**
 * 把配方换算成本次未做份数的主料建议，水、调味和纯可选食材不扣。
 * @param {object} recipe 菜谱摘要，含主料名单和默认份数
 * @param {object[]} ingredients 配方明细
 * @param {object} dictionary 食材字典
 * @param {number} servings 待做份数
 * @returns {Map} 按食材键分组的建议，不能可靠换算时用量为 null
 */
function getMainRows(recipe, ingredients, dictionary, servings) {
  const { byId, byName } = buildIngredientIndex(dictionary, normalizeFoodName)
  const grouped = new Map()
  for (const row of ingredients) {
    // 关联 ID 比展示名更可信；配方标准名与原名用于找回未关联的字典食材。
    const names = [row.standard_name, row.name].map(normalizeFoodName).filter(Boolean)
    const ingredient =
      byId.get(Number(row.ingredient_id)) ?? names.map((name) => byName.get(name)).find(Boolean)
    const key = identify(ingredient, names[0])
    const rows = grouped.get(key) ?? []
    rows.push(row)
    grouped.set(key, rows)
    // 字典外的主料可能用原名而不是标准名记录，仍只按等值名称认配方。
    if (!ingredient && names[1] && names[1] !== names[0])
      grouped.set(identify(null, names[1]), rows)
  }

  // 配方不一定全是主料；先建配方索引，再用主料名单决定扣哪几项。
  const drafts = new Map()
  const seen = new Set()
  for (const name of parseJson(recipe.main_ingredients, [])) {
    const label = normalizeFoodName(name)
    if (!label || WATER_NAME_REGEX.test(label)) continue
    const ingredient = byName.get(label)
    const key = identify(ingredient, label)
    const category = ingredient?.categoryId ?? classifyFoodName(label)
    if (Number(category) === FOOD_CATEGORY_ID.condiment || WATER_NAME_REGEX.test(ingredient?.name))
      continue
    // 标准名与原名可能指向同一组配方，避免算两遍；全是可选项的组不扣。
    const all = grouped.get(key) ?? []
    if (drafts.has(key) || (grouped.has(key) && seen.has(all))) continue
    const rows = all.filter((row) => !Number(row.optional))
    if (all.length && !rows.length) continue

    // 可用单位先沿用配方，再用字典单位；不能在计量单位之间猜换算系数。
    const unit =
      rows.map((row) => getBaseUnit(row.unit)).find((candidate) => UNITS.includes(candidate)) ||
      (UNITS.includes(ingredient?.unitBase) ? ingredient.unitBase : '')
    let total = 0
    let known = Boolean(unit && rows.length)
    for (const row of rows) {
      if (row.amount == null || Number(row.amount) <= 0 || !canMerge(unit, row.unit)) {
        known = false
        continue
      }
      // 每条配方可能自带份数；先换成克／毫升再加总，最后一次取整。
      const baseServings = Number(row.per_servings) || Number(recipe.base_servings) || 1
      total += (Number(row.amount) * getUnitFactor(row.unit) * servings) / baseServings
    }
    seen.add(all)
    drafts.set(key, {
      key,
      name: ingredient?.name ?? String(name),
      unit,
      suggestedAmount: known ? Math.round(total) : null,
    })
  }
  return drafts
}

/**
 * 按最早到期优先排列；到期相同再看入库日和批次 ID。
 * @param {object[]} rows 当前家庭的库存批次
 * @param {string} today 北京日期；到期当天可用，未来入库不可用
 * @returns {object[]} 带实际到期日的有序副本；未知到期日排最后
 */
function getUsableBatches(rows, today) {
  return rows
    .map((row) => ({ ...row, expiry: getEffectiveExpiry(row) }))
    .filter((row) => (!row.expiry || row.expiry >= today) && row.bought_at <= today)
    .sort(
      (a, b) =>
        (a.expiry ?? '9999-12-31').localeCompare(b.expiry ?? '9999-12-31') ||
        a.bought_at.localeCompare(b.bought_at) ||
        a.id - b.id,
    )
}

/**
 * 组合计划、配方与冰箱。抽屉显示的是快照，确认时必须在锁内重算。
 * @param {object} conn 调用方事务连接
 * @param {object} item 已验证家庭归属的计划项
 * @param {number} familyId 认证家庭 ID
 * @param {string} today 当前北京时间日期
 * @param {boolean} [lockBatches] 确认时锁住库存，预览不加此锁
 * @returns {Promise<object>} 待做份数、版本和主料列表；不写库存
 */
export async function loadCookingDraft(conn, item, familyId, today, lockBatches = false) {
  if (item.date !== today) throw badRequest('只可登记今天的计划')
  if (!item.recipe_id) throw badRequest('菜谱已删除，不能登记做菜')
  const pendingServings = item.servings - item.cooked_servings
  if (pendingServings <= 0) throw badRequest('这道菜的计划份数已全部做完')

  const [recipe] = await getRecipeSummaryRows([item.recipe_id], conn)
  if (!recipe) throw badRequest('菜谱已删除，不能登记做菜')
  const ingredients =
    (await getRecipeIngredientRowsMap([item.recipe_id], conn)).get(Number(item.recipe_id)) ?? []
  const dictionary = await getIngredientMap(conn)
  const drafts = getMainRows(recipe, ingredients, dictionary, pendingServings)
  if (!drafts.size) return { pendingServings, version: item.version, rows: [] }

  // 冰箱通常很小；按家庭取批次，涵盖无字典 ID 的精确同名匹配，并按固定顺序取锁。
  const [stock] = await conn.query(
    `SELECT id, ingredient_id, name, amount, unit, bought_at, package_expires_at, suggested_at
     FROM pantry_items WHERE family_id = ? ORDER BY id${lockBatches ? ' FOR UPDATE' : ''}`,
    [familyId],
  )
  const batches = getUsableBatches(stock, today)
  const rows = [...drafts.values()].map((draft) => {
    // 字典外只认同名无 ID 批次，不把自由名称混到另一种已关联的食材。
    const same = batches.filter((row) => {
      const ingredient = dictionary[row.ingredient_id]
      return row.amount > 0 && identify(ingredient, row.name) === draft.key
    })
    // 同一种食材不代表单位能直接相加，只将相容批次换到基准单位后加总。
    const matching = same.filter((row) => draft.unit && canMerge(draft.unit, row.unit))
    const available = matching.reduce(
      (total, row) => total + normalize(row.amount, row.unit).amount,
      0,
    )
    return { ...draft, available, incompatible: same.length > matching.length, batches: matching }
  })
  return { pendingServings, version: item.version, rows }
}

/**
 * 验证实际用量，然后计算各批次会剩多少；本函数不写库。
 * @param {object} draft 确认时重新计算的主料、单位和可用批次
 * @param {object[]} entries 用户提交的食材键、单位和整数用量，可为零
 * @returns {object[]} 各受影响批次的新余量和单位；amount 为 0 的批次交由路由删除
 */
export function buildDeductions(draft, entries) {
  if (!Array.isArray(entries) || entries.length !== draft.rows.length) {
    throw badRequest('主料清单已变化，请重新加载')
  }
  // 用食材身份而非数组位置对齐输入，避免刷新或重排后扣错食材。
  const amounts = new Map(entries.map((entry) => [entry?.key, entry]))
  const changes = []
  for (const row of draft.rows) {
    const entry = amounts.get(row.key)
    if (entry?.unit !== row.unit) throw badRequest('主料单位已变化，请重新加载')
    let amount = entry.amount
    if (!Number.isSafeInteger(amount) || amount < 0)
      throw badRequest(`请填写「${row.name}」的实际用量，可填 0`)
    if (amount > row.available) throw badRequest(`「${row.name}」可用库存不足，请刷新并调整用量`)
    // 按到期顺序扣批次；只计算结果，归零批次由调用方在当前事务中删除。
    for (const batch of row.batches) {
      if (!amount) break
      const current = normalize(batch.amount, batch.unit)
      const used = Math.min(amount, current.amount)
      const remaining = current.amount - used
      // 旧批次可能仍是 kg/L；整单位能保留，否则换算为最小单位保存。
      const factor = getUnitFactor(batch.unit)
      const keepUnit = remaining % factor === 0
      const balance = keepUnit ? remaining / factor : remaining
      if (balance > 4294967295) throw badRequest(`「${row.name}」的旧库存单位需先在冰箱调整`)
      changes.push({
        id: batch.id,
        amount: balance,
        unit: keepUnit ? batch.unit : current.unit,
        remove: remaining === 0,
      })
      amount -= used
    }
  }
  return changes
}
