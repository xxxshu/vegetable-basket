// 当前家庭的本周汇总。自然周由后端按北京时间判定，不接收历史范围参数。
import request from '@/utils/request'

/** 读取各品类不同主要食材的种数。 */
export function getCategoryShare() {
  return request.get('/stats/category-share')
}

/** 读取各烹饪方式的计划份数。 */
export function getRecipeDistribution() {
  return request.get('/stats/recipe-distribution')
}
