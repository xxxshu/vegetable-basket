// 管理员用户管理：查询普通账号，以及按家庭规则删除账号。
import { Router } from 'express'

import { withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { badRequest } from '../utils/errors.js'
import { deleteFamilyUser } from '../utils/family-members.js'

const router = Router()

// 账号列表和删除都需要平台管理员身份。
router.use(authenticate, requireAdmin)

/** 按用户名或昵称搜索普通账号，列表采用与管理端表格一致的分页结构。 */
router.get('/', async (req, res, next) => {
  try {
    // 页码、页大小用整数，避免无效参数传入 LIMIT 和 OFFSET。
    const page = Math.max(1, Math.min(4294967295, Math.floor(Number(req.query.page)) || 1))
    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(req.query.pageSize)) || 10))
    const keyword = String(req.query.keyword ?? '').trim()

    // 让百分号和下划线也能作为用户名里的字面字符搜索。
    const search = '%' + keyword.replace(/[!%_]/g, '!$&') + '%'
    const where = keyword
      ? "WHERE u.role = 'family' AND (u.username LIKE ? ESCAPE '!' OR u.nickname LIKE ? ESCAPE '!')"
      : "WHERE u.role = 'family'"
    const params = keyword ? [search, search] : []

    // 事务让计数和当前页使用同一份快照，并发删除时页码口径一致。
    const result = await withTransaction(async (conn) => {
      const [[{ total }]] = await conn.query(
        `SELECT COUNT(*) AS total FROM users u ${where}`,
        params,
      )
      const [rows] = await conn.query(
        `SELECT u.id, u.username, u.nickname, u.created_at, u.joined_at, u.family_id, f.owner_user_id
         FROM users u LEFT JOIN family f ON f.id = u.family_id
         ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`,
        [...params, pageSize, (page - 1) * pageSize],
      )

      // 只返回表格展示所需字段，户主身份由真实家庭关系计算。
      const list = rows.map((row) => ({
        id: row.id,
        username: row.username,
        nickname: row.nickname,
        createdAt: row.created_at,
        joinedAt: row.joined_at,
        familyId: row.family_id,
        isFamilyOwner: row.id === row.owner_user_id,
      }))
      return { list, total: Number(total), page, pageSize }
    })
    sendOk(res, result)
  } catch (error) {
    next(error)
  }
})

/** 删除一个普通账号。事务负责户主继任和无成员家庭的清理。 */
router.delete('/:id', async (req, res, next) => {
  try {
    // 用户主键为无符号整数，拒绝小数、科学计数法和越界值。
    const userId = Number(req.params.id)
    if (!/^\d+$/.test(req.params.id) || !(userId > 0 && userId <= 4294967295)) {
      throw badRequest('用户编号无效')
    }
    sendOk(res, await deleteFamilyUser(userId))
  } catch (error) {
    next(error)
  }
})

export default router
