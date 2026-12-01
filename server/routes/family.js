// 家庭协作与设置：邀请、真实成员、周预算、忌口和常备调料。
// 存储说明：忌口写入 user_preference.type='diet'，常备调料写入 type='pantry'（重复提交时整组替换）。
import { Router } from 'express'

import { withTransaction } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { getFamilySettings } from '../utils/business.js'
import { badRequest } from '../utils/errors.js'
import { getFamilyMembers, joinFamily, lockFamily } from '../utils/family-members.js'

const router = Router()

// 设置与偏好由已认证家庭共享。
router.use(authenticate, requireFamily)

/** 查询当前账号的邀请码和同一家庭成员。 */
router.get('/members', async (req, res, next) => {
  try {
    sendOk(res, await getFamilyMembers(req.user.id))
  } catch (error) {
    next(error)
  }
})

/** 用户明确确认清理旧家庭后，尝试加入邀请码指向的当前家庭。 */
router.post('/join', async (req, res, next) => {
  try {
    // 邀请码手动输入时允许两端空格和大小写差异。
    const inviteCode =
      typeof req.body?.inviteCode === 'string' ? req.body.inviteCode.trim().toUpperCase() : ''
    if (!inviteCode) throw badRequest('请输入邀请码')
    if (!/^[0-9A-F]{10}$/.test(inviteCode)) throw badRequest('邀请码无效')
    if (req.body?.confirm !== true) throw badRequest('请确认清理原家庭数据后再加入')

    const user = await joinFamily(req.user, inviteCode)
    sendOk(res, user)
  } catch (error) {
    next(error)
  }
})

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
 * body 可选：weekBudgetFen / preferences / defaultPantry
 */
router.put('/', async (req, res, next) => {
  try {
    const body = req.body || {}
    const weekBudgetFen =
      body.weekBudgetFen === undefined ? null : Math.round(Number(body.weekBudgetFen))
    if (weekBudgetFen !== null && (!Number.isFinite(weekBudgetFen) || weekBudgetFen < 0)) {
      throw badRequest('周预算不能为负数')
    }
    const preferences = normalizeNameList(body.preferences)
    const defaultPantry = normalizeNameList(body.defaultPantry)
    const familyId = req.user.familyId

    await withTransaction(async (conn) => {
      // 与加入其他家庭的清理互斥，确保正在变化的旧家庭不会继续写入偏好。
      await lockFamily(conn, familyId)

      // 家庭人数由成员关系实时计算，基础设置只更新显式提供的周预算。
      if (weekBudgetFen !== null) {
        await conn.query('UPDATE family SET week_budget_fen = ? WHERE id = ?', [
          weekBudgetFen,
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
