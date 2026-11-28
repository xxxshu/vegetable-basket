// 密码哈希工具（R9a）
// 只用 Node 内置 crypto.scrypt：不引入 bcrypt 等额外依赖（AGENTS 3.4.1 红名单）。
// 存储格式：scrypt$<salt(hex)>$<hash(hex)>，每个用户独立随机盐；校验用 timingSafeEqual 防时序攻击。
import crypto from 'node:crypto'

const KEY_LENGTH = 64

/**
 * 生成密码哈希
 * @param {string} password 明文密码
 * @returns {string} 可直接入库的哈希字符串
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(String(password), salt, KEY_LENGTH).toString('hex')
  return `scrypt$${salt}$${hash}`
}

/**
 * 校验密码
 * @param {string} password 明文密码
 * @param {string} stored 数据库里的哈希字符串
 * @returns {boolean} 是否匹配
 */
export function verifyPassword(password, stored) {
  if (!stored) return false
  const [scheme, salt, hash] = String(stored).split('$')
  if (scheme !== 'scrypt' || !salt || !hash) return false
  const actual = crypto.scryptSync(String(password), salt, KEY_LENGTH)
  const expected = Buffer.from(hash, 'hex')
  // 长度不一致时 timingSafeEqual 会抛错，先做长度检查
  if (actual.length !== expected.length) return false
  return crypto.timingSafeEqual(actual, expected)
}
