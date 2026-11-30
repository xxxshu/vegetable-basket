// 支出接口（R9b）：查询支出记录（统计页 / 后续扩展用）
import { Router } from 'express'

import { pool } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'

const router = Router()

/**
 * 查询支出记录：按日期倒序返回
 * @query weeks 可选（暂不限制范围，保持接口与 Mock 一致）
 */
router.get('/', authenticate, requireFamily, async (req, res, next) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, family_id, date, amount_fen, category_id, note FROM expenses WHERE family_id = ? ORDER BY date DESC, id DESC',
      [req.user.familyId],
    )
    sendOk(
      res,
      rows.map((row) => ({
        id: Number(row.id),
        familyId: Number(row.family_id),
        date: row.date,
        amountFen: Number(row.amount_fen),
        categoryId: row.category_id === null ? null : Number(row.category_id),
        note: row.note,
      })),
    )
  } catch (error) {
    next(error)
  }
})

export default router
