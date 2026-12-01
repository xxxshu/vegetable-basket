// 推荐由服务端按真实库存与家庭忌口计算，页面只展示结果。
import request from '@/utils/request'

/**
 * 获取智能配菜推荐。
 * @param {{ topN?: number }} params 返回条数（默认 7）
 * @returns {Promise<Array<{
 *   recipe: { id, title, cover, description, categoryName, method, difficulty, calories, timeMin, baseServings },
 *   stockHitNames: string[],
 *   reasons: string[],
 * }>>}
 */
export function getRecommendations(params) {
  return request.post('/ai/recommend', params)
}
