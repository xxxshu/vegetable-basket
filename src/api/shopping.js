import request from '@/utils/request'

/**
 * 读取清单与生成提示；清单不存在时 list 为 null。
 * @param {{ weekStart: string }} params 周一日期 YYYY-MM-DD
 * @returns {Promise<{list: object|null, canGenerate: boolean, needsRebuild: boolean}>}
 */
export function getShoppingList(params) {
  return request.get('/shopping', { params })
}

/**
 * 首次生成；只有确认后才传 rebuild 并替换旧清单。
 * @param {{ weekStart: string, rebuild?: boolean }} data
 * @returns {Promise<object|null>} 采购清单；无待做计划时可以为空
 */
export function generateShoppingList(data) {
  return request.post('/shopping/generate', data)
}

/**
 * 保存选中状态或实际数量单位。
 * @param {number|string} id 清单项 id
 * @param {{ checked: boolean }|{ amount: number, unit: string }} data
 * @returns {Promise<object>} 更新后的清单
 */
export function updateShoppingItem(id, data) {
  return request.patch(`/shopping/items/${id}`, data)
}

/**
 * 手动添加一条采购清单项
 * @param {{ weekStart: string, ingredientId: number, amount: number, unit: string, note?: string }} data
 * @returns {Promise<object>} 更新后的采购清单
 */
export function addShoppingItem(data) {
  return request.post('/shopping/items', data)
}

/**
 * 删除一条采购清单项
 * @param {number|string} id 清单项 id
 * @returns {Promise<object>} 更新后的清单
 */
export function deleteShoppingItem(id) {
  return request.delete(`/shopping/items/${id}`)
}

/**
 * 批量完成当前周已选采购项，不由前端决定实际入库数量。
 * @param {object} data weekStart、mode 和条目的 id、可选 storageMethod
 * @returns {Promise<object>} 更新后的清单、已清除和已入库的项数
 */
export function completeShopping(data) {
  return request.post('/shopping/complete', data)
}
