// 家庭设置接口（R9b）：成员数 / 周预算 / 忌口食材 / 常备调料
// 存储说明：忌口写入 user_preference.type='diet'，常备调料写入 type='pantry'（重复提交时整组替换）。
import { Router } from 'express'

import { withTransaction } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { badRequest } from '../utils/errors.js'
import { getFamilySettings } from '../utils/business.js'

const router = Router()

// 设置与偏好由已认证家庭共享。
router.use(authenticate, requireFamily)

/**
 * 把字符串数组去重并去掉空白项；非法输入返回 null（表示本次不改该字段）
 * @param {unknown} value 入参
 * @returns {string[]|null}
 */
function normalizeNameList(value) {
  if (!Array.isArray(value)) return null
  const names = value.map((item) => String(item).trim()).filter(Boolean)
  return [...new Set(names)]
}

/** 查询家庭设置 */
router.get('/', async (req, res, next) => {
  try {
    sendOk(res, await getFamilySettings(req.user.familyId))
  } catch (error) {
    next(error)
  }
})

/**
 * 保存家庭设置：只更新传入字段；名称数组整组替换
 * body 可选：memberCount / weekBudgetFen / preferences / defaultPantry
 */
router.put('/', async (req, res, next) => {
  try {
    const body = req.body || {}
    const memberCount = body.memberCount === undefined ? null : Math.round(Number(body.memberCount))
    if (memberCount !== null && !(memberCount >= 1 && memberCount <= 10)) {
      throw badRequest('家庭成员数需为 1-10')
    }
    const weekBudgetFen =
      body.weekBudgetFen === undefined ? null : Math.round(Number(body.weekBudgetFen))
    if (weekBudgetFen !== null && (!Number.isFinite(weekBudgetFen) || weekBudgetFen < 0)) {
      throw badRequest('周预算不能为负数')
    }
    const preferences = normalizeNameList(body.preferences)
    const defaultPantry = normalizeNameList(body.defaultPantry)
    const familyId = req.user.familyId

    await withTransaction(async (conn) => {
      // 同一家设置保存先锁家庭行，保证整组替换不会交错执行。
      if (preferences !== null || defaultPantry !== null) {
        await conn.query('SELECT id FROM family WHERE id = ? FOR UPDATE', [familyId])
      }
      // 1) 更新家庭基础字段（未传的字段保持原值）
      const updates = []
      const params = []
      if (memberCount !== null) {
        updates.push('member_count = ?')
        params.push(memberCount)
      }
      if (weekBudgetFen !== null) {
        updates.push('week_budget_fen = ?')
        params.push(weekBudgetFen)
      }
      if (updates.length) {
        await conn.query(`UPDATE family SET ${updates.join(', ')} WHERE id = ?`, [
          ...params,
          familyId,
        ])
      }

      // 2) 偏好整组替换：先删该类型旧值，再批量插入新值
      const replacePreferences = async (type, values) => {
        await conn.query('DELETE FROM user_preference WHERE family_id = ? AND type = ?', [
          familyId,
          type,
        ])
        if (values.length === 0) return
        const rows = values.map((value) => [familyId, type, value])
        await conn.query('INSERT INTO user_preference (family_id, type, value) VALUES ?', [rows])
      }
      if (preferences !== null) await replacePreferences('diet', preferences)
      if (defaultPantry !== null) await replacePreferences('pantry', defaultPantry)
    })

    sendOk(res, await getFamilySettings(familyId))
  } catch (error) {
    next(error)
  }
})

export default router
