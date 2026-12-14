// 路由实例：守卫初始化时注册登录页和兜底，登录后按角色动态注册业务路由。
import { createRouter, createWebHistory } from 'vue-router'

import { setupRouterGuard } from './guard'
// 创建路由实例
const router = createRouter({
  // history 模式：地址栏是真实路径（不带 #），部署时服务器需回退到 index.html
  history: createWebHistory(import.meta.env.BASE_URL),
  // 常量和动态路由统一在守卫配置，未登录的业务地址会回跳登录页。
  routes: [],
})

// 安装全局守卫，并将路由实例作为参数传递（登录校验 + 动态路由注册 + 404 兜底 + 无权限提示）
setupRouterGuard(router)

export default router
