// 统一错误类型（R9a）
// 设计：路由层只负责「发现错误 + 抛对应 ApiError」，由 error 中间件统一转成
//       { code, message }；业务校验错误沿用 Mock 的习惯返回 HTTP 200 + code 400，
//       401/403/404 使用对应 HTTP 状态码（前端拦截器对 401 有特殊处理）。
export class ApiError extends Error {
  /**
   * @param {number} code 业务错误码（400/401/403/404/500）
   * @param {string} message 给用户看的错误提示
   * @param {number} [httpStatus] HTTP 状态码；业务校验错误默认 200（与 Mock 契约一致）
   */
  constructor(code, message, httpStatus = 200) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

/** 参数/业务校验错误：HTTP 200 + code 400（前端响应拦截器按 code 提示） */
export function badRequest(message) {
  return new ApiError(400, message, 200)
}

/** 未登录 / token 失效：HTTP 401（前端拦截器据此清登录态并跳登录页） */
export function unauthorized(message = '登录已过期，请重新登录') {
  return new ApiError(401, message, 401)
}

/** 无权限：HTTP 403 */
export function forbidden(message = '没有权限访问该资源') {
  return new ApiError(403, message, 403)
}

/** 资源不存在：HTTP 404 */
export function notFound(message = '资源不存在') {
  return new ApiError(404, message, 404)
}
