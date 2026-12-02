// 后端业务公共数据访问（R9b）
// 计划 / 采购 / 统计 / 推荐 / 冰箱都依赖同一批基础数据（家庭设置、食材字典、菜谱配方、成本），
// 统一在这一层查询与组装，避免各路由各写一套导致口径不一致。
import { pool } from '../db/pool.js'
import { notFound } from './errors.js'
import { parseJson } from './mappers.js'
import { RECIPE_SUMMARY_SELECT } from './recipeSql.js'

// 餐次排序权重：同一天内按早餐 → 午餐 → 晚餐
export const MEAL_ORDER = { breakfast: 0, lunch: 1, dinner: 2 }

/**
 * 读取家庭设置（含忌口 / 常备调料）
 * @param {number} familyId 已认证的家庭 ID
 * @param {object} [conn] 调用方已有事务时使用该连接
 * @returns {Promise<{ id:number, name:string, memberCount:number, preferences:string[], defaultPantry:string[] }>}
 */
export async function getFamilySettings(familyId, conn = pool) {
  // 同一条查询读取家庭和实际成员数，统计口径仅包含已归属的普通用户。
  const [familyRows] = await conn.query(
    `SELECT f.id, f.name,
            (SELECT COUNT(*) FROM users u WHERE u.family_id = f.id AND u.role = 'family')
              AS member_count
     FROM family f WHERE f.id = ?`,
    [familyId],
  )
  const family = familyRows[0]
  if (!family) throw notFound('家庭不存在')
  const [preferenceRows] = await conn.query(
    'SELECT type, value FROM user_preference WHERE family_id = ? ORDER BY id',
    [familyId],
  )
  return {
    id: family.id,
    name: family.name,
    memberCount: Number(family.member_count),
    // diet 对应前端的「忌口食材」；allergy 当前未使用；pantry 对应「常备调料」
    preferences: preferenceRows.filter((row) => row.type === 'diet').map((row) => row.value),
    defaultPantry: preferenceRows.filter((row) => row.type === 'pantry').map((row) => row.value),
  }
}

/**
 * 读取全部食材，构建采购、汇总和推荐用的 ingredientMap（key 为 id）
 * @param {object} [conn] 调用方已有事务时使用该连接
 * @returns {Promise<Record<number, object>>}
 */
export async function getIngredientMap(conn = pool) {
  const [rows] = await conn.query('SELECT * FROM ingredients')
  const map = {}
  rows.forEach((row) => {
    map[row.id] = {
      id: row.id,
      name: row.name,
      aliases: parseJson(row.aliases, []),
      unitBase: row.unit_base,
      categoryId: row.category_id,
    }
  })
  return map
}

/**
 * 读取食材名称/别名 → 食材行 的索引（用于冰箱归类、推荐主料映射等场景）
 * @returns {Promise<Map<string, object>>}
 */
export async function getIngredientLookup() {
  const [rows] = await pool.query('SELECT * FROM ingredients')
  const lookup = new Map()
  rows.forEach((row) => {
    lookup.set(row.name, row)
    parseJson(row.aliases, []).forEach((alias) => lookup.set(alias, row))
  })
  return lookup
}

/**
 * 批量读取菜谱摘要行（带分类名称）
 * @param {Array<number|string>} recipeIds 菜谱 id 列表
 * @param {object} [conn] 调用方已有事务时使用该连接
 * @returns {Promise<object[]>} 查询行
 */
export async function getRecipeSummaryRows(recipeIds, conn = pool) {
  const ids = [...new Set((recipeIds || []).map(Number).filter(Boolean))]
  if (ids.length === 0) return []
  const [rows] = await conn.query(`${RECIPE_SUMMARY_SELECT} WHERE r.id IN (?)`, [ids])
  return rows
}

/**
 * 批量读取菜谱配方行（带食材基准单位与名称兜底）
 * @param {Array<number|string>} recipeIds 菜谱 id 列表
 * @param {object} [conn] 调用方已有事务时使用该连接
 * @returns {Promise<Map<number, object[]>>} recipeId → 配方行数组
 */
export async function getRecipeIngredientRowsMap(recipeIds, conn = pool) {
  const ids = [...new Set((recipeIds || []).map(Number).filter(Boolean))]
  const map = new Map()
  if (ids.length === 0) return map
  const [rows] = await conn.query(
    `SELECT ri.recipe_id, ri.ingredient_id, ri.name, ri.standard_name, ri.amount, ri.unit,
            ri.per_servings, ri.optional,
            i.name AS ingredient_name, i.unit_base
     FROM recipe_ingredients ri
     LEFT JOIN ingredients i ON i.id = ri.ingredient_id
     WHERE ri.recipe_id IN (?)
     ORDER BY ri.sort, ri.id`,
    [ids],
  )
  rows.forEach((row) => {
    const list = map.get(Number(row.recipe_id)) || []
    list.push(row)
    map.set(Number(row.recipe_id), list)
  })
  return map
}

/** 没有详细配方的导入菜谱仍可按索引主料识别，列表和配菜使用同一批名称。 */
export function toRecipePreferenceIngredients(row, ingredientsByRecipe) {
  const items = ingredientsByRecipe.get(Number(row.id))
  if (!items?.length) return parseJson(row.main_ingredients, []).map((name) => ({ name }))
  return items.map((item) => ({
    ingredientId: item.ingredient_id,
    name: item.name || item.ingredient_name,
    standardName: item.standard_name,
  }))
}

/**
 * 读取某一周的计划项（原始行）
 * @param {number} familyId 已认证的家庭 ID
 * @param {string} weekStart 周一日期
 * @param {object} [conn] 调用方已有事务时使用该连接
 * @returns {Promise<{ plan: object|null, items: object[] }>}
 */
export async function getWeekPlanItems(familyId, weekStart, conn = pool) {
  // 父计划决定日期范围，子项也通过父计划核对家庭归属。
  const [planRows] = await conn.query(
    'SELECT * FROM meal_plans WHERE family_id = ? AND week_start = ? LIMIT 1',
    [familyId, weekStart],
  )
  const plan = planRows[0] || null
  if (!plan) return { plan: null, items: [] }
  const [items] = await conn.query(
    `SELECT i.* FROM meal_plan_items i JOIN meal_plans p ON p.id = i.plan_id
     WHERE p.family_id = ? AND p.id = ? ORDER BY i.date, i.id`,
    [familyId, plan.id],
  )
  // 按「日期 → 餐次 → id」排序，与 Mock 返回顺序一致
  items.sort(
    (a, b) =>
      String(a.date).localeCompare(String(b.date)) ||
      (MEAL_ORDER[a.meal_type] ?? 0) - (MEAL_ORDER[b.meal_type] ?? 0) ||
      a.id - b.id,
  )
  return { plan, items }
}

/**
 * 构造组装采购聚合的输入（与前端 aggregateShoppingList 的入参契约一致）
 * @param {number} familyId 已认证的家庭 ID
 * @param {string} weekStart 周一日期
 * @param {object} [conn] 调用方已有事务时使用该连接
 * @returns {Promise<object>} { weekItems, recipeMap, ingredientMap, categories, defaultPantry }
 */
export async function buildShoppingInput(familyId, weekStart, conn = pool) {
  // 采购使用本家庭计划与常备调料，并沿用平台共享的菜谱和食材字典。
  const { items } = await getWeekPlanItems(familyId, weekStart, conn)
  const weekItems = items.map((item) => ({
    recipeId: Number(item.recipe_id),
    servings: Number(item.servings),
    date: item.date,
    mealType: item.meal_type,
  }))

  const recipeRows = await getRecipeSummaryRows(
    weekItems.map((item) => item.recipeId),
    conn,
  )
  const ingredientRowsMap = await getRecipeIngredientRowsMap(
    recipeRows.map((row) => row.id),
    conn,
  )
  const recipeMap = {}
  recipeRows.forEach((row) => {
    const ingredientRows = ingredientRowsMap.get(Number(row.id)) || []
    recipeMap[row.id] = {
      // R5：聚合需要菜谱标题，按需购买组展示「食材来自哪些菜」
      title: row.title,
      baseServings: Number(row.base_servings) || 1,
      ingredients: ingredientRows.map((item) => ({
        ingredientId: item.ingredient_id,
        name: item.name || item.ingredient_name || '',
        standardName: item.standard_name || '',
        amount: item.amount === null ? null : Number(item.amount),
        unit: item.unit || '',
      })),
    }
  })

  const ingredientMap = await getIngredientMap(conn)
  const [categoryRows] = await conn.query(
    "SELECT id, name FROM categories WHERE type = 'ingredient' ORDER BY id",
  )
  const family = await getFamilySettings(familyId, conn)

  return {
    weekItems,
    recipeMap,
    ingredientMap,
    categories: categoryRows.map((row) => ({ id: row.id, name: row.name })),
    defaultPantry: family.defaultPantry,
  }
}

/**
 * 把计划项行转成前端使用的结构
 * @param {object} item meal_plan_items 行
 * @param {Map<number, object>} recipeRowById recipeId → 菜谱摘要行
 * @returns {object}
 */
export function toPlanItemResponse(item, recipeRowById) {
  const recipe = recipeRowById.get(Number(item.recipe_id))
  return {
    id: Number(item.id),
    date: item.date,
    mealType: item.meal_type,
    recipeId: Number(item.recipe_id),
    servings: Number(item.servings),
    cookedServings: Number(item.cooked_servings),
    version: Number(item.version),
    recipe: recipe
      ? {
          id: Number(recipe.id),
          title: recipe.title,
          cover: recipe.cover || '',
          calories: Number(recipe.calories) || 0,
          method: recipe.method || '',
          difficulty: Number(recipe.difficulty) || 1,
          timeMin: Number(recipe.time_min) || 0,
          baseServings: Number(recipe.base_servings) || 1,
          source: recipe.source,
          hasVideo: Boolean(recipe.has_video),
          hasText: Boolean(recipe.has_text),
        }
      : { id: Number(item.recipe_id), title: '菜谱已删除', cover: '', calories: 0 },
  }
}

/**
 * 计算本周计划指纹：与前端 buildPlanSignature 完全一致（日期|餐次|菜谱|份数 排序拼接）
 * @param {object[]} weekItems buildShoppingInput 的 weekItems
 * @returns {string}
 */
export function buildPlanSignature(weekItems) {
  return weekItems
    .map((item) => `${item.date}|${item.mealType}|${item.recipeId}|${item.servings}`)
    .sort()
    .join(';')
}
