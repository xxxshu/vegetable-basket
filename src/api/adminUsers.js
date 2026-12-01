import request from '@/utils/request'

/**
 * 按用户名或昵称查询普通用户，供管理端列表分页展示。
 * @param {{ keyword?: string, page?: number, pageSize?: number }} params 查询条件
 * @returns {Promise<{ list: object[], total: number, page: number, pageSize: number }>}
 */
export function getAdminUserPage(params) {
  // 复用请求层的管理员令牌、分页传参和错误提示。
  return request.get('/admin/users', { params })
}

/**
 * 删除普通用户并由后端处理家庭户主继任或清理。
 * @param {number} id 用户 ID
 * @returns {Promise<object>} 服务端删除结果
 */
export function deleteAdminUser(id) {
  // 家庭归属与继任人由后端读取，页面只提交目标用户 ID。
  return request.delete(`/admin/users/${id}`)
}
