// 全局路由守卫：登录拦截 + 按角色动态注册路由 + 404 兜底 + 无权限提示
// 执行顺序（每次导航）：白名单 → 是否登录 → 是否有用户信息 → 动态路由是否已注册 → 无权限检测
import { useUserStore } from '@/stores'
import { filterRoutesByRole, getHomePathByRole, isKnownRoutePath } from '@/utils/permission'

import { asyncRoutes, constantRoutes } from './routes'

// 白名单：不登录也能访问的地址
const WHITE_LIST = ['/login']

// 已动态注册的路由 name 列表：退出登录/切换角色时按 name 逐个 removeRoute
let registeredRouteNames = []
// 当前动态路由是按哪个角色注册的：角色变化时必须重新注册
let registeredRole = ''

/**
 * 注册登录页和兜底路由。只执行一次，放在守卫初始化时。
 * @param {object} router 路由实例
 */
function registerConstantRoutes(router) {
  // 兜底先接住还没注册的业务 URL，登录校验仍由随后安装的守卫处理。
  // 遍历启动就要注册的路由记录（现在是登录和 404 兜底）。
  constantRoutes.forEach((route) => {
    // 按 name 判断是否已存在，只在没登记时加入 Vue Router。
    if (!router.hasRoute(route.name)) router.addRoute(route)
  })
}

/**
 * 清理已注册的动态路由。
 * 退出登录或切换角色时必须调用，否则上一个角色注册的页面还能被访问。
 * @param {object} router 路由实例
 */
export function resetDynamicRoutes(router) {
  // 只移除本守卫登记的根记录，子路由随父级移除，登录页和 404 不受影响。
  // 逐个处理之前记下的动态根路由名字，保留启动时的公共路由。
  registeredRouteNames.forEach((name) => {
    // 移除已注册根记录时，Vue Router 也会移除它对应的子路由。
    if (router.hasRoute(name)) router.removeRoute(name)
  })
  // 清完后清空登记列表，下次可以记录新的角色路由。
  registeredRouteNames = []
  // 让下一次受保护导航意识到业务路由需要重新装配。
  registeredRole = ''
}

/**
 * 按角色过滤并注册业务路由，沿用常量路由里的 404 兜底。
 * @param {object} router 路由实例
 * @param {string} role 当前角色
 */
function registerDynamicRoutes(router, role) {
  // 角色裁剪只控制页面可达性，不能代替服务端接口鉴权。
  // 用工具函数筛出当前角色能用的记录，再逐个注册；原始候选表不变。
  filterRoutesByRole(asyncRoutes, role).forEach((route) => {
    // 加入一条路由记录；它不会自动让本次已经匹配的目标地址重匹配。
    router.addRoute(route)
    // 记住根路由的 name，之后切角色时可以按名移除。
    registeredRouteNames.push(route.name)
  })
  // 标记哪一种角色已经注册完，重匹配时不会重复走注册分支。
  registeredRole = role
}

/**
 * 当前导航是否命中了 404 兜底路由
 * @param {object} to 目标路由对象
 * @returns {boolean}
 */
function isNotFoundRoute(to) {
  // matched 是从父级到末级的匹配记录；没有记录或末级是 NotFound，才视为没匹配到业务页面。
  return to.matched.length === 0 || to.matched[to.matched.length - 1].name === 'NotFound'
}

/**
 * 安装全局前置守卫。
 * @param {object} router 路由实例
 */
export function setupRouterGuard(router) {
  // 首次导航前先注册登录页和兜底，直达业务地址时由守卫补齐业务路由。
  // 先让 Vue Router 识别登录页和 404，再给任何导航安装检查。
  registerConstantRoutes(router)

  // to 是要去的目标；回调可异步取用户，返回 true 放行，返回一个地址会发起新导航。
  router.beforeEach(async (to) => {
    // 在每次导航时取 Pinia 最新会话，而不是在注册守卫时保存一份旧值。
    const userStore = useUserStore()

    // 1. 白名单：未登录可访问；已登录访问 /login 直接按角色回首页
    // includes 看 /login 是否在白名单；这里用 path，不会被 query 与 hash 干扰。
    if (WHITE_LIST.includes(to.path)) {
      // 已有 token 时访问登录页，先改去角色首页；是否真有效在后续请求中验证。
      if (userStore.token) return getHomePathByRole(userStore.role)
      // 没有 token 时已经来到登录页，直接允许渲染，避免反复重定向。
      return true
    }

    // 2. 没有 token：拦截到登录页，并把原地址放进 redirect，登录后可以回跳
    // 非白名单地址必须先有会话凭据；没有就不访问业务页面。
    if (!userStore.token) {
      // 取消旧角色可能留下的业务路由。
      resetDynamicRoutes(router)
      // 把还没去成的完整地址放进 query，供登录页成功后读回。
      return { path: '/login', query: { redirect: to.fullPath } }
    }

    // 3. 首次进入或缺少家庭身份时查 /auth/me，刷新后以数据库中的归属为准。
    // 首次导航 registeredRole 为空，或旧快照缺少 familyId 键时查一次身份；管理员的 null 不等于缺字段。
    if (!registeredRole || userStore.userInfo?.familyId === undefined) {
      // 记下发请求时的 token，等待期间用户可能换了账号。
      const sessionToken = userStore.token
      // 把读取当前用户可能出现的拒绝限制在此分支内处理。
      try {
        // 这里才发 /auth/me；store 只是返回结果，不会替守卫改 userInfo。
        const userInfo = await userStore.fetchUserInfo()
        // 查询期间切换账号时，旧响应不能覆盖新的登录态。
        // 只接受和当前 token 对应的结果，避免旧请求较晚回来时覆盖新账号。
        if (sessionToken === userStore.token) userStore.setUser(userInfo)
      } catch {
        // 401 已由拦截器处理；普通网络异常在此处不直接等同于退出。
        // 401 由请求拦截器清理会话，临时网络错误时仍可使用已有登录态导航。
      }
      // 只有 token 与用户信息都在时，才继续按角色导航；不完整就回登录。
      if (!userStore.token || !userStore.userInfo) {
        // 清掉残留的半套登录信息。
        userStore.resetAuth()
        // 连同动态路由一起恢复未登录状态。
        resetDynamicRoutes(router)
        // 保留本来想去的页面，方便下次重新登录。
        return { path: '/login', query: { redirect: to.fullPath } }
      }
    }

    // 4. 动态路由还没注册，或角色变了：按角色注册后重新走一次当前导航
    // 首次进入或角色变了才更新路由；相同角色时跳过。
    if (registeredRole !== userStore.role) {
      // 先移除旧角色能用的路由，再注册新角色，避免两套路由混用。
      resetDynamicRoutes(router)
      // 依据最新的 role 安装对应页面；已注册角色随之更新。
      registerDynamicRoutes(router, userStore.role)
      // 重新匹配同一路径（保留 query 和 hash），让原先只命中兜底的地址有机会命中业务记录。
      return { path: to.path, query: to.query, hash: to.hash, replace: true }
    }

    // 5. 命中 404：如果该地址在完整路由表里存在，说明是"当前角色无权访问"
    // 同时满足「当前未匹配业务页面」和「完整候选表有这条路径」时，视为当前角色不能进入。
    if (isNotFoundRoute(to) && isKnownRoutePath(asyncRoutes, to.path)) {
      // 这是浏览器的导航提示，不代表 API 返回了 HTTP 403。
      ElMessage.warning('无权限访问该页面')
      // 不留在不可进入的页，改去该角色的默认首页。
      return getHomePathByRole(userStore.role)
    }

    // 允许本次导航继续；未知路径此前没被判作无权限，会由 404 路由渲染。
    return true
  })
}
