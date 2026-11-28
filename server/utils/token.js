// token 签发与校验（R9a）
// 只用 Node 内置 crypto 实现 HMAC-SHA256 签名：不引入 jsonwebtoken（AGENTS 3.4.1 红名单）。
// 格式：base64url(payloadJson) + '.' + base64url(HMAC-SHA256(payload部分, TOKEN_SECRET))
// payload：{ userId, role, exp }，exp 为 Unix 秒级过期时间。
import crypto from 'node:crypto'

import config from '../config.js'
import { unauthorized } from './errors.js'

/**
 * 把字符串/对象转为 base64url 字符串
 * @param {string|Buffer} value 待编码内容
 * @returns {string}
 */
function toBase64Url(value) {
  return Buffer.from(value).toString('base64url')
}

/**
 * 对 payload 段做 HMAC-SHA256 签名
 * @param {string} encodedPayload base64url 后的 payload
 * @returns {string} base64url 签名
 */
function sign(encodedPayload) {
  return crypto.createHmac('sha256', config.tokenSecret).update(encodedPayload).digest('base64url')
}

/**
 * 签发 token
 * @param {{ userId:number, role:string }} input 用户信息
 * @returns {string} token 字符串
 */
export function signToken({ userId, role }) {
  const payload = {
    userId,
    role,
    // 秒级过期时间：默认 7 天后
    exp: Math.floor(Date.now() / 1000) + config.tokenTtlDays * 24 * 60 * 60,
  }
  const encoded = toBase64Url(JSON.stringify(payload))
  return `${encoded}.${sign(encoded)}`
}

/**
 * 校验 token 并返回 payload
 * @param {string} token Authorization 里取出的 token
 * @returns {{ userId:number, role:string, exp:number }}
 */
export function verifyToken(token) {
  const parts = String(token || '').split('.')
  if (parts.length !== 2) throw unauthorized()
  const [encoded, signature] = parts

  // 签名比对：长度不同时直接判失败，长度相同用 timingSafeEqual
  const expected = sign(encoded)
  if (expected.length !== signature.length) throw unauthorized()
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
    throw unauthorized()
  }

  let payload
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  } catch {
    throw unauthorized()
  }
  // 过期校验：exp 是秒级时间戳，当前时间超过即失效
  if (!payload?.exp || payload.exp < Math.floor(Date.now() / 1000)) throw unauthorized()
  return payload
}
