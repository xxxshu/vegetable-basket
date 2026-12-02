// 菜谱接口（R9a）：家庭端读取 + 管理端 CRUD（沿用 Mock 契约）
// 约定：
// - 列表/详情需要登录；家庭用户只看已上架，管理员看全部（可用 status 参数再筛）
// - 导入菜谱（id >= 10001 / source != 'local'）只读：管理端编辑/删除/上下架返回 403
// - 查询全部使用参数化 SQL（? 占位），排序字段只从白名单映射，绝不拼接用户输入
import { Router } from 'express'

import { pool, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { DIFFICULTY, METHODS, UNITS } from '../../src/utils/constants.js'
import { buildIngredientIndex } from '../../src/utils/aggregate.js'
import { createPreferenceMatcher } from '../../src/utils/recommend.js'
import {
  getFamilySettings,
  getIngredientMap,
  getRecipeIngredientRowsMap,
  toRecipePreferenceIngredients,
} from '../utils/business.js'
import { badRequest, forbidden, notFound } from '../utils/errors.js'
import {
  hasRecipeNotice,
  lockFamilyActor,
  recordFamilyActivity,
} from '../utils/family-activities.js'
import { parseJson, toRecipeSummary } from '../utils/mappers.js'
import { RECIPE_SUMMARY_SELECT } from '../utils/recipeSql.js'

const router = Router()

// 导入菜谱 id 起点：与本地（管理端新建）菜谱 id 段隔离
const IMPORTED_ID_START = 10001

// 排序白名单：URL 传 sort 值 → 对应 ORDER BY 片段；未知值回退默认 id 升序
const SORT_SQL = {
  default: 'r.id ASC',
  'time-asc': 'r.time_min ASC, r.id ASC',
  'time-desc': 'r.time_min DESC, r.id ASC',
  'calories-asc': 'r.calories ASC, r.id ASC',
  'calories-desc': 'r.calories DESC, r.id ASC',
}

// 食材品类 → 菜品分类 key（与管理端新建菜谱时 Mock 的近似映射一致）
const DISH_KEY_BY_INGREDIENT_CATEGORY = {
  1: 'vegetable',
  2: 'meat',
  3: 'aquatic',
  4: 'vegetable',
  5: 'staple',
  6: 'condiment',
  7: 'other',
  8: 'vegetable',
}

/**
 * 把库存（pantry_items）构造成「现有食材可做」用的名称集合
 * 口径与 Mock 一致：标准名 + 别名 + 用户自由名称都算命中
 * @param {number} familyId 已认证的家庭 ID
 * @returns {Promise<Set<string>>}
 */
async function getPantryNameSet(familyId) {
  // 共享菜谱可用于筛选，库存名称只来自调用账号所属家庭。
  const [pantryRows] = await pool.query(
    `
    SELECT p.name, i.name AS standard_name, i.aliases
    FROM pantry_items p
    LEFT JOIN ingredients i ON i.id = p.ingredient_id
    WHERE p.family_id = ? AND p.amount > 0
  `,
    [familyId],
  )
  const names = new Set()
  pantryRows.forEach((row) => {
    if (row.standard_name) names.add(row.standard_name)
    parseJson(row.aliases, []).forEach((alias) => names.add(alias))
    if (row.name) names.add(row.name)
  })
  return names
}

/**
 * 「现有食材可做」过滤：菜谱主料全部能在库存名称集合中找到
 * @param {object[]} list 菜谱摘要列表
 * @param {Set<string>} pantryNames 库存名称集合
 * @param {Map<string,object>} byName 别名与标准名索引
 * @returns {object[]}
 */
function filterRecipesByStock(list, pantryNames, byName) {
  return list.filter((recipe) => {
    const required = (recipe.mainIngredients || [])
      .map((name) => byName.get(name)?.name || name)
      .filter(Boolean)
    // 没有主料信息的菜谱不参与「现有食材可做」
    if (required.length === 0) return false
    return required.every((name) => pantryNames.has(name))
  })
}

/**
 * 构建列表查询的 WHERE 条件与参数
 * @param {object} query 请求 query（字符串）
 * @param {object} user 当前登录用户
 * @returns {{ whereSql:string, params:any[] }}
 */
function buildListWhere(query, user) {
  const conditions = []
  const params = []

  // 状态：管理员可用 status 参数筛选；其余角色（家庭）只看已上架
  const statusParam =
    query.status === undefined || query.status === '' ? null : Number(query.status)
  if (user.role !== 'admin') {
    conditions.push('r.status = 1')
  } else if (statusParam !== null) {
    conditions.push('r.status = ?')
    params.push(statusParam)
  }

  // 关键词：菜名或简介包含（MySQL LIKE 默认不区分大小写，英文也兼容）
  const keyword = String(query.keyword || '').trim()
  if (keyword) {
    conditions.push('(r.title LIKE ? OR r.description LIKE ?)')
    params.push(`%${keyword}%`, `%${keyword}%`)
  }

  // 烹饪方式精确匹配
  if (query.method) {
    conditions.push('r.method = ?')
    params.push(String(query.method))
  }

  // 食材品类（管理端列表「分类」列/旧筛选口径）
  if (query.categoryId !== undefined && query.categoryId !== '') {
    conditions.push('r.category_id = ?')
    params.push(Number(query.categoryId))
  }
  // 菜品分类（R3 菜谱页筛选）
  if (query.dishCategoryId !== undefined && query.dishCategoryId !== '') {
    conditions.push('r.dish_category_id = ?')
    params.push(Number(query.dishCategoryId))
  }
  // 难度：1 简单 / 2 普通 / 3 困难
  if (query.difficulty !== undefined && query.difficulty !== '') {
    conditions.push('r.difficulty = ?')
    params.push(Number(query.difficulty))
  }
  // 只看有视频（0/1）
  if (query.hasVideo !== undefined && query.hasVideo !== '') {
    conditions.push('r.has_video = ?')
    params.push(Number(query.hasVideo) === 1 ? 1 : 0)
  }

  return {
    whereSql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  }
}

/**
 * 查询菜谱列表
 * 支持：分页 / 关键词 / 烹饪方式 / 食材品类 / 菜品分类 / 难度 / 排序 / 有视频 / 现有食材可做
 * 返回：{ list, total, page, pageSize }
 */
router.get('/', authenticate, async (req, res, next) => {
  try {
    // 页码和每页条数最终传入 SQL，先收敛为整数。
    const page = Math.max(1, Math.min(1e6, Math.trunc(Number(req.query.page)) || 1))
    const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(req.query.pageSize)) || 10))
    const { whereSql, params } = buildListWhere(req.query, req.user)
    const sort = String(req.query.sort)
    const orderSql = Object.hasOwn(SORT_SQL, sort) ? SORT_SQL[sort] : SORT_SQL.default
    const stockOnly = req.query.stockOnly === '1' || req.query.stockOnly === 'true'
    if (stockOnly && !req.user.familyId) throw forbidden('需要家庭账号')
    const preferences = req.user.familyId
      ? (await getFamilySettings(req.user.familyId)).preferences
      : []
    const start = (page - 1) * pageSize

    // 只有涉及库存或忌口时才取整批候选；先用 SQL 排好组内顺序，再划组和分页。
    if (stockOnly || preferences.length) {
      const [[rows], ingredientMap] = await Promise.all([
        pool.query(`${RECIPE_SUMMARY_SELECT} ${whereSql} ORDER BY ${orderSql}`, params),
        getIngredientMap(),
      ])
      let list = rows.map(toRecipeSummary)
      if (stockOnly) {
        const { byName } = buildIngredientIndex(ingredientMap)
        const pantryNames = await getPantryNameSet(req.user.familyId)
        list = filterRecipesByStock(list, pantryNames, byName)
      }

      if (preferences.length) {
        const isAvoided = createPreferenceMatcher(preferences, ingredientMap)
        const ingredientsByRecipe = await getRecipeIngredientRowsMap(list.map((row) => row.id))
        const sourceById = new Map(rows.map((row) => [Number(row.id), row]))
        const regular = []
        const avoided = []
        // 依次追加到对应分组，不改变任一组的用户排序和 id 顺序。
        list.forEach((recipe) => {
          const ingredients = toRecipePreferenceIngredients(
            sourceById.get(recipe.id),
            ingredientsByRecipe,
          )
          const matches = ingredients.some(isAvoided)
          ;(matches ? avoided : regular).push({ ...recipe, matchesPreferences: matches })
        })
        list = [...regular, ...avoided]
      }
      sendOk(res, { list: list.slice(start, start + pageSize), total: list.length, page, pageSize })
      return
    }

    // 普通分页：先 COUNT 再取当前页，避免把全部 1010 行都传到 Node
    const [countRows] = await pool.query(
      `SELECT COUNT(*) AS total FROM recipes r ${whereSql}`,
      params,
    )
    const [rows] = await pool.query(
      `${RECIPE_SUMMARY_SELECT} ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
      [...params, pageSize, start],
    )
    sendOk(res, {
      list: rows.map(toRecipeSummary),
      total: Number(countRows[0].total),
      page,
      pageSize,
    })
  } catch (error) {
    next(error)
  }
})

/** 通知当前家庭想吃菜谱；重复提交返回相同成功结果，不写第二条动态。 */
router.post('/:id/want-to-eat', authenticate, requireFamily, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isSafeInteger(id) || id <= 0) throw badRequest('菜谱 id 不合法')

    await withTransaction(async (conn) => {
      // 并发提交先按家庭排队，也避免菜谱正被下架或删除时创建无效通知。
      const actor = await lockFamilyActor(conn, req.user)
      const [[recipe]] = await conn.query(
        'SELECT title FROM recipes WHERE id = ? AND status = 1 FOR SHARE',
        [id],
      )
      if (!recipe) throw notFound('菜谱不存在或已下架')
      if (await hasRecipeNotice(req.user, id, conn)) return
      await recordFamilyActivity(conn, actor, 'want_recipe', recipe.title, id)
    })
    sendOk(res, { notified: true })
  } catch (error) {
    next(error)
  }
})

/**
 * 查询菜谱详情：基础字段 + 食材 / 步骤 / 文图分节 / 图片 / 工具
 * 家庭用户只能看已上架；管理员可看全部（编辑页回填）
 */
router.get('/:id', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) throw badRequest('菜谱 id 不合法')

    const [rows] = await pool.query(`${RECIPE_SUMMARY_SELECT} WHERE r.id = ? LIMIT 1`, [id])
    const row = rows[0]
    if (!row) throw notFound('菜谱不存在或已下架')
    if (req.user.role !== 'admin' && Number(row.status) !== 1) {
      throw notFound('菜谱不存在或已下架')
    }

    // 食材：join 食材字典的基准单位（菜谱编辑页/聚合会用到）
    const [ingredientRows] = await pool.query(
      `SELECT ri.id, ri.recipe_id, ri.ingredient_id, ri.name, ri.standard_name,
              ri.amount, ri.unit, ri.amount_text, ri.per_servings, ri.optional,
              i.unit_base
       FROM recipe_ingredients ri
       LEFT JOIN ingredients i ON i.id = ri.ingredient_id
       WHERE ri.recipe_id = ?
       ORDER BY ri.sort, ri.id`,
      [id],
    )
    // 步骤
    const [stepRows] = await pool.query(
      `SELECT id, recipe_id, order_no, content, duration_min, group_name
       FROM recipe_steps WHERE recipe_id = ? ORDER BY order_no, id`,
      [id],
    )
    // 文图分节（block JSON 原样返回，前端 text 页面按 type 渲染）
    const [sectionRows] = await pool.query(
      `SELECT id, recipe_id, level, title, blocks
       FROM recipe_sections WHERE recipe_id = ? ORDER BY sort, id`,
      [id],
    )

    sendOk(res, {
      ...toRecipeSummary(row),
      wantNotified: req.user.familyId ? await hasRecipeNotice(req.user, id) : false,
      protein: Number(row.protein) || 0,
      fat: Number(row.fat) || 0,
      carb: Number(row.carb) || 0,
      fiber: Number(row.fiber) || 0,
      sodium: Number(row.sodium) || 0,
      ingredients: ingredientRows.map((item) => ({
        id: Number(item.id),
        recipeId: Number(item.recipe_id),
        ingredientId: item.ingredient_id === null ? null : Number(item.ingredient_id),
        name: item.name || '',
        standardName: item.standard_name || '',
        amount: item.amount === null ? null : Number(item.amount),
        unit: item.unit || '',
        amountText: item.amount_text || '',
        perServings: item.per_servings === null ? null : Number(item.per_servings),
        optional: Boolean(item.optional),
        unitBase: item.unit_base || '',
      })),
      steps: stepRows.map((item) => ({
        id: Number(item.id),
        recipeId: Number(item.recipe_id),
        order: Number(item.order_no),
        content: item.content,
        durationMin: Number(item.duration_min) || 0,
        group: item.group_name || '',
      })),
      sections: sectionRows.map((item) => ({
        id: Number(item.id),
        recipeId: Number(item.recipe_id),
        level: Number(item.level) || 1,
        title: item.title || '',
        blocks: parseJson(item.blocks, []),
      })),
      images: parseJson(row.images, []),
      tools: parseJson(row.tools, []),
      sourceInfo: parseJson(row.source_info, null),
    })
  } catch (error) {
    next(error)
  }
})

/**
 * 校验并整理管理端提交的菜谱表单
 * @param {object} body 请求体（与前端 edit.vue 的 form 结构一致）
 * @returns {Promise<object>} 可写入数据库的字段
 */
async function normalizeRecipePayload(body) {
  const title = String(body.title || '').trim()
  if (!title) throw badRequest('菜谱名称不能为空')
  if (title.length > 30) throw badRequest('菜谱名称不能超过 30 个字')

  // 分类：必须存在且是食材品类
  const categoryId = Number(body.categoryId)
  const [categoryRows] = await pool.query(
    "SELECT id FROM categories WHERE id = ? AND type = 'ingredient' LIMIT 1",
    [categoryId],
  )
  if (!categoryRows[0]) throw badRequest('请选择菜谱分类')

  const method = String(body.method || '').trim()
  if (!METHODS.includes(method)) throw badRequest('请选择烹饪方式')
  const difficulty = Number(body.difficulty)
  if (!DIFFICULTY[difficulty - 1]) throw badRequest('请选择难度')

  // 数值字段统一兜底：非法值按 0/默认值处理，避免 NaN 入库
  const timeMin = Math.max(0, Math.round(Number(body.timeMin) || 0))
  const baseServings = Math.max(1, Math.round(Number(body.baseServings) || 2))
  const calories = Math.max(0, Math.round(Number(body.calories) || 0))
  const nutrition = {}
  ;['protein', 'fat', 'carb', 'fiber', 'sodium'].forEach((key) => {
    nutrition[key] = Math.max(0, Number(body[key]) || 0)
  })

  // 食材行：前端传 ingredientId / amount / unit / optional
  const ingredientsInput = Array.isArray(body.ingredients) ? body.ingredients : []
  if (ingredientsInput.length === 0) throw badRequest('至少需要一条食材')
  const ingredientIds = [...new Set(ingredientsInput.map((row) => Number(row.ingredientId)))]
  const [ingredientRows] = await pool.query('SELECT id, name FROM ingredients WHERE id IN (?)', [
    ingredientIds,
  ])
  const ingredientNameById = new Map(ingredientRows.map((row) => [row.id, row.name]))
  const ingredientRowsNormalized = ingredientsInput.map((row) => {
    const ingredientId = Number(row.ingredientId)
    if (!ingredientNameById.has(ingredientId)) throw badRequest('食材不存在，请重新选择')
    const amount = Number(row.amount)
    if (!(amount > 0)) throw badRequest('食材用量必须大于 0')
    const unit = String(row.unit || 'g')
    if (!UNITS.includes(unit)) throw badRequest('食材单位不合法')
    return {
      ingredientId,
      amount: Math.round(amount * 100) / 100,
      unit,
      optional: Boolean(row.optional),
    }
  })

  // 步骤：至少一步，内容不能为空
  const stepsInput = Array.isArray(body.steps) ? body.steps : []
  if (stepsInput.length === 0) throw badRequest('至少需要一步烹饪步骤')
  const steps = stepsInput.map((step, index) => {
    const content = String(step.content || '').trim()
    if (!content) throw badRequest(`第 ${index + 1} 步内容不能为空`)
    return {
      order: index + 1,
      content,
      durationMin: Math.max(0, Math.round(Number(step.durationMin) || 0)),
    }
  })

  // 菜品分类：按食材品类近似映射（与 Mock 本地菜谱口径一致）
  const dishKey = DISH_KEY_BY_INGREDIENT_CATEGORY[categoryId] || 'other'
  const [dishRows] = await pool.query(
    "SELECT id FROM categories WHERE type = 'dish' AND `key` = ? LIMIT 1",
    [dishKey],
  )

  // 主料（列表「现有食材可做」用）：非可选的前 5 个食材名
  const mainIngredients = ingredientRowsNormalized
    .filter((row) => !row.optional)
    .map((row) => ingredientNameById.get(row.ingredientId))
    .filter(Boolean)
    .slice(0, 5)

  return {
    base: {
      title,
      cover: String(body.cover || ''),
      description: String(body.description || '').trim(),
      category_id: categoryId,
      dish_category_id: dishRows[0]?.id ?? null,
      method,
      difficulty,
      difficulty_stars: null,
      calories,
      kcal: calories,
      ...nutrition,
      time_min: timeMin,
      base_servings: baseServings,
      status: Number(body.status) === 0 ? 0 : 1,
      source: 'local',
      source_id: null,
      source_info: null,
      video_bv: null,
      video_title: null,
      has_text: 1,
      has_video: 0,
      tags: JSON.stringify([]),
      tools: JSON.stringify([]),
      images: JSON.stringify([]),
      main_ingredients: JSON.stringify(mainIngredients),
      emoji: '',
      heat_score: 0,
    },
    ingredients: ingredientRowsNormalized,
    steps,
  }
}

/**
 * 写入（或覆盖）菜谱的食材/步骤子表
 * @param {import('mysql2/promise').PoolConnection} conn 事务连接
 * @param {number} recipeId 菜谱 id
 * @param {object} payload normalizeRecipePayload 的返回值
 */
async function replaceRecipeChildren(conn, recipeId, payload) {
  await conn.query('DELETE FROM recipe_ingredients WHERE recipe_id = ?', [recipeId])
  await conn.query('DELETE FROM recipe_steps WHERE recipe_id = ?', [recipeId])
  // 食材行（sort 保留提交顺序）
  for (let index = 0; index < payload.ingredients.length; index += 1) {
    const row = payload.ingredients[index]
    await conn.query(
      `INSERT INTO recipe_ingredients
        (recipe_id, ingredient_id, name, standard_name, amount, unit, amount_text, per_servings, optional, sort)
       VALUES (?, ?, ?, ?, ?, ?, '', NULL, ?, ?)`,
      [recipeId, row.ingredientId, '', '', row.amount, row.unit, row.optional ? 1 : 0, index],
    )
  }
  // 步骤行
  for (const step of payload.steps) {
    await conn.query(
      'INSERT INTO recipe_steps (recipe_id, order_no, content, duration_min, group_name) VALUES (?, ?, ?, ?, ?)',
      [recipeId, step.order, step.content, step.durationMin, ''],
    )
  }
}

/**
 * 新增菜谱（管理员）
 * id 从 1 起的本地段分配：SELECT MAX(id) WHERE id < 10001 + 1，保证与导入菜谱 id 段隔离
 */
router.post('/', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const payload = await normalizeRecipePayload(req.body || {})
    const id = await withTransaction(async (conn) => {
      const [rows] = await conn.query(
        'SELECT COALESCE(MAX(id), 0) AS max_id FROM recipes WHERE id < ?',
        [IMPORTED_ID_START],
      )
      const nextId = Number(rows[0].max_id) + 1
      const base = payload.base
      await conn.query(
        `INSERT INTO recipes
          (id, title, cover, emoji, description, category_id, dish_category_id, method, difficulty,
           difficulty_stars, calories, kcal, protein, fat, carb, fiber, sodium,
           time_min, base_servings, status, source, source_id, source_info, video_bv, video_title,
           has_text, has_video, tags, tools, images, main_ingredients, heat_score)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nextId,
          base.title,
          base.cover,
          base.emoji,
          base.description,
          base.category_id,
          base.dish_category_id,
          base.method,
          base.difficulty,
          base.difficulty_stars,
          base.calories,
          base.kcal,
          base.protein,
          base.fat,
          base.carb,
          base.fiber,
          base.sodium,
          base.time_min,
          base.base_servings,
          base.status,
          base.source,
          base.source_id,
          base.source_info,
          base.video_bv,
          base.video_title,
          base.has_text,
          base.has_video,
          base.tags,
          base.tools,
          base.images,
          base.main_ingredients,
          base.heat_score,
        ],
      )
      await replaceRecipeChildren(conn, nextId, payload)
      return nextId
    })
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

/**
 * 编辑菜谱（管理员）：导入菜谱只读
 */
router.put('/:id', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT id, source FROM recipes WHERE id = ? LIMIT 1', [id])
    const recipe = rows[0]
    if (!recipe) throw notFound('菜谱不存在')
    if (Number(id) >= IMPORTED_ID_START || recipe.source !== 'local') {
      throw forbidden('导入菜谱为只读，请通过构建脚本维护')
    }

    const payload = await normalizeRecipePayload(req.body || {})
    await withTransaction(async (conn) => {
      const base = payload.base
      await conn.query(
        `UPDATE recipes SET
           title = ?, cover = ?, emoji = ?, description = ?, category_id = ?, dish_category_id = ?,
           method = ?, difficulty = ?, difficulty_stars = ?, calories = ?, kcal = ?,
           protein = ?, fat = ?, carb = ?, fiber = ?, sodium = ?,
           time_min = ?, base_servings = ?, status = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          base.title,
          base.cover,
          base.emoji,
          base.description,
          base.category_id,
          base.dish_category_id,
          base.method,
          base.difficulty,
          base.difficulty_stars,
          base.calories,
          base.kcal,
          base.protein,
          base.fat,
          base.carb,
          base.fiber,
          base.sodium,
          base.time_min,
          base.base_servings,
          base.status,
          id,
        ],
      )
      await conn.query(
        'UPDATE recipes SET tags = ?, tools = ?, images = ?, main_ingredients = ? WHERE id = ?',
        [base.tags, base.tools, base.images, base.main_ingredients, id],
      )
      await replaceRecipeChildren(conn, id, payload)
    })
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

/**
 * 删除菜谱（管理员）：导入菜谱只读；子表通过外键级联删除
 */
router.delete('/:id', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT id, source FROM recipes WHERE id = ? LIMIT 1', [id])
    const recipe = rows[0]
    if (!recipe) throw notFound('菜谱不存在')
    if (id >= IMPORTED_ID_START || recipe.source !== 'local') {
      throw forbidden('导入菜谱为只读，不能删除')
    }
    await pool.query('DELETE FROM recipes WHERE id = ?', [id])
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

/**
 * 上下架（管理员）：导入菜谱只读
 */
router.put('/:id/status', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT id, source FROM recipes WHERE id = ? LIMIT 1', [id])
    const recipe = rows[0]
    if (!recipe) throw notFound('菜谱不存在')
    if (id >= IMPORTED_ID_START || recipe.source !== 'local') {
      throw forbidden('导入菜谱为只读，不能修改上下架状态')
    }
    const status = Number(req.body?.status) === 0 ? 0 : 1
    await pool.query('UPDATE recipes SET status = ? WHERE id = ?', [status, id])
    sendOk(res, { id, status })
  } catch (error) {
    next(error)
  }
})

export default router
