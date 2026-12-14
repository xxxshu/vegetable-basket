// 用户登录态 store：token / userInfo / role + 登录、注册、退出、恢复会话
// 持久化：使用 pinia-plugin-persistedstate，刷新页面后登录态不丢（localStorage，key = 'user'）
// ref 存原始状态，computed 根据 userInfo 算角色；不会另外保存一份能被写错的 role。
import { computed, ref } from 'vue'
// defineStore 定义仓库，返回后面的 useUserStore 函数；页面调用它才拿到仓库实例。
import { defineStore } from 'pinia'

// as 是给导入取别名，方便分清接口函数 loginApi 和仓库自己的 login 方法。
import { getMe, login as loginApi, register as registerApi } from '@/api/auth'

// 第一个参数是仓库 ID；第二个参数像组件 setup 一样定义状态和方法，最后是插件读取的配置。
export const useUserStore = defineStore(
  'user', // 仓库唯一标识
  () => {
    // 登录令牌：request.js 的请求拦截器会把它放进 Authorization 请求头
    // 空字符串表示目前没有会话凭据，不会给请求加 Bearer 头。
    const token = ref('')
    // 用户信息包含平台角色与家庭身份，管理员的 familyId 为 null
    // 还没登录时没有用户对象，用 null 表示整个对象缺失。
    const userInfo = ref(null)
    // 角色是 userInfo 的派生数据：用 computed 保证永远不会和 userInfo 不一致
    // userInfo.value?.role || ''意思是：如果 userInfo.value 存在且有 role 属性，返回 role；否则返回为空字符串
    // ?. 在 userInfo 是 null 时安全返回 undefined；后面的 || 给缺失或空角色值一个空字符串。
    const role = computed(() => userInfo.value?.role || '')

    /**
     * 登录与注册共用一套会话数据，持久化插件会把两项同步到 localStorage。
     * @param {{ token: string, userInfo: object }} session 接口返回的会话
     */
    function setSession(session) {
      // 先保存接口给的 token，后续请求拦截器才能带上它。
      token.value = session.token
      // 同步写入用户资料与角色来源；不把表单的密码写进仓库。
      setUser(session.userInfo)
    }

    /**
     * 登录：调用登录接口，成功后写入 token 与用户信息。
     * @param {{ username: string, password: string }} form 登录表单
     * @returns {Promise<object>} 接口返回的 { token, userInfo }
     * 副作用：写入 store（持久化插件自动同步到 localStorage）
     */
    async function login(form) {
      // await 成功时拿到拦截器已拆出来的 data；如果拒绝，后两行不执行。
      const data = await loginApi(form)
      // 登录和注册共享同一份保存流程，不各写一遍。
      setSession(data)
      // 把已保存的会话原样返回给调用方；没有重新发请求。
      return data
    }

    /**
     * 注册成功后直接建立会话，用户可以进入刚创建的家庭。
     * @param {{ username: string, password: string, confirmPassword: string }} form 注册表单
     * @returns {Promise<object>} 接口返回的 { token, userInfo }
     * 副作用：保存新用户的登录态。
     */
    async function register(form) {
      // 注册也必须等接口成功，才能把返回的会话当作当前账号。
      const data = await registerApi(form)
      // 按 token、userInfo 的形状保存，和登录成功返回的形状相同。
      setSession(data)
      // 把接口结果交还给调用者，表示请求和更新本地状态都已完成。
      return data
    }

    /**
     * 用当前 token 重新拉取用户信息：刷新页面后若只剩 token，可用它恢复登录态。
     * @returns {Promise<object>} 用户信息
     */
    async function fetchUserInfo() {
      // 只获取最新身份；守卫恢复登录态或页面确认家庭切换后再调用 setUser。
      // 返回接口 Promise 给调用方等待；这里不直接覆盖 userInfo，以便调用方先核对是不是同一次会话。
      return getMe()
    }

    /**
     * 设置用户信息（登录、恢复会话时使用）。
     * @param {object} user 用户信息对象
     */
    function setUser(user) {
      // 替换整份用户快照；引用它的 computed role 会随之更新。
      userInfo.value = user
    }

    /**
     * 退出登录：清空登录态。
     * 注意：动态路由的清理由路由守卫在下次导航时负责（退出后跳登录页即触发）。
     */
    function logout() {
      // 这里只清本地登录态，不向 API 提交退出请求；页面导航由调用方负责。
      resetAuth()
    }

    /**
     * 清空登录态：退出登录与 401 登录过期共用这一处清理逻辑，避免两处写法不一致。
     */
    function resetAuth() {
      // 之后的请求不会再自动带旧 token。
      token.value = ''
      // 同时丢掉昵称、角色来源与家庭归属快照，避免显示上一位用户的信息。
      userInfo.value = null
    }

    // 返回的成员才是 useUserStore() 的公开接口；setSession 留在仓库内部让登录和注册共用。
    return { token, userInfo, role, login, register, fetchUserInfo, setUser, logout, resetAuth }
  },
  // persist: true → 该 store 的状态持久化到 localStorage（刷新页面登录态不丢）
  // 开启前面注册好的持久化插件；这个 store 的状态默认以 user 为键同步到 localStorage，刷新时可恢复。
  { persist: true },
)
