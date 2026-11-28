// 一周计划接口（R9b）：查询本周、增改删计划项、修改本周预算
// 业务口径与 Mock / 前端计划页保持一致：仅本周、过去日期禁用、份数 1–10。
import { Router } from 'express'

import { pool } from '../db/pool.js'
import { authenticate } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { badRequest, notFound } from '../utils/errors.js'
import {
  addDays,
  formatDate,
  getFamilySettings,
  getRecipeCostMap,
  getRecipeSummaryRows,
  getWeekPlanItems,
  getWeekStart,
  toPlanItemResponse,
} from '../utils/business.js'

const router = Router()

// 餐次白名单：与前端计划页/数据模型一致
const MEAL_TYPES = ['breakfast', 'lunch', 'dinner']

/**
 * 组装某周计划响应（预算 + 已排计划项 + 菜谱摘要/每份成本）
 * @param {string} weekStart 周一日期
 * @returns {Promise<object>} { weekStart, budgetFen, items }
 */
async function buildPlanPayload(weekStart) {
  const [family, { plan, items }] = await Promise.all([
    getFamilySettings(),
    getWeekPlanItems(weekStart),
  ])
  const recipeRows = await getRecipeSummaryRows(items.map((item) => item.recipe_id))
  const costMap = await getRecipeCostMap(recipeRows)
  const recipeRowById = new Map(recipeRows.map((row) => [Number(row.id), row]))
  return {
    weekStart,
    // 计划单独设置过预算就用计划的，否则继承家庭周预算（R4 口径）
    budgetFen: plan?.budget_fen ?? family.weekBudgetFen,
    items: items.map((item) => toPlanItemResponse(item, recipeRowById, costMap)),
  }
}

/**
 * 确保某周计划行存在（不存在则创建一条空计划）
 * @param {string} weekStart 周一日期
 * @returns {Promise<object>} meal_plans 行
 */
async function ensurePlan(weekStart) {
  const [rows] = await pool.query(
    'SELECT * FROM meal_plans WHERE family_id = 1 AND week_start = ? LIMIT 1',
    [weekStart],
  )
  if (rows[0]) return rows[0]
  const [result] = await pool.query(
    'INSERT INTO meal_plans (family_id, week_start, budget_fen) VALUES (1, ?, NULL)',
    [weekStart],
  )
  return { id: result.insertId, family_id: 1, week_start: weekStart, budget_fen: null }
}

/**
 * 查询某一周计划
 * @query weekStart 周一日期（缺省本周）
 */
router.get('/', authenticate, async (req, res, next) => {
  try {
    const weekStart = String(req.query.weekStart || getWeekStart(new Date()))
    sendOk(res, await buildPlanPayload(weekStart))
  } catch (error) {
    next(error)
  }
})

/**
 * 添加计划项：仅本周、今天及以后、日期在本周内
 * body: { weekStart, date, mealType, recipeId, servings }
 */
router.post('/items', authenticate, async (req, res, next) => {
  try {
    const body = req.body || {}
    const weekStart = String(body.weekStart || '').trim()
    if (!weekStart) throw badRequest('缺少周起始日期')
    if (!body.date || !body.mealType || !body.recipeId) throw badRequest('计划项参数不完整')
    if (!MEAL_TYPES.includes(body.mealType)) throw badRequest('餐次不合法')

    // R4：只允许安排本周、今天及以后的日期（服务端再校验一次，防止绕过前端）
    const today = formatDate(new Date())
    const currentWeekStart = getWeekStart(new Date())
    const date = String(body.date)
    if (weekStart !== currentWeekStart) throw badRequest('只能安排本周的计划')
    if (date < today) throw badRequest('不能安排过去的日期')
    if (date < weekStart || date > addDays(weekStart, 6)) throw badRequest('日期不在本周内')

    // 菜谱必须存在（含导入菜谱）
    const [recipeRows] = await pool.query('SELECT id FROM recipes WHERE id = ? LIMIT 1', [
      Number(body.recipeId),
    ])
    if (!recipeRows[0]) throw notFound('菜谱不存在')

    // 份数限制 1–10，与前端 el-input-number 一致
    const servings = Math.max(1, Math.min(10, Number(body.servings) || 1))
    const plan = await ensurePlan(weekStart)
    const [result] = await pool.query(
      'INSERT INTO meal_plan_items (plan_id, date, meal_type, recipe_id, servings, sort) VALUES (?, ?, ?, ?, ?, ?)',
      [plan.id, date, body.mealType, Number(body.recipeId), servings, 0],
    )
    // 返回新增后的完整计划项（含菜谱摘要与每份成本）
    const payload = await buildPlanPayload(weekStart)
    sendOk(
      res,
      payload.items.find((item) => item.id === Number(result.insertId)),
    )
  } catch (error) {
    next(error)
  }
})

/**
 * 修改计划项（主要改份数）
 */
router.put('/items/:id', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM meal_plan_items WHERE id = ? LIMIT 1', [id])
    const item = rows[0]
    if (!item) throw notFound('计划项不存在')

    const servings = Math.max(1, Math.min(10, Number(req.body?.servings) || item.servings))
    await pool.query('UPDATE meal_plan_items SET servings = ? WHERE id = ?', [servings, id])

    const [planRows] = await pool.query('SELECT week_start FROM meal_plans WHERE id = ? LIMIT 1', [
      item.plan_id,
    ])
    const payload = await buildPlanPayload(planRows[0].week_start)
    sendOk(
      res,
      payload.items.find((row) => row.id === id),
    )
  } catch (error) {
    next(error)
  }
})

/**
 * 删除计划项
 */
router.delete('/items/:id', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT id FROM meal_plan_items WHERE id = ? LIMIT 1', [id])
    if (!rows[0]) throw notFound('计划项不存在')
    await pool.query('DELETE FROM meal_plan_items WHERE id = ?', [id])
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

/**
 * 修改本周预算：只写当前计划，不回写家庭设置（R4 口径）
 */
router.put('/budget', authenticate, async (req, res, next) => {
  try {
    const weekStart = String(req.body?.weekStart || '').trim()
    if (!weekStart) throw badRequest('缺少周起始日期')
    const budgetFen = Math.round(Number(req.body?.budgetFen))
    if (!Number.isFinite(budgetFen) || budgetFen < 0) throw badRequest('周预算不能为负数')

    const plan = await ensurePlan(weekStart)
    await pool.query('UPDATE meal_plans SET budget_fen = ? WHERE id = ?', [budgetFen, plan.id])
    sendOk(res, { weekStart, budgetFen })
  } catch (error) {
    next(error)
  }
})

export default router
