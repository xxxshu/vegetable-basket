// 邀请码绑定账号，查询时用该账号的当前家庭。唯一索引防止两个账号取得相同码。
import { randomBytes } from 'node:crypto'

/** 生成便于输入的 10 位十六进制邀请码。 */
export function createInviteCode() {
  return randomBytes(5).toString('hex').toUpperCase()
}

/**
 * 唯一索引在极少数碰码时拒绝写入，重新生成并尝试整个写入操作。
 * @param {(code: string) => Promise<any>} write 使用给定邀请码的写入操作
 * @returns {Promise<any>} 写入结果
 */
export async function withInviteCode(write) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await write(createInviteCode())
    } catch (error) {
      // 用户名重名与数据库错误由原调用方处理。只有邀请码碰撞可以重试。
      if (error.code !== 'ER_DUP_ENTRY' || !error.message.includes('uk_users_invite_code')) {
        throw error
      }
    }
  }
  throw new Error('多次生成的邀请码均已被使用')
}
