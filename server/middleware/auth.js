// 认证中间件（R9a）
// 职责：解析 Authorization: Bearer <token> → 校验签名/过期 → 查用户 → 挂到 req.user。
// 所有业务路由（除登录/健康检查）都必须先过 authenticate；管理端接口再过 requireAdmin。
import { pool } from '../db/pool.js'
import { forbidden, unauthorized } from '../utils/errors.js'
import { toUserInfo } from '../utils/mappers.js'
import { verifyToken } from '../utils/token.js'

/**
 * 从请求头取 token（容错大小写与多余空格）
 * @param {import('express').Request} req
 * @returns {string} token（没有则空串）
 */
function extractBearerToken(req) {
  const header = req.headers.authorization || ''
  return String(header)
    .replace(/^Bearer\s+/i, '')
    .trim()
}

/**
 * 登录校验中间件：校验 token → 查库确认用户仍存在且启用 → 写入 req.user
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export async function authenticate(req, res, next) {
  try {
    const token = extractBearerToken(req)
    if (!token) throw unauthorized()
    const payload = verifyToken(token)

    // 每次请求查库：用户被禁用/删除后旧 token 立即失效（比只信任 token 里的 role 更安全）
    const [rows] = await pool.query(
      'SELECT id, username, nickname, avatar, role, status FROM users WHERE id = ? LIMIT 1',
      [payload.userId],
    )
    const user = rows[0]
    if (!user || user.status !== 1) throw unauthorized()

    // 挂到 req 上供路由使用（不返回给前端）
    req.user = user
    req.userInfo = toUserInfo(user)
    next()
  } catch (error) {
    next(error)
  }
}

/**
 * 管理员权限中间件：必须在 authenticate 之后使用
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    next(forbidden('需要管理员权限'))
    return
  }
  next()
}
