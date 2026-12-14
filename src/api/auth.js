// 认证相关接口：登录、注册、获取当前用户信息
// 页面不允许直接写 axios，所有请求都通过这里 → utils/request.js
// 使用已经配置 baseURL 和拦截器的 axios 实例，不直接用默认 axios。
import request from '@/utils/request'

/**
 * 登录
 * @param {{ username: string, password: string }} data 登录表单
 * @returns {Promise<{ token: string, userInfo: object }>}
 */
export function login(data) {
  // post 第二个参数是请求体；实例 baseURL 加 /api，最终发 POST /api/auth/login，并把 Promise 返回给 store。
  return request.post('/auth/login', data)
}

/**
 * 注册普通账号并获取新家庭的登录态。
 * @param {{ username: string, password: string, confirmPassword: string }} data 注册表单
 * @returns {Promise<{ token: string, userInfo: object }>}
 */
export function register(data) {
  // 注册发送包含确认密码的对象；这里不拆响应、不跳转，只交给同一个请求实例。
  return request.post('/auth/register', data)
}

/**
 * 获取当前登录用户信息（刷新后恢复会话 / 校验 token 是否有效）
 * @returns {Promise<object>} 用户信息
 */
export function getMe() {
  // 读取当前用户不需要提交账号密码；若 Pinia 有 token，拦截器会自动加请求头。
  return request.get('/auth/me')
}
