// 家庭成员变更统一在事务中处理，同一家庭使用同一行锁保护人数和户主。
import { pool, withTransaction } from '../db/pool.js'
import { badRequest, forbidden, notFound, unauthorized } from './errors.js'
import { toUserInfo } from './mappers.js'

const MAX_FAMILY_MEMBERS = 8

/**
 * 锁定家庭行，供成员变更、采购和设置写入共用。
 * @param {object} conn 调用方的事务连接
 * @param {number} familyId 家庭 ID
 * @param {boolean} [requireExisting] 普通业务要求家庭存在，成员操作需先检查并发变更
 * @returns {Promise<object|undefined>} 家庭 ID 与户主 ID
 */
export async function lockFamily(conn, familyId, requireExisting = true) {
  // 即使家庭内还没有业务记录，事务也能通过家庭行互斥。
  const [rows] = await conn.query('SELECT id, owner_user_id FROM family WHERE id = ? FOR UPDATE', [
    familyId,
  ])
  if (requireExisting && !rows.length) throw notFound('家庭不存在')
  return rows[0]
}

/**
 * 查询当前账号自己的邀请码及真实成员列表。
 * @param {number} userId 已认证的普通用户 ID
 * @returns {Promise<{inviteCode:string, members:object[]}>} 不包含其他成员的邀请码
 */
export async function getFamilyMembers(userId) {
  // 同一条语句读取当前归属和对应成员，避免与刚完成的加入交错。
  const [rows] = await pool.query(
    `SELECT actor.invite_code, member.id, member.username, member.nickname, member.joined_at,
            f.owner_user_id
     FROM users actor
     JOIN family f ON f.id = actor.family_id
     JOIN users member ON member.family_id = f.id AND member.role = 'family'
     WHERE actor.id = ? AND actor.role = 'family' AND actor.status = 1
     ORDER BY member.id <> f.owner_user_id, member.joined_at, member.id`,
    [userId],
  )
  if (!rows.length) throw unauthorized()
  return {
    inviteCode: rows[0].invite_code,
    members: rows.map((row) => ({
      id: row.id,
      username: row.username,
      nickname: row.nickname,
      joinedAt: row.joined_at,
      isFamilyOwner: row.id === row.owner_user_id,
    })),
  }
}

/**
 * 将原家庭只有自己的一名用户迁入邀请码对应家庭，事务内清理其原家庭。
 * @param {object} session 当前认证的账号与家庭身份
 * @param {string} inviteCode 已校验格式的邀请码
 * @returns {Promise<object>} 加入后的当前用户信息
 */
export async function joinFamily(session, inviteCode) {
  // 先找出可能涉及的家庭，用来决定行锁顺序；真正归属在锁定后再确认。
  const [inviterRows] = await pool.query(
    "SELECT id, family_id FROM users WHERE invite_code = ? AND role = 'family' AND status = 1",
    [inviteCode],
  )
  const invite = inviterRows[0]
  if (!invite?.family_id) throw badRequest('邀请码无效')
  if (invite.id === session.id) throw badRequest('不能使用自己的邀请码')

  return withTransaction(async (conn) => {
    // 固定按家庭 ID 从小到大加锁，两个家庭同时互邀时也遵循同一个顺序。
    const familyIds = [...new Set([session.familyId, invite.family_id])].sort((a, b) => a - b)
    const families = new Map()
    for (const familyId of familyIds) {
      families.set(familyId, await lockFamily(conn, familyId, false))
    }

    // 锁住家庭后再读取两个账号的最新关系，避免首次读取结果已被加入或删除改变。
    const [accounts] = await conn.query(
      `SELECT id, username, nickname, avatar, role, status, family_id, invite_code
       FROM users WHERE id IN (?) ORDER BY id FOR UPDATE`,
      [[session.id, invite.id]],
    )
    const actor = accounts.find((row) => row.id === session.id)
    const inviter = accounts.find((row) => row.id === invite.id)
    if (actor?.role !== 'family' || actor.status !== 1) throw unauthorized()
    if (inviter?.role !== 'family' || inviter.status !== 1 || inviter.invite_code !== inviteCode) {
      throw badRequest('邀请码无效')
    }
    if (actor.family_id === inviter.family_id) throw badRequest('你已经在这个家庭中')
    if (actor.family_id !== session.familyId) throw badRequest('你的家庭已变化，请刷新后重试')
    if (inviter.family_id !== invite.family_id) {
      throw badRequest('邀请人的家庭已变化，请重新提交邀请码')
    }

    // 这两个家庭都已加锁，其他加入和删除操作必须等待本次事务结束。
    const source = families.get(actor.family_id)
    const target = families.get(inviter.family_id)
    if (!source || !target) throw badRequest('家庭已变化，请刷新后重试')
    const [counts] = await conn.query(
      `SELECT family_id, COUNT(*) AS total FROM users
       WHERE family_id IN (?) AND role = 'family' GROUP BY family_id`,
      [familyIds],
    )
    const sourceCount = counts.find((row) => row.family_id === source.id)?.total
    const targetCount = counts.find((row) => row.family_id === target.id)?.total
    if (Number(sourceCount) !== 1 || source.owner_user_id !== actor.id) {
      throw badRequest('只有家庭中仅有你一人时才能加入其他家庭')
    }
    if (Number(targetCount) >= MAX_FAMILY_MEMBERS) throw badRequest('目标家庭已满（最多 8 人）')

    // 移动成员后才能清理旧家庭。清空位置随旧家庭结束，新家庭从已有动态开始读。
    await conn.query(
      `UPDATE users SET family_id = ?, joined_at = CURRENT_TIMESTAMP(6), activity_cleared_through = 0
       WHERE id = ?`,
      [target.id, actor.id],
    )
    await conn.query('DELETE FROM family WHERE id = ?', [source.id])
    return toUserInfo({ ...actor, family_id: target.id, owner_user_id: target.owner_user_id })
  })
}

/**
 * 删除普通用户并按家庭当前成员情况继任户主或清理家庭。
 * @param {number} userId 管理员选择的用户 ID
 * @returns {Promise<{id:number}>} 已删除的账号 ID
 */
export async function deleteFamilyUser(userId) {
  // 先定位待加锁的家庭。即使接口被直接调用，管理员也只能删除普通账号。
  const [candidates] = await pool.query('SELECT role, family_id FROM users WHERE id = ?', [userId])
  const candidate = candidates[0]
  if (!candidate) throw notFound('用户不存在')
  if (candidate.role !== 'family') throw forbidden('只能删除普通用户')

  return withTransaction(async (conn) => {
    // 与添加成员一样先锁家庭，再确认要删除的账号仍然属于该家庭。
    const family =
      candidate.family_id == null ? null : await lockFamily(conn, candidate.family_id, false)
    const [accounts] = await conn.query(
      'SELECT role, family_id FROM users WHERE id = ? FOR UPDATE',
      [userId],
    )
    const target = accounts[0]
    if (!target) throw notFound('用户不存在')
    if (target.role !== 'family') throw forbidden('只能删除普通用户')
    if (target.family_id !== candidate.family_id) throw badRequest('用户家庭已变化，请重试')

    // 删除户主前解除双向外键关系。先加入者继任，同一时刻按 ID 决定。
    let removeFamily = false
    if (family?.owner_user_id === userId) {
      const [successors] = await conn.query(
        `SELECT id FROM users WHERE family_id = ? AND role = 'family' AND id <> ?
         ORDER BY joined_at, id LIMIT 1`,
        [family.id, userId],
      )
      const successorId = successors[0]?.id ?? null
      await conn.query('UPDATE family SET owner_user_id = ? WHERE id = ?', [successorId, family.id])
      removeFamily = successorId === null
    }

    // 删除账号后认证会查不到原用户。最后一个成员离开时才清理共享业务数据。
    await conn.query('DELETE FROM users WHERE id = ?', [userId])
    if (removeFamily) await conn.query('DELETE FROM family WHERE id = ?', [family.id])
    return { id: userId }
  })
}
