// 家庭配菜的纯规则：忌口先排除，再按库存命中和工作日难度排序。
import { buildIngredientIndex } from './aggregate.js'
import { getBeijingDate, parseDate } from './date.js'

/** 从菜谱、字典、库存和家庭偏好计算推荐，不读写外部状态。 */
export function recommendRecipes({
  recipes = [],
  ingredientMap = {},
  pantryStock = [],
  preferences = [],
  today = getBeijingDate(),
  topN = 7,
} = {}) {
  const { byId, byName } = buildIngredientIndex(ingredientMap)
  const preferenceNames = new Set(preferences.map((name) => String(name).trim()).filter(Boolean))
  const preferenceIds = new Set(
    [...preferenceNames].map((name) => Number(byName.get(name)?.id)).filter(Boolean),
  )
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
      // 先信明确 ID，再用标准名与原名匹配；字典外食材也可按忌口名称排除。
      const name = String(row.name || '').trim()
      const standardName = String(row.standardName || '').trim()
      const ingredient =
        byId.get(Number(row.ingredientId)) || byName.get(standardName) || byName.get(name)
      const id = Number(ingredient?.id)
      if (preferenceIds.has(id) || preferenceNames.has(name) || preferenceNames.has(standardName))
        return false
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
