// 认证接口（R9a）：POST /api/auth/login、GET /api/auth/me
// 契约与 Mock 保持一致：
// - 成功返回 { token, userInfo }；密码错误返回 HTTP 200 + code 400（前端按 code 提示）
// - /auth/me 需要 Authorization: Bearer <token>，失效返回 401（前端拦截器跳登录页）
import { Router } from 'express'

import { pool } from '../db/pool.js'
import { authenticate } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { ApiError, badRequest } from '../utils/errors.js'
import { toUserInfo } from '../utils/mappers.js'
import { verifyPassword } from '../utils/password.js'
import { signToken } from '../utils/token.js'

const router = Router()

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
      'SELECT id, username, password_hash, nickname, avatar, role, status FROM users WHERE username = ? LIMIT 1',
      [username],
    )
    const user = rows[0]
    // 用户不存在与密码错误返回同一提示，避免暴露账号是否存在
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw badRequest('用户名或密码错误')
    }
    if (user.status !== 1) throw new ApiError(403, '账号已被禁用，请联系管理员')

    sendOk(res, {
      token: signToken({ userId: user.id, role: user.role }),
      userInfo: toUserInfo(user),
    })
  } catch (error) {
    next(error)
  }
})

/**
 * 获取当前登录用户信息（刷新页面后前端用它恢复登录态）
 */
router.get('/me', authenticate, (req, res) => {
  sendOk(res, req.userInfo)
})

export default router
