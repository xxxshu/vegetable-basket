// 家庭配菜的纯规则：忌口先排除，再按库存命中和工作日难度排序。
import { buildIngredientIndex } from './aggregate.js'
import { getBeijingDate, parseDate } from './date.js'
import { normalizeFoodName } from './foodCategory.js'

/**
 * 构建可以重复使用的忌口判断，菜谱列表和推荐共用。
 * @param {string[]} preferences 家庭选择的忌口食材名称
 * @param {object} ingredientMap 共享字典，用于解析 ID、标准名和别名
 * @returns {Function} 传入一条配方，返回是否命中忌口；不读库存或网络
 */
export function createPreferenceMatcher(preferences, ingredientMap) {
  const { byId, byName } = buildIngredientIndex(ingredientMap, normalizeFoodName)
  const names = new Set(preferences.map(normalizeFoodName).filter(Boolean))
  const ids = new Set(
    [...names]
      .map((name) => byName.get(name)?.id)
      .filter(Boolean)
      .map(Number),
  )
  return (row) => {
    // 配方 ID 比原始名字可靠；无 ID 时再查标准名和登记别名。
    const name = normalizeFoodName(row.name)
    const standard = normalizeFoodName(row.standardName)
    const ingredient =
      byId.get(Number(row.ingredientId)) || byName.get(standard) || byName.get(name)
    return ingredient ? ids.has(Number(ingredient.id)) : names.has(name) || names.has(standard)
  }
}

/**
 * 先剔除忌口，再按命中的食材种类排序，不判断库存是否够做指定份数。
 * @param {object} input 候选菜谱、字典、库存、忌口、北京日期与返回条数
 * @returns {object[]} 菜谱摘要、命中的食材和推荐理由；不修改输入
 */
export function recommendRecipes({
  recipes = [],
  ingredientMap = {},
  pantryStock = [],
  preferences = [],
  today = getBeijingDate(),
  topN = 7,
} = {}) {
  const { byId, byName } = buildIngredientIndex(ingredientMap)
  const isAvoided = createPreferenceMatcher(preferences, ingredientMap)
  const stockIds = new Set()

  // 到期日当天仍计入，早于今天的批次不进入可用库存，同食材多批只记一次。
  pantryStock.forEach((row) => {
    if (!(Number(row.amount) > 0) || (row.expireAt && row.expireAt < today)) return
    const id = Number(row.ingredientId || byName.get(String(row.name || '').trim())?.id)
    if (byId.has(id)) stockIds.add(id)
  })

  const weekday = parseDate(today).getDay()
  const isWeekday = weekday >= 1 && weekday <= 5
  const ranked = []

  recipes.forEach((recipe) => {
    if (Number(recipe.status) !== 1) return
    const hits = new Set()
    const allowed = recipe.ingredients.every((row) => {
      // 与菜谱库使用同一套匹配口径；推荐排除命中食材的菜，普通列表仍保留它们。
      if (isAvoided(row)) return false
      const name = String(row.name || '').trim()
      const standardName = String(row.standardName || '').trim()
      const ingredient =
        byId.get(Number(row.ingredientId)) || byName.get(standardName) || byName.get(name)
      const id = Number(ingredient?.id)
      if (stockIds.has(id)) hits.add(id)
      return true
    })
    if (!allowed) return

    // 库存命中是第一排序条件。工作日同等命中时，较简单的菜排在前面。
    const { ingredients: _ingredients, status: _status, ...summary } = recipe
    const difficulty = isWeekday ? Number(summary.difficulty) || 1 : 0
    const stockHitNames = [...hits].map((id) => byId.get(id).name)
    const reasons = []
    if (stockHitNames.length)
      reasons.push(
        `冰箱有${stockHitNames.slice(0, 3).join('、')}${stockHitNames.length > 3 ? '等食材' : ''}`,
      )
    if (difficulty === 1) reasons.push('工作日简单易做')

    ranked.push({ recipe: summary, stockHitNames, reasons, difficulty })
  })

  // 同分按菜谱 id 排序，重复请求的顺序稳定；接口返回的字段只保留页面所需内容。
  const limit = Math.max(1, Math.min(20, Number(topN) || 7))
  return ranked
    .sort(
      (a, b) =>
        b.stockHitNames.length - a.stockHitNames.length ||
        a.difficulty - b.difficulty ||
        a.recipe.id - b.recipe.id,
    )
    .slice(0, limit)
    .map(({ recipe, stockHitNames, reasons }) => ({ recipe, stockHitNames, reasons }))
}
