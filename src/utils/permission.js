// 路由权限工具：只做纯函数式的数据处理，不依赖 router / store，方便阅读与复用
// 数据流：完整路由表 asyncRoutes → filterRoutesByRole(按角色过滤) → addRoute 动态注册
//        过滤后的路由表再 → toMenuTree → S3 的 AppMenu 渲染菜单

/**
 * 把父子路径拼成绝对路径：父 '/' + 子 'recipes' → '/recipes'
 * @param {string} parentPath 父级绝对路径
 * @param {string} path 当前路由的 path
 * @returns {string} 绝对路径
 */
function resolvePath(parentPath, path) {
  // 子路由已经写成绝对路径（以 / 开头）时直接使用
  if (path.startsWith('/')) return path
  // 相对路径拼接后去掉可能出现的重复斜杠
  return `${parentPath}/${path}`.replace(/\/{2,}/g, '/')
}

/**
 * 按角色过滤路由表（递归过滤）。
 * 规则：路由声明了 meta.roles 时必须包含当前角色；父路由过滤后没有任何子路由则整条丢弃。
 * @param {Array} routes 完整路由表
 * @param {string} role 当前角色 family / admin
 * @returns {Array} 当前角色可注册的路由表（新数组，不修改原表）
 */
export function filterRoutesByRole(routes, role) {
  // 用新数组收集允许的记录，不直接删原路由表。
  const result = []
  // 逐条检查当前层的候选记录；回调内的 return 只跳过这一条。
  routes.forEach((route) => {
    // 没有声明 roles 的路由默认所有角色可见（例如以后的公共页面）
    // meta 是路由的附加信息；没有 meta 时安全得到 undefined，而不是抛错。
    const roles = route.meta?.roles
    // 只有明确列了允许角色且没有当前角色才跳过；没声明 roles 不在这里拦。
    if (roles && !roles.includes(role)) return

    // 浅拷贝当前路由：避免把过滤后的 children 写回原路由表，导致二次过滤出错
    // 展开复制当前记录，因为下一步需要替换 children，不能把过滤结果写回原始候选表。
    const nextRoute = { ...route }
    // 当这是一条包着子页的布局/模块记录，子记录也要做同样检查。
    if (route.children) {
      // 对下一层再执行一次同样的筛选，把结果只写到副本上。
      nextRoute.children = filterRoutesByRole(route.children, role)
      // 父路由只是"布局壳"，子路由全被过滤后没有存在的意义
      // 子页全被筛掉时也跳过父壳，避免注册一个没有可访问页面的入口。
      if (nextRoute.children.length === 0) return
    }
    // 当前记录通过检查，收进这次角色专用的路由表。
    result.push(nextRoute)
  })
  // 将筛选结果交给 guard.js，让它逐条 addRoute。
  return result
}

/**
 * 把路由表转成菜单树（S3 的 AppMenu 直接渲染它）。
 * 规则：meta.hidden 的详情页不进菜单；没有 title 的布局路由不生成菜单项，把子菜单提升到顶层。
 * @param {Array} routes 已按角色过滤后的路由表
 * @param {string} parentPath 父级绝对路径
 * @returns {Array<{ path: string, title: string, icon: string, children: Array }>}
 */
export function toMenuTree(routes, parentPath = '') {
  const menus = []
  routes.forEach((route) => {
    const fullPath = resolvePath(parentPath, route.path)
    const children = route.children ? toMenuTree(route.children, fullPath) : []

    // 隐藏路由（如菜谱详情）不显示在菜单里
    if (route.meta?.hidden) return

    // 布局路由没有 title：不生成菜单项，直接把子菜单铺到上一层
    if (!route.meta?.title) {
      menus.push(...children)
      return
    }
    menus.push({
      path: fullPath,
      title: route.meta.title,
      icon: route.meta.icon || '',
      children,
    })
  })
  return menus
}

/**
 * 把路由路径转成匹配用的正则：
 * 静态段原样匹配；:id 匹配一段任意字符串；:id? 表示这一段可以没有
 * 例：/recipes/:id → /^\/recipes\/[^/]+\/?$/；/admin/recipes/edit/:id? → 允许末段省略
 * @param {string} routePath 路由 path（可含动态段）
 * @returns {RegExp}
 */
function routeToRegExp(routePath) {
  let pattern = '^'
  routePath
    .split('/')
    .filter(Boolean)
    .forEach((segment) => {
      if (segment.startsWith(':')) {
        const isOptional = segment.endsWith('?')
        pattern += isOptional ? '(?:/[^/]+)?' : '/[^/]+'
        return
      }
      // 静态段：转义正则特殊字符后原样匹配
      pattern += `/${segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
    })
  return new RegExp(`${pattern}/?$`)
}

/**
 * 收集完整路由表里所有叶子路由的绝对路径（用于区分"无权限"与"页面不存在"）
 * @param {Array} routes 完整路由表（asyncRoutes）
 * @param {string} parentPath 父级绝对路径
 * @returns {string[]} 绝对路径列表
 */
export function getAllRoutePaths(routes, parentPath = '') {
  const paths = []
  routes.forEach((route) => {
    const fullPath = resolvePath(parentPath, route.path)
    // 纯布局只收集叶子；有重定向的模块入口也是用户可访问的权限路径。
    if (route.children && route.redirect && fullPath !== '/') paths.push(fullPath)
    if (route.children) paths.push(...getAllRoutePaths(route.children, fullPath))
    else paths.push(fullPath)
  })
  return paths
}

/**
 * 判断地址是否存在于"完整路由表"中。
 * 用途：守卫里命中 404 时，若地址其实存在（只是当前角色未注册），应提示"无权限"而不是"页面不存在"。
 * @param {Array} routes 完整路由表（asyncRoutes）
 * @param {string} path 当前访问的地址
 * @returns {boolean}
 */
export function isKnownRoutePath(routes, path) {
  return getAllRoutePaths(routes).some((routePath) => routeToRegExp(routePath).test(path))
}

/**
 * 登录后的默认首页：管理员进管理端，家庭用户进菜谱页
 * （R3 移除工作台后，家庭端首页改为「菜谱」）
 * @param {string} role 当前角色
 * @returns {string} 首页路径
 */
export function getHomePathByRole(role) {
  // 三元表达式：只有 admin 去后台菜谱；家庭账号以及其他值都走默认菜谱页。
  return role === 'admin' ? '/admin/recipes' : '/recipes'
}
