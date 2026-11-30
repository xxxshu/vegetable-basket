// 智能配菜接口（R9b）：POST /api/ai/recommend
// 算法本体复用前端 src/utils/recommend.js 的纯函数（前后端同口径），这里只负责从数据库组装输入。
import { Router } from 'express'

import { recommendRecipes } from '../../src/utils/recommend.js'
import { pool } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { formatDate, getWeekStart } from '../../src/utils/date.js'
import {
  getFamilySettings,
  getIngredientLookup,
  getRecipeCostMap,
  getRecipeIngredientRowsMap,
  getWeekPlanItems,
} from '../utils/business.js'
import { parseJson } from '../utils/mappers.js'
import { RECIPE_SUMMARY_SELECT } from '../utils/recipeSql.js'

const router = Router()

/**
 * 读取库存（只保留有 ingredientId 且数量 > 0 的条目，自由名称无法参与 id 命中）
 * @param {number} familyId 已认证的家庭 ID
 * @returns {Promise<Array<{ ingredientId:number, amount:number, unit:string }>>}
 */
async function getPantryStock(familyId) {
  const [rows] = await pool.query(
    'SELECT ingredient_id, amount, unit FROM pantry_items WHERE family_id = ? AND amount > 0 AND ingredient_id IS NOT NULL',
    [familyId],
  )
  return rows.map((row) => ({
    ingredientId: Number(row.ingredient_id),
    amount: Number(row.amount),
    unit: row.unit,
  }))
}

/**
 * 获取本周智能配菜推荐
 * body: { weekStart?, topN? }
 */
router.post('/recommend', authenticate, requireFamily, async (req, res, next) => {
  try {
    const weekStart = String(req.body?.weekStart || getWeekStart(new Date()))
    // 推荐的家庭设置、计划与冰箱都取自同一已认证家庭。
    const familyId = req.user.familyId
    const [recipeRows] = await pool.query(`${RECIPE_SUMMARY_SELECT} ORDER BY r.id`)
    const [family, { plan, items: planItemRows }] = await Promise.all([
      getFamilySettings(familyId),
      getWeekPlanItems(familyId, weekStart),
    ])

    // 本地菜谱（管理端新建）才有完整配方行与营养成分；导入菜谱用主料名称近似
    const localRows = recipeRows.filter((row) => row.source === 'local')
    const localIngredientRowsMap = await getRecipeIngredientRowsMap(localRows.map((row) => row.id))
    const localCostMap = await getRecipeCostMap(localRows)
    const ingredientLookup = await getIngredientLookup()

    const recipes = recipeRows.map((row) => {
      const isLocal = row.source === 'local'
      // 配料数组：推荐只关心 ingredientId（命中库存/忌口）与基础信息
      let ingredients
      if (isLocal) {
        ingredients = (localIngredientRowsMap.get(Number(row.id)) || []).map((item) => ({
          ingredientId: item.ingredient_id,
          name: item.name || item.ingredient_name || '',
          amount: item.amount === null ? null : Number(item.amount),
          unit: item.unit || '',
        }))
      } else {
        ingredients = parseJson(row.main_ingredients, [])
          .map((name) => {
            const ingredient = ingredientLookup.get(name)
            return ingredient
              ? {
                  ingredientId: Number(ingredient.id),
                  name: ingredient.name,
                  amount: null,
                  unit: '',
                }
              : null
          })
          .filter(Boolean)
      }
      return {
        id: Number(row.id),
        title: row.title,
        cover: row.cover || '',
        description: row.description || '',
        categoryName: row.category_name || '',
        method: row.method || '',
        difficulty: Number(row.difficulty) || 1,
        calories: Number(row.calories) || 0,
        timeMin: Number(row.time_min) || 0,
        baseServings: Number(row.base_servings) || 1,
        status: Number(row.status),
        protein: Number(row.protein) || 0,
        fat: Number(row.fat) || 0,
        carb: Number(row.carb) || 0,
        fiber: Number(row.fiber) || 0,
        sodium: Number(row.sodium) || 0,
        ingredients,
        costPerServingFen: isLocal ? (localCostMap.get(Number(row.id)) ?? null) : null,
      }
    })

    // 食材字典：推荐算法用于别名归一/计价/库存命中
    const ingredientMap = {}
    ingredientLookup.forEach((ingredient) => {
      if (ingredientMap[ingredient.id]) return
      ingredientMap[ingredient.id] = {
        id: ingredient.id,
        name: ingredient.name,
        aliases: parseJson(ingredient.aliases, []),
        categoryId: ingredient.category_id,
      }
    })

    const recommendations = recommendRecipes({
      recipes,
      ingredientMap,
      pantryStock: await getPantryStock(familyId),
      preferences: family.preferences,
      family: {
        weekBudgetFen: plan?.budget_fen ?? family.weekBudgetFen,
        memberCount: family.memberCount,
      },
      planItems: planItemRows.map((item) => ({
        recipeId: Number(item.recipe_id),
        servings: Number(item.servings),
        date: item.date,
      })),
      today: formatDate(new Date()),
      topN: Number(req.body?.topN) || 7,
    })

    sendOk(res, recommendations)
  } catch (error) {
    next(error)
  }
})

export default router
