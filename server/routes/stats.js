// 周计划汇总：两张图只读当前家庭、北京时间本周的计划，不关联采购清单。
import { Router } from 'express'

import {
  buildIngredientIndex,
  CONDIMENT_CATEGORY_ID,
  WATER_NAME_REGEX,
} from '../../src/utils/aggregate.js'
import { addDays, getBeijingDate, getWeekStart } from '../../src/utils/date.js'
import { pool } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import {
  getIngredientMap,
  getRecipeIngredientRowsMap,
  getWeekPlanItems,
} from '../utils/business.js'

const router = Router()
router.use(authenticate, requireFamily)

/** 读取当前家庭本周周一至周日的所有计划项，包括过去日期。 */
async function getCurrentWeekItems(familyId) {
  const weekStart = getWeekStart(getBeijingDate())
  const weekEnd = addDays(weekStart, 6)
  const { items } = await getWeekPlanItems(familyId, weekStart)
  return items.filter((item) => item.date >= weekStart && item.date <= weekEnd)
}

/** 统计不同主要食材的种数：先按字典名称去重，再按品类计数。 */
router.get('/category-share', async (req, res, next) => {
  try {
    const items = await getCurrentWeekItems(req.user.familyId)
    const recipeIds = [...new Set(items.map((item) => item.recipe_id).filter(Boolean))]
    if (!recipeIds.length) return sendOk(res, [])

    // 只读已计划菜谱的配方；分类和别名以共享字典为准。
    const [ingredientsByRecipe, ingredientMap, [categories]] = await Promise.all([
      getRecipeIngredientRowsMap(recipeIds),
      getIngredientMap(),
      pool.query("SELECT id, name FROM categories WHERE type = 'ingredient'"),
    ])
    const { byId, byName } = buildIngredientIndex(ingredientMap)
    const categoryNames = new Map(categories.map((row) => [Number(row.id), row.name]))
    const seenNames = new Set()
    const counts = new Map()

    ingredientsByRecipe.forEach((rows) => {
      rows.forEach((row) => {
        // 有明确字典 ID 时优先使用；未匹配也可用标准名统计到「其他」。
        const rawName = String(row.name || '').trim()
        const standardName = String(row.standard_name || '').trim()
        const ingredient =
          byId.get(Number(row.ingredient_id)) || byName.get(standardName) || byName.get(rawName)
        const name = ingredient?.name || standardName || rawName
        if (!name || WATER_NAME_REGEX.test(name) || WATER_NAME_REGEX.test(rawName)) return
        if (Number(ingredient?.categoryId) === CONDIMENT_CATEGORY_ID || seenNames.has(name)) return

        // 同种食材跨菜与跨餐只计一次，不读取份数或重量。
        seenNames.add(name)
        const categoryName = categoryNames.get(Number(ingredient?.categoryId)) || '其他'
        counts.set(categoryName, (counts.get(categoryName) || 0) + 1)
      })
    })

    sendOk(
      res,
      [...counts]
        .map(([categoryName, count]) => ({ categoryName, count }))
        .sort((a, b) => b.count - a.count || a.categoryName.localeCompare(b.categoryName, 'zh-CN')),
    )
  } catch (error) {
    next(error)
  }
})

/** 按做法累计计划份数，不按菜谱数去重；做法未知的历史计划也保留。 */
router.get('/recipe-distribution', async (req, res, next) => {
  try {
    const items = await getCurrentWeekItems(req.user.familyId)
    const recipeIds = [...new Set(items.map((item) => item.recipe_id).filter(Boolean))]
    const [recipes] = recipeIds.length
      ? await pool.query('SELECT id, method FROM recipes WHERE id IN (?)', [recipeIds])
      : [[]]
    const methods = new Map(recipes.map((row) => [Number(row.id), row.method]))
    const counts = new Map()

    items.forEach((item) => {
      // 主食、其他是分类式标签，不当作具体做法，也不丢掉其份数。
      const label = methods.get(Number(item.recipe_id))
      const method = !label || label === '主食' || label === '其他' ? '未标明做法' : label
      counts.set(method, (counts.get(method) || 0) + Number(item.servings))
    })

    sendOk(
      res,
      [...counts]
        .map(([method, count]) => ({ method, count }))
        .sort((a, b) => b.count - a.count || a.method.localeCompare(b.method, 'zh-CN')),
    )
  } catch (error) {
    next(error)
  }
})

export default router
