// 统一错误处理中间件（R9a）
// 路由层 throw ApiError 后都会落到这里：转成 { code, message } 响应，
// 非 ApiError（如 SQL 异常）统一 500，避免把数据库细节暴露给前端。
import { ApiError } from '../utils/errors.js'

/**
 * 404 兜底：所有未匹配的 /api 路径
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
export function notFoundHandler(req, res) {
  res.status(404).json({ code: 404, message: `接口不存在：${req.method} ${req.originalUrl}` })
}

/**
 * 统一错误处理（Express 4 参数签名，必须保留 next 才能被识别为错误中间件）
 * @param {Error} error 抛出的错误
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export function errorHandler(error, req, res, next) {
  // 已发送响应头时（如流式响应中途失败），交给 Express 默认处理
  if (res.headersSent) return next(error)

  if (error instanceof ApiError) {
    res.status(error.httpStatus).json({ code: error.code, message: error.message, data: null })
    return
  }

  console.error('[server] 未处理异常：', error)
  res.status(500).json({ code: 500, message: '服务器开小差了，请稍后重试', data: null })
}
