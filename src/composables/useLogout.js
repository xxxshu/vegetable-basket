// 退出登录流程（R7 提取）：家庭端顶部下拉、管理端顶部下拉、移动端设置页「我的」入口三处共用。
// 为什么抽成 composable：退出流程包含「二次确认 + 清登录态 + 清动态路由 + 跳登录页」四步，
// 三处各写一遍容易漏步骤（例如忘了清理动态路由，换角色登录后会串页面）。
import { useRouter } from 'vue-router'

import { resetDynamicRoutes } from '@/router/guard'
import { useUserStore } from '@/stores'

/**
 * 退出登录组合式函数
 * @returns {{ logout: () => Promise<boolean> }} logout 返回 true 表示已退出，false 表示用户取消
 */
export function useLogout() {
  const router = useRouter()
  const userStore = useUserStore()

  /**
   * 退出登录：二次确认 → 清空登录态 → 清理动态路由 → 回登录页
   * 副作用：本地持久化的登录态被清空、路由表恢复初始状态、页面跳转到 /login
   * @returns {Promise<boolean>} 用户确认并退出返回 true；点取消返回 false
   */
  async function logout() {
    const confirmed = await ElMessageBox.confirm('确定要退出登录吗？', '温馨提示', {
      type: 'warning',
      confirmButtonText: '退出',
      cancelButtonText: '取消',
    })
      .then(() => true)
      .catch(() => false)
    // 用户点了取消：什么都不做
    if (!confirmed) return false

    // 1. 清空 token / userInfo（持久化数据同步清空）
    userStore.logout()
    // 2. 清掉按角色注册的动态路由，避免换角色登录后还能进入旧角色页面
    resetDynamicRoutes(router)
    // 3. 提示并回到登录页
    ElMessage.success('已退出登录')
    await router.replace('/login')
    return true
  }

  return { logout }
}
