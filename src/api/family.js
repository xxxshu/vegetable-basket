// 家庭设置与成员接口。账号身份和家庭范围由统一请求层交给后端验证。
import request from '@/utils/request'

/**
 * 查询家庭设置
 * @returns {Promise<{ id, name, memberCount, preferences: string[], defaultPantry: string[] }>}
 *   忌口与常备调料均保存食材名称或别名。
 */
export function getFamily() {
  return request.get('/family')
}

/**
 * 保存家庭设置（只传需要修改的字段）
 * @param {object} data 可选字段：preferences / defaultPantry
 * @returns {Promise<object>} 更新后的家庭设置
 */
export function updateFamily(data) {
  return request.put('/family', data)
}

/** 查询自己的邀请码与当前家庭的成员身份。 */
export function getFamilyMembers() {
  return request.get('/family/members')
}

/** 读取当前家庭最近的动态，家庭归属不由前端指定。 */
export function getFamilyActivities() {
  // 列表自行显示同步失败，自动检查不反复弹窗。
  return request.get('/family/activities', { silent: true })
}

/** 标记当前账号的历史动态为已清空，其他成员继续读取共享记录。 */
export function clearFamilyActivities() {
  return request.delete('/family/activities')
}

/**
 * 加入邀请码指向的家庭。调用方取得清理旧家庭的确认后才能请求。
 * @param {string} inviteCode 目标家庭某成员的邀请码
 * @returns {Promise<object>} 新家庭身份下的用户资料；不在 API 层写入 store
 */
export function joinFamily(inviteCode) {
  return request.post('/family/join', { inviteCode, confirm: true })
}
