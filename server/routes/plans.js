// 一周计划：按家庭读取本周，按北京时间限制新增日期，份数 1–10。
import { Router } from 'express'

import { MEAL_LABEL } from '../../src/utils/constants.js'
import { addDays, getBeijingDate, getWeekStart } from '../../src/utils/date.js'
import { withTransaction } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { badRequest, notFound } from '../utils/errors.js'
import {
  getFamilySettings,
  getRecipeSummaryRows,
  getWeekPlanItems,
  toPlanItemResponse,
} from '../utils/business.js'
import { lockFamilyActor } from '../utils/family-activities.js'
import { buildDeductions, loadCookingDraft } from '../utils/plan-cooking.js'

const router = Router()

// 所有计划操作只使用已经认证的家庭归属。
router.use(authenticate, requireFamily)

/**
 * 组装某周计划响应，含实际家庭人数和菜谱摘要。
 * @param {number} familyId 已认证的家庭 ID
 * @param {string} weekStart 周一日期
 * @returns {Promise<object>} { weekStart, memberCount, items }
 */
async function buildPlanPayload(familyId, weekStart) {
  const [family, { items }] = await Promise.all([
    getFamilySettings(familyId),
    getWeekPlanItems(familyId, weekStart),
  ])
  const recipeRows = await getRecipeSummaryRows(items.map((item) => item.recipe_id))
  const recipeRowById = new Map(recipeRows.map((row) => [Number(row.id), row]))
  return {
    weekStart,
    // 计划页的「一键填入」按真实家庭人数安排推荐餐次。
    memberCount: family.memberCount,
    items: items.map((item) => toPlanItemResponse(item, recipeRowById)),
  }
}

/**
 * 确保某周计划行存在（不存在则创建一条空计划）
 * @param {number} familyId 已认证的家庭 ID
 * @param {string} weekStart 周一日期
 * @returns {Promise<number>} 家庭周计划 ID
 */
async function ensurePlan(conn, familyId, weekStart) {
  // 借家庭与周的唯一键复用已存在的周计划，并发创建也会返回同一个 ID。
  const [result] = await conn.query(
    `INSERT INTO meal_plans (family_id, week_start) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
    [familyId, weekStart],
  )
  return result.insertId
}

/** 一律从父计划获取家庭归属；正在修改时锁住现有行直到事务结束。 */
async function loadItem(conn, familyId, id, lock = false) {
  if (!Number.isSafeInteger(id) || id < 1) throw notFound('计划项不存在')
  const [[item]] = await conn.query(
    `SELECT i.*, p.week_start FROM meal_plan_items i JOIN meal_plans p ON p.id = i.plan_id
     WHERE i.id = ? AND p.family_id = ?${lock ? ' FOR UPDATE' : ''}`,
    [id, familyId],
  )
  if (!item) throw notFound('计划项不存在')
  return item
}

/** 新增与修改共用 1–10 的整数限制；不截断用户输入。 */
function parseServings(value) {
  const servings = Number(value)
  if (
    !['number', 'string'].includes(typeof value) ||
    !Number.isInteger(servings) ||
    servings < 1 ||
    servings > 10
  ) {
    throw badRequest('份数须为 1–10 的整数')
  }
  return servings
}

/** 按需组装单项返回值，不重新拉取整周。 */
async function itemResponse(item, conn) {
  const rows = await getRecipeSummaryRows([item.recipe_id], conn)
  return toPlanItemResponse(item, new Map(rows.map((row) => [Number(row.id), row])))
}

/** 查询当前家庭本周的计划、家庭人数和菜谱摘要。 */
router.get('/', async (req, res, next) => {
  try {
    // 数据库以周一标识一周，由服务端统一按北京时间确定查询范围。
    const weekStart = getWeekStart(getBeijingDate())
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
    if (!Object.hasOwn(MEAL_LABEL, body.mealType)) throw badRequest('餐次不合法')
    const date = String(body.date)
    const servings = parseServings(body.servings)
    const recipeId = Number(body.recipeId)
    if (!Number.isSafeInteger(recipeId) || recipeId < 1) throw badRequest('菜谱 ID 不合法')
    const familyId = req.user.familyId
    const saved = await withTransaction(async (conn) => {
      // 与成员、冰箱的事务使用同一加锁顺序；等待锁后再判断实际日期。
      await lockFamilyActor(conn, req.user)
      const today = getBeijingDate()
      if (weekStart !== getWeekStart(today)) throw badRequest('只能安排本周的计划')
      if (date < today) throw badRequest('不能安排过去的日期')
      if (
        date > addDays(weekStart, 6) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        addDays(date, 0) !== date
      ) {
        throw badRequest('日期不在本周内')
      }
      const [[recipe]] = await conn.query(
        'SELECT id FROM recipes WHERE id = ? AND status = 1 LOCK IN SHARE MODE',
        [recipeId],
      )
      if (!recipe) throw notFound('菜谱不存在')

      // 数据库唯一键定义同格同菜；锁内判断上限，并保留已做份数。
      const planId = await ensurePlan(conn, familyId, weekStart)
      const [[existing]] = await conn.query(
        `SELECT * FROM meal_plan_items WHERE plan_id = ? AND date = ? AND meal_type = ?
         AND recipe_id = ? FOR UPDATE`,
        [planId, date, body.mealType, recipeId],
      )
      if (existing) {
        // 已做记录是家庭共享事实，不能再通过重复添加同菜来改变计划总份数。
        if (existing.cooked_servings > 0) throw badRequest('已有做菜记录，不能继续修改这条计划')
        if (existing.servings + servings > 10) throw badRequest('同一餐的同一道菜最多安排 10 份')
        await conn.query(
          'UPDATE meal_plan_items SET servings = servings + ?, version = version + 1 WHERE id = ?',
          [servings, existing.id],
        )
        return itemResponse(await loadItem(conn, familyId, existing.id), conn)
      }
      const [result] = await conn.query(
        'INSERT INTO meal_plan_items (plan_id, date, meal_type, recipe_id, servings) VALUES (?, ?, ?, ?, ?)',
        [planId, date, body.mealType, recipeId, servings],
      )
      return itemResponse(await loadItem(conn, familyId, result.insertId), conn)
    })
    sendOk(res, saved)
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
    const servings = parseServings(req.body?.servings)
    const { familyId } = req.user
    const updated = await withTransaction(async (conn) => {
      await lockFamilyActor(conn, req.user)
      const item = await loadItem(conn, familyId, id, true)
      if (item.date < getBeijingDate()) throw badRequest('不能修改过去的计划')
      // 一旦登记过做菜，份数即成为历史记录的一部分，不允许再编辑。
      if (item.cooked_servings > 0) throw badRequest('已有做菜记录，不能修改这条计划')
      // 修改目标份数会使之前开启的扣减抽屉失效。
      if (servings !== item.servings) {
        await conn.query(
          'UPDATE meal_plan_items SET servings = ?, version = version + 1 WHERE id = ?',
          [servings, id],
        )
      }
      return itemResponse(await loadItem(conn, familyId, id), conn)
    })
    sendOk(res, updated)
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
    await withTransaction(async (conn) => {
      await lockFamilyActor(conn, req.user)
      const item = await loadItem(conn, req.user.familyId, id, true)
      if (item.date < getBeijingDate()) throw badRequest('不能删除过去的计划')
      if (item.cooked_servings > 0) throw badRequest('已有做菜记录，不能删除这条计划')
      await conn.query('DELETE FROM meal_plan_items WHERE id = ?', [id])
    })
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

/** 读取本次未做份数的主要食材；只返回可用数字，不暴露其他家庭或底层批次。 */
router.get('/items/:id/cooking', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const draft = await withTransaction(async (conn) => {
      const item = await loadItem(conn, familyId, Number(req.params.id))
      return loadCookingDraft(conn, item, familyId, getBeijingDate())
    })
    sendOk(res, {
      ...draft,
      rows: draft.rows.map(({ key, name, unit, suggestedAmount, available, incompatible }) => ({
        key,
        name,
        unit,
        suggestedAmount,
        available,
        incompatible,
      })),
    })
  } catch (error) {
    next(error)
  }
})

/** 以抽屉打开时的版本为准；扣量及登记在同一事务内成功或一起回滚。 */
router.post('/items/:id/cooking', async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const { familyId } = req.user
    const { version, rows } = req.body || {}
    if (!Number.isSafeInteger(version) || version < 0) throw badRequest('缺少有效计划版本')
    const result = await withTransaction(async (conn) => {
      await lockFamilyActor(conn, req.user)
      const item = await loadItem(conn, familyId, id, true)
      // 版本来自抽屉预览；另一人先改计划或登记时，旧表单不能覆盖新状态。
      if (item.version !== version) throw badRequest('计划已变化，请刷新用量后重试')
      const today = getBeijingDate()
      // 锁定批次后重算真实可用量，不能信任浏览器看到的库存快照。
      const draft = await loadCookingDraft(conn, item, familyId, today, true)
      const changes = buildDeductions(draft, rows)
      if (getBeijingDate() !== today) throw badRequest('已跨天，请返回当前计划刷新')
      // 整张用量表过校验后才写；归零批次删除，其余批次更新，任一步失败都会整体回滚。
      for (const change of changes) {
        if (change.remove) {
          await conn.query('DELETE FROM pantry_items WHERE id = ? AND family_id = ?', [
            change.id,
            familyId,
          ])
        } else {
          await conn.query(
            'UPDATE pantry_items SET amount = ?, unit = ? WHERE id = ? AND family_id = ?',
            [change.amount, change.unit, change.id, familyId],
          )
        }
      }
      await conn.query(
        // 本次覆盖全部剩余份数；推进版本使重复提交失效。
        'UPDATE meal_plan_items SET cooked_servings = servings, version = version + 1 WHERE id = ?',
        [id],
      )
      return { id, cookedServings: item.servings, version: version + 1 }
    })
    sendOk(res, result)
  } catch (error) {
    next(error)
  }
})

export default router
