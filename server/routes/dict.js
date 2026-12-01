// 字典接口（R9a）：分类只读字典与食材管理
// 管理端规则（与 R7 前端只读标记保持一致）：
// - 导入生成的食材（source=generated）只读：编辑/删除返回 403
// - 被菜谱 / 采购 / 冰箱引用的数据不能删除（返回业务错误）
import { Router } from 'express'

import { pool } from '../db/pool.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { badRequest, forbidden, notFound } from '../utils/errors.js'
import { parseJson, toCategory, toIngredient } from '../utils/mappers.js'

const router = Router()

/**
 * 别名归一：支持数组（接口调用）与逗号/顿号分隔字符串（管理端表单）
 * @param {unknown} value 入参
 * @returns {string[]}
 */
function normalizeAliases(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((item) => String(item).trim()).filter(Boolean))]
  }
  if (typeof value === 'string') {
    return [
      ...new Set(
        value
          .split(/[,，、]/)
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    ]
  }
  return []
}

/**
 * 食材名称唯一性校验
 * @param {string} name 名称
 * @param {number|null} excludeId 编辑时排除自身 id
 */
async function ensureIngredientNameUnique(name, excludeId = null) {
  const params = [name]
  let sql = 'SELECT id FROM ingredients WHERE name = ?'
  if (excludeId !== null) {
    sql += ' AND id <> ?'
    params.push(excludeId)
  }
  const [rows] = await pool.query(`${sql} LIMIT 1`, params)
  if (rows[0]) throw badRequest(`食材「${name}」已存在`)
}

// ---------- 分类接口 ----------

/**
 * 查询分类字典
 * 返回数组（前端下拉/筛选使用）；支持 type=ingredient|method|dish
 */
router.get('/categories', authenticate, async (req, res, next) => {
  try {
    const type = String(req.query.type || '').trim()
    const params = []
    let whereSql = ''
    if (type) {
      whereSql = 'WHERE type = ?'
      params.push(type)
    }
    const [rows] = await pool.query(
      `SELECT id, name, type, sort, \`key\` FROM categories ${whereSql} ORDER BY type, sort, id`,
      params,
    )
    sendOk(res, rows.map(toCategory))
  } catch (error) {
    next(error)
  }
})

// ---------- 食材字典接口 ----------

/**
 * 查询食材字典
 * 不传 page → 返回数组（菜谱编辑/聚合等字典场景）；传 page → 返回分页对象（管理端表格）
 */
router.get('/ingredients', authenticate, async (req, res, next) => {
  try {
    const keyword = String(req.query.keyword || '').trim()
    const categoryId =
      req.query.categoryId === undefined || req.query.categoryId === ''
        ? null
        : Number(req.query.categoryId)
    const params = []
    const conditions = []
    if (keyword) {
      conditions.push('(i.name LIKE ? OR i.aliases LIKE ?)')
      params.push(`%${keyword}%`, `%${keyword}%`)
    }
    if (categoryId !== null) {
      conditions.push('i.category_id = ?')
      params.push(categoryId)
    }
    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const [rows] = await pool.query(
      `SELECT i.*, c.name AS category_name
       FROM ingredients i
       LEFT JOIN categories c ON c.id = i.category_id
       ${whereSql}
       ORDER BY i.id`,
      params,
    )
    const list = rows.map(toIngredient)

    // 管理端 ProTable：传了 page 才分页；数组形态保持给字典下拉复用
    if (req.query.page !== undefined && req.query.page !== '') {
      const page = Math.max(1, Number(req.query.page) || 1)
      const pageSize = Math.max(1, Math.min(100, Number(req.query.pageSize) || 10))
      const start = (page - 1) * pageSize
      sendOk(res, {
        list: list.slice(start, start + pageSize),
        total: list.length,
        page,
        pageSize,
      })
      return
    }
    sendOk(res, list)
  } catch (error) {
    next(error)
  }
})

/**
 * 校验并整理食材表单（新增/编辑共用）
 * @param {object} body 请求体
 * @param {object|null} currentItem 编辑时的原记录
 * @returns {Promise<object>} 可写入字段
 */
async function normalizeIngredientPayload(body, currentItem = null) {
  const name = String(body.name ?? currentItem?.name ?? '').trim()
  if (!name) throw badRequest('食材名称不能为空')
  if (name.length > 20) throw badRequest('食材名称不能超过 20 个字')
  await ensureIngredientNameUnique(name, currentItem?.id ?? null)

  const categoryId = Number(body.categoryId ?? currentItem?.category_id)
  const [categoryRows] = await pool.query(
    "SELECT id FROM categories WHERE id = ? AND type = 'ingredient' LIMIT 1",
    [categoryId],
  )
  if (!categoryRows[0]) throw badRequest('请选择食材品类')

  const unitBase = String(body.unitBase ?? currentItem?.unit_base ?? 'g')
  if (!['g', 'ml', '个'].includes(unitBase)) throw badRequest('基准单位只能是 g / ml / 个')
  // 已被菜谱引用的食材不能改基准单位：菜谱用量按旧单位存，改了会导致聚合结果错误
  if (currentItem && unitBase !== currentItem.unit_base) {
    const [usedRows] = await pool.query(
      'SELECT id FROM recipe_ingredients WHERE ingredient_id = ? LIMIT 1',
      [currentItem.id],
    )
    if (usedRows[0]) throw badRequest('该食材已被菜谱引用，不能修改基准单位')
  }

  const shelfLifeDays = Math.round(Number(body.shelfLifeDays ?? currentItem?.shelf_life_days ?? 7))
  if (!(shelfLifeDays >= 1 && shelfLifeDays <= 3650)) {
    throw badRequest('保质期需在 1-3650 天之间')
  }

  const aliases =
    body.aliases === undefined
      ? parseJson(currentItem?.aliases, [])
      : normalizeAliases(body.aliases)

  return { name, categoryId, unitBase, shelfLifeDays, aliases }
}

/**
 * 新增食材（管理员）：source 标记为 manual，前端据此允许编辑/删除
 */
router.post('/ingredients', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const payload = await normalizeIngredientPayload(req.body || {})
    const [rows] = await pool.query('SELECT COALESCE(MAX(id), 0) AS max_id FROM ingredients')
    const id = Number(rows[0].max_id) + 1
    await pool.query(
      `INSERT INTO ingredients
        (id, name, category_id, unit_base, aliases, shelf_life_days, source)
       VALUES (?, ?, ?, ?, ?, ?, 'manual')`,
      [
        id,
        payload.name,
        payload.categoryId,
        payload.unitBase,
        JSON.stringify(payload.aliases),
        payload.shelfLifeDays,
      ],
    )
    sendOk(res, { id, ...payload })
  } catch (error) {
    next(error)
  }
})

/**
 * 编辑食材（管理员）：导入生成条目只读
 */
router.put('/ingredients/:id', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM ingredients WHERE id = ? LIMIT 1', [id])
    const item = rows[0]
    if (!item) throw notFound('食材不存在')
    if (item.source === 'generated') {
      throw forbidden('导入生成的食材为只读，请通过数据构建脚本维护')
    }

    const payload = await normalizeIngredientPayload(req.body || {}, item)
    await pool.query(
      `UPDATE ingredients SET name = ?, category_id = ?, unit_base = ?,
         aliases = ?, shelf_life_days = ? WHERE id = ?`,
      [
        payload.name,
        payload.categoryId,
        payload.unitBase,
        JSON.stringify(payload.aliases),
        payload.shelfLifeDays,
        id,
      ],
    )
    sendOk(res, { id, ...payload })
  } catch (error) {
    next(error)
  }
})

/**
 * 删除食材（管理员）：导入生成只读；被菜谱/冰箱/采购引用时拒绝
 */
router.delete('/ingredients/:id', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM ingredients WHERE id = ? LIMIT 1', [id])
    const item = rows[0]
    if (!item) throw notFound('食材不存在')
    if (item.source === 'generated') throw forbidden('导入生成的食材为只读，不能删除')

    const referenced = [
      ['recipe_ingredients', '该食材已被菜谱使用，不能删除'],
      ['pantry_items', '该食材还有冰箱记录，请先在冰箱中删除'],
      ['shopping_items', '该食材已被采购清单使用，不能删除'],
    ]
    for (const [table, message] of referenced) {
      const [usedRows] = await pool.query(
        `SELECT id FROM ${table} WHERE ingredient_id = ? LIMIT 1`,
        [id],
      )
      if (usedRows[0]) throw badRequest(message)
    }

    await pool.query('DELETE FROM ingredients WHERE id = ?', [id])
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

export default router
