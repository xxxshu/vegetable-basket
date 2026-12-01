// 登录和注册返回同一份会话结构，/me 从数据库恢复当前家庭身份。
import { Router } from 'express'

import { DEFAULT_PANTRY } from '../../src/utils/constants.js'
import { pool, withTransaction } from '../db/pool.js'
import { authenticate } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { ApiError, badRequest } from '../utils/errors.js'
import { withInviteCode } from '../utils/invite.js'
import { toUserInfo } from '../utils/mappers.js'
import { hashPassword, verifyPassword } from '../utils/password.js'
import { signToken } from '../utils/token.js'

const router = Router()

/**
 * 签发登录和注册共用的会话，家庭身份随用户信息返回。
 * @param {object} user 当前用户数据库字段
 * @returns {{ token: string, userInfo: object }}
 */
function createSession(user) {
  // token 只标识账号，家庭归属由后续请求实时查库。
  return {
    token: signToken({ userId: user.id, role: user.role }),
    userInfo: toUserInfo(user),
  }
}

/**
 * 注册普通用户，并在同一事务内创建和归属该用户的家庭。
 * 请求体：{ username: string, password: string, confirmPassword: string }
 */
router.post('/register', async (req, res, next) => {
  try {
    // 用户名与登录一样忽略两端空白，密码保留原样。
    const body = req.body || {}
    const username = typeof body.username === 'string' ? body.username.trim() : ''
    const password = typeof body.password === 'string' ? body.password : ''
    // 按字符数匹配 Element Plus 的表单规则，避免表情符号占两个 UTF-16 单元。
    const usernameLength = Array.from(username).length
    const passwordLength = Array.from(password).length
    if (usernameLength < 5 || usernameLength > 12) throw badRequest('用户名需为 5–12 个字符')
    if (passwordLength < 6 || passwordLength > 18) throw badRequest('密码需为 6–18 个字符')
    if (password !== body.confirmPassword) throw badRequest('两次输入的密码不一致')

    // 先完成哈希，减少占用数据库连接的时间。
    const passwordHash = hashPassword(password)
    const user = await withInviteCode((inviteCode) =>
      registerFamily(username, passwordHash, inviteCode),
    )

    // 家庭和户主已经提交，再将登录态交给前端。
    sendOk(res, createSession(user))
  } catch (error) {
    // 用户名唯一键处理并发注册，失败请求创建的家庭随事务回滚。
    next(error.code === 'ER_DUP_ENTRY' ? badRequest('用户名已被使用') : error)
  }
})

/**
 * 在同一事务里写入新家庭与户主，并生成原有默认偏好。
 * @param {string} username 已校验的用户名
 * @param {string} passwordHash scrypt 哈希
 * @param {string} inviteCode 待写入的邀请码
 * @returns {Promise<object>} 用于创建会话的用户行
 */
function registerFamily(username, passwordHash, inviteCode) {
  return withTransaction(async (conn) => {
    // 先建家庭，再关联用户并设置户主。任一步失败都会回滚。
    const [family] = await conn.query('INSERT INTO family () VALUES ()')
    const familyId = family.insertId
    const [account] = await conn.query(
      `INSERT INTO users (username, password_hash, nickname, role, family_id, invite_code, joined_at)
         VALUES (?, ?, ?, 'family', ?, ?, CURRENT_TIMESTAMP(6))`,
      [username, passwordHash, username, familyId, inviteCode],
    )
    await conn.query('UPDATE family SET owner_user_id = ? WHERE id = ?', [
      account.insertId,
      familyId,
    ])

    // 照常提供常备调料的初始选项，每个家庭可以独立调整。
    const pantryRows = [...new Set(DEFAULT_PANTRY)].map((value) => [familyId, 'pantry', value])
    await conn.query('INSERT INTO user_preference (family_id, type, value) VALUES ?', [pantryRows])
    return {
      id: account.insertId,
      username,
      nickname: username,
      avatar: '',
      role: 'family',
      family_id: familyId,
      owner_user_id: account.insertId,
    }
  })
}

/**
 * 登录：校验用户名/密码 → 签发 token
 * 请求体：{ username: string, password: string }
 */
router.post('/login', async (req, res, next) => {
  try {
    const username = String(req.body?.username || '').trim()
    const password = String(req.body?.password || '')
    if (!username || !password) throw badRequest('请输入用户名和密码')

    // 只按用户名查一条，避免 SQL 拼接；密码校验交给 scrypt + timingSafeEqual
    const [rows] = await pool.query(
      `SELECT u.id, u.username, u.password_hash, u.nickname, u.avatar, u.role, u.status,
              u.family_id, f.owner_user_id
       FROM users u LEFT JOIN family f ON f.id = u.family_id
       WHERE u.username = ? LIMIT 1`,
      [username],
    )
    const user = rows[0]
    // 用户不存在与密码错误返回同一提示，避免暴露账号是否存在
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw badRequest('用户名或密码错误')
    }
    if (user.status !== 1) throw new ApiError(403, '账号已被禁用，请联系管理员')

    sendOk(res, createSession(user))
  } catch (error) {
    next(error)
  }
})

/**
 * 获取当前登录用户信息（刷新页面后前端用它恢复登录态）
 */
router.get('/me', authenticate, (req, res) => {
  sendOk(res, req.user)
})

export default router
