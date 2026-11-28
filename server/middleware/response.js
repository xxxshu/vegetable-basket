// 统一响应工具（R9a）
// 约定与前端 request.js 一致：成功 { code: 0, message: 'ok', data }；
// 业务失败 { code: 400/403/... , message, data: null }，由 error 中间件统一输出。
/**
 * 返回成功响应
 * @param {import('express').Response} res Express 响应对象
 * @param {unknown} data 业务数据
 */
export function sendOk(res, data = null) {
  res.status(200).json({ code: 0, message: 'ok', data })
}
