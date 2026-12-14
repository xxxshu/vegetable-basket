// 业务 HTTP 请求统一由 api 模块调用本实例；浏览器加载图片和视频不经过这里。
// 请求前附上会话凭据，响应后拆出业务数据；本层不决定某个业务动作是否允许执行。
// 注意：这里 import 了 router 与 user store，会和它们形成"互相引用"的循环依赖；
//       但都只在运行时（发请求/401 时）使用，不在模块顶层立即调用，因此不会有初始化问题。
// 基础库；后面的 create 单独配置本项目的请求实例。
import axios from 'axios'

// 在普通 JS 模块中直接拿路由实例，不在 setup 外调用 useRoute()。
import router from '@/router'
// 只导入入口，等收到响应或发送请求时再取当前仓库，不在模块加载时提前读取。
import { useUserStore } from '@/stores'

// 并发 401 去重标志：多个请求同时过期时，只跳一次登录页、只提示一次
// 模块级开关，多个请求共用它；只在处理本轮跳转期间抑制重复处理。
let isRedirecting = false

/**
 * 统一处理 401（未登录 / token 过期）。
 * 副作用：清空登录态、提示一次、跳转登录页（带上当前地址，登录后可回跳）。
 * 并发去重：isRedirecting 为 true 时直接返回，避免多个请求各自弹提示/重复跳转。
 */
function handleUnauthorized() {
  // 已经在处理中：后续并发的 401 直接忽略
  // 提前返回只跳过重复提示/导航，请求的 Promise 仍会在拦截器里被拒绝。
  if (isRedirecting) return
  // 先占住开关，后到的 401 处理能够看到它已开启。
  isRedirecting = true

  // 提示只弹一次：文案与"被拦截到登录页"的语义一致
  // 用 Element Plus 全局消息提示重登；提示本身不会清登录态。
  ElMessage.warning('登录已过期，请重新登录')

  // 清空 token / userInfo（动态路由由路由守卫在下次导航时清理）
  // 找到当前应用的共享 store；下面会清除两个会话字段。
  const userStore = useUserStore()
  // 复用仓库逻辑，而不是在请求层手写清 localStorage；持久化仍由插件处理。
  userStore.resetAuth()

  // 路由实例暴露的 currentRoute 是 ref，.value 取到现在所在的页面，不是下一站 to。
  const currentRoute = router.currentRoute.value
  // 已经在登录页就不用再跳，避免重复导航
  // path 不含 query/hash；即使 /login 带 redirect 参数，也算已经在登录页。
  if (currentRoute.path === '/login') {
    // 这个分支没发起跳转，不会有后面的 finally，必须现在释放开关。
    isRedirecting = false
    // 退出本函数，保留登录页已有 URL，不再覆盖 redirect。
    return
  }
  // replace 用登录页替换当前历史条目；fullPath 保留旧页的路径、查询和 # 片段；Promise 结束时运行 finally。
  router.replace({ path: '/login', query: { redirect: currentRoute.fullPath } }).finally(() => {
    // 跳转完成后释放标志，允许下一次真正需要时再跳
    // 跳转兑现或拒绝都会走 finally；这不是永久忽略 401。
    isRedirecting = false
  })
}

// 1. 创建 axios 实例：baseURL 来自环境变量（.env.development / .env.production）
// 给认证和其他业务 API 共用一个实例；它与 axios 默认实例相互独立。
const request = axios.create({
  // 由 Vite 注入，默认项目配置为 /api，自动拼到 /auth/login 等相对请求路径前。
  baseURL: import.meta.env.VITE_API_BASE_URL,
  // 毫秒单位；等待超时会走失败回调，不代表收到 HTTP 401。
  timeout: 10000,
})

// 2. 请求拦截器：登录后每个请求自动携带 token
// 注册发送前回调；use 接收正常回调与错误回调。
request.interceptors.request.use(
  // config 是本次请求的配置，包含 URL、请求头等信息，不是响应。
  (config) => {
    // 从 user store 取 token（持久化插件保证刷新页面后仍在）
    // 到发送时再取 Pinia 的最新状态，不会把实例创建时的空 token 一直用下去。
    const userStore = useUserStore()
    // 仅非空时添加凭据；第一次在干净会话登录通常不带它。
    if (userStore.token) {
      // 模板字符串把 Bearer 前缀和 token 合成请求头；服务端才决定它是否有效。
      config.headers.Authorization = `Bearer ${userStore.token}`
    }
    // 把处理过的原配置还给 Axios，Axios 才继续发送。
    return config
  },
  // 把请求准备阶段的错误继续交给调用方；不把失败伪装成正常请求配置。
  (error) => Promise.reject(error),
)

// 3. 响应拦截器：统一"拆壳"与错误提示，页面只处理数据、不重复写成功/失败判断
// 注册接收响应后的两个回调；成功回调response 2xx（200、201…），失败回调error 4xx / 5xx / 无响应
request.interceptors.response.use(
  // 响应拦截器的成功回调。Axios 的 response 是整份响应对象，含 status、headers、config 和响应体 data。
  (response) => {
    // 从响应体解构三个业务字段；外层 response.data 是整份 JSON，解构出来的 data 是其中的业务内容。
    const { code, message, data } = response.data
    // 业务成功：后端统一返回 { code: 0, message, data }，这里直接把 data 交给页面
    // 只有业务成功才把内层数据返回给 API 调用方。
    if (code === 0) return data
    // 业务失败（HTTP 200 但 code != 0）：统一提示，并抛出错误交给页面 catch
    // silent 是项目自定义的请求选项；没有开启时，显示业务错误文案，没有文案才用默认提示。
    if (!response.config.silent) ElMessage.error(message || '服务异常')
    // 主动制造一个"失败"结果：HTTP 虽是 200，但业务已失败(如"用户名已存在")。
    // 返回失败的 Promise，页面的 await 才会抛错、进 catch，不会把失败误当成功。
    return Promise.reject(new Error(message || '服务异常'))
  },
  // 响应拦截器的失败回调。断网/超时时可能没有 error.response。
  (error) => {
    // 401 未登录 / token 过期：统一清理登录态并跳转登录页（并发请求只处理一次）
    // ?. 在没有响应时得到 undefined，不会读取空对象的属性；只有真实 HTTP 401 才进分支。
    if (error.response?.status === 401) {
      // 触发会话清理、提示与回跳；这一分支在 silent 判断之前。
      handleUnauthorized()
      // 向调用方保留原始失败，不能因为已处理跳转就让业务误以为成功。
      return Promise.reject(error)
    }
    // 403 不清登录态；silent 只屏蔽普通错误提示，不能跳过 401。
    // 拒绝仍传回调用方，如保存偏好时需要在 catch 中恢复上一次成功值。
    // 非 401 时按 silent 决定弹窗；优先读服务响应的 message，没有就用「网络异常」。403 不因此清会话。
    if (!error.config?.silent) ElMessage.error(error.response?.data?.message || '网络异常')
    // 弹不弹提示都继续拒绝；调用页面可以据此保持原状态或重试。
    return Promise.reject(error)
  },
)

// API 文件导入的是同一个已装好这些拦截器的实例。
export default request
