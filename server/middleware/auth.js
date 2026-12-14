// 认证中间件（R9a）
// 职责：解析 Authorization: Bearer <token> → 校验签名/过期 → 查用户 → 挂到 req.user。
// 登录、注册和健康检查不依赖会话；受保护的路由先认证，再按需检查家庭或管理员权限。
import { pool } from '../db/pool.js'
import { forbidden, unauthorized } from '../utils/errors.js'
import { toUserInfo } from '../utils/mappers.js'
import { verifyToken } from '../utils/token.js'

/**
 * 从 Authorization 取候选 token（去掉可识别的 Bearer 前缀和两端空格）。这里只提取，不验签。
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
    // 签名只证明 token 曾经签发过，不能证明账号还存在或仍在原家庭。
    const token = extractBearerToken(req)
    if (!token) throw unauthorized()
    const payload = verifyToken(token)

    // 每次查库确认用户仍启用，并用数据库里的角色与家庭归属处理本次请求。
    const [rows] = await pool.query(
      `SELECT u.id, u.username, u.nickname, u.avatar, u.role, u.status, u.family_id,
              f.owner_user_id
       FROM users u LEFT JOIN family f ON f.id = u.family_id
       WHERE u.id = ? LIMIT 1`,
      [payload.userId],
    )
    const user = rows[0]
    if (!user || user.status !== 1) throw unauthorized()

    // /me 与业务路由共用这份已校验的账号和家庭身份。
    req.user = toUserInfo(user)
    next()
  } catch (error) {
    next(error)
  }
}

/**
 * 家庭业务权限：必须在 authenticate 之后使用。
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export function requireFamily(req, res, next) {
  // 管理员只管理平台共享资源，家庭业务须有已认证的家庭归属。
  if (req.user?.role !== 'family' || !req.user.familyId) {
    next(forbidden('需要家庭账号'))
    return
  }
  next()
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
