// 数据统计接口（R9b）：支出趋势 / 品类占比 / 菜谱分布（R7 已移除营养雷达）
import { Router } from 'express'

import { aggregateShoppingList } from '../../src/utils/aggregate.js'
import { pool } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import {
  buildShoppingInput,
  getFamilySettings,
  getRecentWeekStarts,
  isDateInWeek,
  normalizeWeeks,
} from '../utils/business.js'

const router = Router()

/**
 * 支出趋势：按周汇总 expenses（金额单位：分），预算取当前家庭周预算
 * @query weeks 1/4/8（默认 8）
 * @returns {Promise<Array<{ weekStart:string, budget:number, actual:number }>>}
 */
router.get('/expense-trend', authenticate, requireFamily, async (req, res, next) => {
  try {
    const weeks = normalizeWeeks(req.query.weeks ?? 8)
    const weekStarts = getRecentWeekStarts(weeks)
    const familyId = req.user.familyId
    const family = await getFamilySettings(familyId)
    // 一次查出范围内支出，再按周分桶（比每周一次 COUNT 查询更省连接）
    const rangeStart = weekStarts[0]
    const [expenseRows] = await pool.query(
      'SELECT date, amount_fen FROM expenses WHERE family_id = ? AND date >= ?',
      [familyId, rangeStart],
    )
    sendOk(
      res,
      weekStarts.map((weekStart) => ({
        weekStart,
        budget: family.weekBudgetFen,
        actual: expenseRows
          .filter((row) => isDateInWeek(String(row.date), weekStart))
          .reduce((sum, row) => sum + Number(row.amount_fen), 0),
      })),
    )
  } catch (error) {
    next(error)
  }
})

/**
 * 品类占比：优先按已确认核算的实际金额；没有核算数据时回退为计划聚合的预估金额
 * @query weeks 1/4/8（默认 4）
 * @returns {Promise<Array<{ categoryName:string, amount:number }>>}
 */
router.get('/category-share', authenticate, requireFamily, async (req, res, next) => {
  try {
    const weeks = normalizeWeeks(req.query.weeks)
    const weekStarts = getRecentWeekStarts(weeks)
    const categoryAmount = new Map()
    const familyId = req.user.familyId

    // 1) 优先：范围内已确认核算的实际金额（按食材品类汇总）
    const [doneRows] = await pool.query(
      `SELECT COALESCE(sai.category_id, i.category_id) AS category_id, c.name AS category_name,
              sai.price_fen
       FROM shopping_account_items sai
       JOIN shopping_accounts sa ON sa.id = sai.account_id
       LEFT JOIN ingredients i ON i.id = sai.ingredient_id
       LEFT JOIN categories c ON c.id = COALESCE(sai.category_id, i.category_id)
       WHERE sa.family_id = ? AND sa.status = 'done' AND sa.week_start IN (?)`,
      [familyId, weekStarts],
    )
    doneRows.forEach((row) => {
      if (!row.category_name) return
      categoryAmount.set(
        row.category_name,
        (categoryAmount.get(row.category_name) || 0) + (Number(row.price_fen) || 0),
      )
    })

    // 2) 回退：按计划预估金额（复用采购聚合纯函数，不重复实现计价逻辑）
    if (doneRows.length === 0) {
      for (const weekStart of weekStarts) {
        const input = await buildShoppingInput(familyId, weekStart)
        if (input.weekItems.length === 0) continue
        const aggregation = aggregateShoppingList(input)
        aggregation.groups.forEach((group) => {
          const amount = group.items.reduce((sum, item) => sum + (Number(item.priceFen) || 0), 0)
          if (amount > 0) {
            categoryAmount.set(
              group.categoryName,
              (categoryAmount.get(group.categoryName) || 0) + amount,
            )
          }
        })
      }
    }

    sendOk(
      res,
      [...categoryAmount.entries()]
        .map(([categoryName, amount]) => ({ categoryName, amount }))
        .sort((a, b) => b.amount - a.amount),
    )
  } catch (error) {
    next(error)
  }
})

/**
 * 菜谱分布：上架菜谱按烹饪方式统计数量（全库口径，不随时间范围变化）
 * @returns {Promise<Array<{ method:string, count:number }>>}
 */
router.get('/recipe-distribution', authenticate, async (req, res, next) => {
  try {
    const [rows] = await pool.query(
      `SELECT method, COUNT(*) AS count FROM recipes WHERE status = 1
       GROUP BY method ORDER BY count DESC, method ASC`,
    )
    sendOk(
      res,
      rows.map((row) => ({ method: row.method, count: Number(row.count) })),
    )
  } catch (error) {
    next(error)
  }
})

export default router
