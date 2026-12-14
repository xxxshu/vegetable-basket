// 表格通用状态 composable（S5）
// 统一管理加载状态、列表、总数和分页参数，供管理端表格复用。
// 说明：ProTable 内部使用它；后续需要自定义表格的页面也可以直接用。
import { reactive, ref } from 'vue'

/**
 * 创建表格状态
 * @param {Function} api 列表接口：params => Promise<{ list, total }>
 * @returns {{ loading, list, total, params, getList }}
 */
export function useTable(api) {
  // 请求中状态：表格 loading / 骨架统一用它
  const loading = ref(false)
  // 当前页数据
  const list = ref([])
  // 总条数：分页组件用
  const total = ref(0)
  // 初始化分页条件，ProTable 会把当前筛选合并进来。
  const params = reactive({ page: 1, pageSize: 10 })

  /**
   * 按当前 params 拉取列表
   * 副作用：更新 list / total / loading
   */
  async function getList() {
    loading.value = true
    try {
      const data = await api({ ...params })
      list.value = data.list
      total.value = data.total
    } finally {
      // 无论成功失败都关闭 loading（错误提示由请求层统一弹出）
      loading.value = false
    }
  }

  return { loading, list, total, params, getList }
}
