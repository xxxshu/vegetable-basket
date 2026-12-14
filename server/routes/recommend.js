// 智能配菜：读取当前家庭的库存和忌口，排序交给共享纯函数。
import { Router } from 'express'

import { getBeijingDate } from '../../src/utils/date.js'
import { recommendRecipes } from '../../src/utils/recommend.js'
import { pool } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import {
  getFamilySettings,
  getIngredientMap,
  getRecipeIngredientRowsMap,
  toRecipePreferenceIngredients,
} from '../utils/business.js'
import { toRecipeSummary } from '../utils/mappers.js'
import { RECIPE_SUMMARY_SELECT } from '../utils/recipeSql.js'

const router = Router()

/** 返回当前家庭的配菜候选。body 仅使用 topN。 */
router.post('/recommend', authenticate, requireFamily, async (req, res, next) => {
  try {
    const { familyId } = req.user
    const today = getBeijingDate()
    // 仅查正数量、未过期的当前家庭批次和当前上架菜谱。
    const [[recipeRows], family, ingredientMap, [stockRows]] = await Promise.all([
      pool.query(`${RECIPE_SUMMARY_SELECT} WHERE r.status = 1 ORDER BY r.id`),
      getFamilySettings(familyId),
      getIngredientMap(),
      pool.query(
        `SELECT ingredient_id, name, amount, COALESCE(package_expires_at, suggested_at) AS effective_expires_at
         FROM pantry_items WHERE family_id = ? AND amount > 0
         AND (COALESCE(package_expires_at, suggested_at) IS NULL OR COALESCE(package_expires_at, suggested_at) >= ?)`,
        [familyId, today],
      ),
    ])
    // 批量补齐配方，避免每个候选单独查一次数据库。比较和排序交给纯函数。
    const ingredientsByRecipe = await getRecipeIngredientRowsMap(recipeRows.map((row) => row.id))
    const recipes = recipeRows.map((row) => ({
      ...toRecipeSummary(row),
      ingredients: toRecipePreferenceIngredients(row, ingredientsByRecipe),
    }))

    sendOk(
      res,
      recommendRecipes({
        recipes,
        ingredientMap,
        pantryStock: stockRows.map((row) => ({
          ingredientId: row.ingredient_id,
          name: row.name,
          amount: row.amount,
          expireAt: row.effective_expires_at,
        })),
        preferences: family.preferences,
        today,
        topN: req.body?.topN,
      }),
    )
  } catch (error) {
    next(error)
  }
})

export default router
