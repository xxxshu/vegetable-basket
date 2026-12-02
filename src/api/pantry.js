// 冰箱按批次查询、预览参考及写入，日期计算统一由服务端提供。
import request from '@/utils/request'

/**
 * 查询冰箱食材：不传分页参数时返回完整数组（R6 冰箱页分类/临期面板一次取全量）
 * 说明：调味类不纳入冰箱，接口不会返回 categoryId=6 的条目
 * @returns {Promise<Array<object>>} 批次及可空的有效日期、来源和剩余天数
 */
export function getPantry() {
  return request.get('/pantry')
}

/** 预览已审核的存放参考，不写入批次。 */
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
