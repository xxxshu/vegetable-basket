// 一周计划接口（R9b）：查询本周、增改删计划项、修改本周预算
// 业务口径与 Mock / 前端计划页保持一致：仅本周、过去日期禁用、份数 1–10。
import { Router } from 'express'

import { pool } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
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

// 所有计划操作只使用已经认证的家庭归属。
router.use(authenticate, requireFamily)

// 餐次白名单：与前端计划页/数据模型一致
const MEAL_TYPES = ['breakfast', 'lunch', 'dinner']

/**
 * 组装某周计划响应（预算 + 已排计划项 + 菜谱摘要/每份成本）
 * @param {number} familyId 已认证的家庭 ID
 * @param {string} weekStart 周一日期
 * @returns {Promise<object>} { weekStart, memberCount, budgetFen, items }
 */
async function buildPlanPayload(familyId, weekStart) {
  const [family, { plan, items }] = await Promise.all([
    getFamilySettings(familyId),
    getWeekPlanItems(familyId, weekStart),
  ])
  const recipeRows = await getRecipeSummaryRows(items.map((item) => item.recipe_id))
  const costMap = await getRecipeCostMap(recipeRows)
  const recipeRowById = new Map(recipeRows.map((row) => [Number(row.id), row]))
  return {
    weekStart,
    // 智能配菜的加入弹窗可按真实家庭人数预填份数。
    memberCount: family.memberCount,
    // 计划单独设置过预算就用计划的，否则继承家庭周预算（R4 口径）
    budgetFen: plan?.budget_fen ?? family.weekBudgetFen,
    items: items.map((item) => toPlanItemResponse(item, recipeRowById, costMap)),
  }
}

/**
 * 确保某周计划行存在（不存在则创建一条空计划）
 * @param {number} familyId 已认证的家庭 ID
 * @param {string} weekStart 周一日期
 * @returns {Promise<number>} 家庭周计划 ID
 */
async function ensurePlan(familyId, weekStart) {
  // 借家庭与周的唯一键复用已存在的周计划，并发创建也会返回同一个 ID。
  const [result] = await pool.query(
    `INSERT INTO meal_plans (family_id, week_start, budget_fen) VALUES (?, ?, NULL)
     ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
    [familyId, weekStart],
  )
  return result.insertId
}

/**
 * 查询某一周计划
 * @query weekStart 周一日期（缺省本周）
 */
router.get('/', async (req, res, next) => {
  try {
    const weekStart = String(req.query.weekStart || getWeekStart(new Date()))
    sendOk(res, await buildPlanPayload(req.user.familyId, weekStart))
  } catch (error) {
    next(error)
  }
})

/**
 * 添加计划项：仅本周、今天及以后、日期在本周内
 * body: { weekStart, date, mealType, recipeId, servings }
 */
router.post('/items', async (req, res, next) => {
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

    // 家庭新增计划只选当前上架菜谱，已有历史计划依照原记录展示。
    const [recipeRows] = await pool.query('SELECT id FROM recipes WHERE id = ? AND status = 1', [
      Number(body.recipeId),
    ])
    if (!recipeRows[0]) throw notFound('菜谱不存在')

    // 份数限制 1–10，与前端 el-input-number 一致
    const servings = Math.max(1, Math.min(10, Number(body.servings) || 1))
    const familyId = req.user.familyId
    const planId = await ensurePlan(familyId, weekStart)
    const [result] = await pool.query(
      'INSERT INTO meal_plan_items (plan_id, date, meal_type, recipe_id, servings, sort) VALUES (?, ?, ?, ?, ?, ?)',
      [planId, date, body.mealType, Number(body.recipeId), servings, 0],
    )
    // 返回新增后的完整计划项（含菜谱摘要与每份成本）
    const payload = await buildPlanPayload(familyId, weekStart)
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
router.put('/items/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const familyId = req.user.familyId
    // 计划项只有 plan_id，由父计划决定归属，也直接拿到响应所需的周。
    const [rows] = await pool.query(
      `SELECT i.servings, p.week_start FROM meal_plan_items i
       JOIN meal_plans p ON p.id = i.plan_id WHERE i.id = ? AND p.family_id = ?`,
      [id, familyId],
    )
    const item = rows[0]
    if (!item) throw notFound('计划项不存在')

    const servings = Math.max(1, Math.min(10, Number(req.body?.servings) || item.servings))
    const [result] = await pool.query(
      `UPDATE meal_plan_items i JOIN meal_plans p ON p.id = i.plan_id
       SET i.servings = ? WHERE i.id = ? AND p.family_id = ?`,
      [servings, id, familyId],
    )
    if (!result.affectedRows) throw notFound('计划项不存在')
    const payload = await buildPlanPayload(familyId, item.week_start)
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
router.delete('/items/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    // 一条 SQL 同时检查父计划归属并删除，只允许操作当前家庭的项。
    const [result] = await pool.query(
      `DELETE i FROM meal_plan_items i JOIN meal_plans p ON p.id = i.plan_id
       WHERE i.id = ? AND p.family_id = ?`,
      [id, req.user.familyId],
    )
    if (!result.affectedRows) throw notFound('计划项不存在')
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

/**
 * 修改本周预算：只写当前计划，不回写家庭设置（R4 口径）
 */
router.put('/budget', async (req, res, next) => {
  try {
    const weekStart = String(req.body?.weekStart || '').trim()
    if (!weekStart) throw badRequest('缺少周起始日期')
    const budgetFen = Math.round(Number(req.body?.budgetFen))
    if (!Number.isFinite(budgetFen) || budgetFen < 0) throw badRequest('周预算不能为负数')

    // 周计划由家庭和周共同定位，预算只写回本家庭。
    const familyId = req.user.familyId
    const planId = await ensurePlan(familyId, weekStart)
    await pool.query('UPDATE meal_plans SET budget_fen = ? WHERE id = ? AND family_id = ?', [
      budgetFen,
      planId,
      familyId,
    ])
    sendOk(res, { weekStart, budgetFen })
  } catch (error) {
    next(error)
  }
})

export default router
