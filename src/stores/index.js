// 导入创建全局 Pinia 容器的函数；具体的用户仓库在 modules/user.js。
import { createPinia } from 'pinia'
// 持久化来自这个插件，不是 ref 或 Pinia 自己默认保存到 localStorage。
import piniaPluginPersistedstate from 'pinia-plugin-persistedstate'

// Pinia 实例（全项目唯一）：在 main.js 里 app.use(pinia) 挂载后才能使用 store
const pinia = createPinia()

// 注册持久化插件：store 里写 persist: true 后，刷新页面状态不丢（登录态靠它）
pinia.use(piniaPluginPersistedstate)

// 统一导出所有 store：页面/组件一律从 '@/stores' 引入，不直接引用 modules 下的文件
// 重新导出用户仓库的入口，让页面能通过 @/stores 使用它。
export { useUserStore } from './modules/user'
// 采购仓库也统一从本文件导出；与登录流程无关。
export { useShoppingStore } from './modules/shopping'

// main.js 把这个同一实例交给 app.use(pinia)，页面才能访问已安装插件的仓库。
export default pinia
