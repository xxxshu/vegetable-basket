// 冰箱按批次查询、预览参考及写入，日期计算统一由服务端提供。
import request from '@/utils/request'

/**
 * 一次读取当前家庭的非调味批次，供页面切换品类和临期视图。
 * @returns {Promise<Array<object>>} 批次及可空的有效日期、来源和剩余天数
 */
export function getPantry() {
  return request.get('/pantry')
}

/**
 * 预览实际存放方式对应的参考；不写批次。
 * @param {object} params 食材 name、storageMethod 和 boughtAt
 * @returns {Promise<object>} 参考文字、可选的建议日期及规则来源
 */
export function getPantryStorageAdvice(params) {
  return request.get('/pantry/storage-advice', { params })
}

/**
 * 添加食材：只合并相容批次，支持字典外名称。
 * @param {{ name: string, amount: number, unit: string, storageMethod: string, boughtAt: string, packageExpiresAt: string|null }} data
 * @returns {Promise<object>} 批次及是否合并
 */
export function createPantryItem(data) {
  return request.post('/pantry', data)
}

/**
 * 编辑原批次（食材身份和分类不改；包装日期为 null 时清空）
 * @param {number|string} id 冰箱行 id
 * @param {object} data 需要修改的字段
 * @returns {Promise<object>} 更新后的冰箱行
 */
export function updatePantryItem(id, data) {
  return request.put(`/pantry/${id}`, data)
}

/**
 * 删除冰箱食材
 * @param {number|string} id 冰箱行 id
 * @returns {Promise<{ id: number }>}
 */
export function deletePantryItem(id) {
  return request.delete(`/pantry/${id}`)
}
