// 冰箱接口（R9b）：查询 + 手动添加/编辑/删除
// 业务口径沿用 R6：7 个非调味品类、自由名称自动归类（字典/别名 → 关键词兜底 → 其他）、调味类拒绝、单位 g/ml/个。
import { Router } from 'express'

import { pool } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { addDays, formatDate, parseDate } from '../../src/utils/date.js'
import { FOOD_CATEGORY_ID, classifyFoodName } from '../../src/utils/foodCategory.js'
import { toDisplay } from '../../src/utils/unit.js'
import { badRequest, notFound } from '../utils/errors.js'
import { getIngredientLookup } from '../utils/business.js'

const router = Router()

// 冰箱的列表、分页与写操作都使用当前家庭。
router.use(authenticate, requireFamily)

// 冰箱允许的单位：与手动添加下拉一致（冰箱不参与采购换算）
const PANTRY_UNITS = ['g', 'ml', '个']

/**
 * 冰箱行 → 前端字段（join 食材字典与品类，算剩余天数）
 * @param {object} row 查询行（含 ingredient_name/ingredient_category_id/unit_base/shelf_life_days/category_name）
 * @returns {object}
 */
function toPantryRow(row) {
  const today = formatDate(new Date())
  const categoryId = row.category_id ?? row.ingredient_category_id ?? FOOD_CATEGORY_ID.other
  return {
    id: Number(row.id),
    familyId: Number(row.family_id),
    ingredientId: row.ingredient_id === null ? null : Number(row.ingredient_id),
    name: row.name || row.ingredient_name || '未知食材',
    categoryId,
    categoryName: row.category_name || '其他',
    unitBase: row.unit_base || row.unit,
    shelfLifeDays: row.shelf_life_days ?? 0,
    amount: Number(row.amount),
    unit: row.unit,
    display: toDisplay(Number(row.amount), row.unit),
    boughtAt: row.bought_at,
    expireAt: row.expire_at,
    // 剩余天数：到期日 - 今天（本地日期字符串，直接按天相减）
    daysLeft: Math.round((parseDate(row.expire_at) - parseDate(today)) / 86400000),
  }
}

// 查询冰箱行时统一 join 食材与品类，保证响应字段齐全
const PANTRY_SELECT = `
  SELECT p.*, i.name AS ingredient_name, i.category_id AS ingredient_category_id,
         i.unit_base, i.shelf_life_days, c.name AS category_name
  FROM pantry_items p
  LEFT JOIN ingredients i ON i.id = p.ingredient_id
  LEFT JOIN categories c ON c.id = COALESCE(p.category_id, i.category_id)
`

/**
 * 按 id 查询一条冰箱行（写操作后返回给前端）
 * @param {number} familyId 已认证的家庭 ID
 * @param {number} id 冰箱行 id
 * @returns {Promise<object|null>}
 */
async function getPantryRowById(familyId, id) {
  const [rows] = await pool.query(`${PANTRY_SELECT} WHERE p.family_id = ? AND p.id = ?`, [
    familyId,
    id,
  ])
  return rows[0] ? toPantryRow(rows[0]) : null
}

/**
 * 校验并整理冰箱表单（新增/编辑共用）
 * @param {object} body 请求体
 * @param {object|null} current 编辑时的原行
 * @returns {Promise<object>} 可写入字段
 */
async function normalizePantryPayload(body, current = null) {
  const name = String(body.name ?? current?.name ?? '').trim()
  if (!name) throw badRequest('请输入食材名称')
  if (name.length > 20) throw badRequest('食材名称不能超过 20 个字')

  // 名称精确匹配字典/别名；匹配不到用关键词规则兜底；调味类不纳入冰箱
  const lookup = await getIngredientLookup()
  const ingredient = lookup.get(name) || null
  const categoryId = ingredient?.category_id ?? classifyFoodName(name)
  if (categoryId === FOOD_CATEGORY_ID.condiment) {
    throw badRequest('调味类食材不纳入冰箱管理')
  }

  const rawAmount = body.amount === undefined ? current?.amount : body.amount
  const amount = Math.round(Number(rawAmount) || 0)
  if (amount <= 0) throw badRequest('数量必须大于 0')

  const unit = String(body.unit ?? current?.unit ?? 'g')
  if (!PANTRY_UNITS.includes(unit)) throw badRequest('单位仅支持 g / ml / 个')

  const boughtAt = String(body.boughtAt ?? current?.boughtAt ?? formatDate(new Date()))
  const expireAt = String(
    body.expireAt ?? current?.expireAt ?? addDays(boughtAt, ingredient?.shelf_life_days || 7),
  )
  return {
    ingredientId: ingredient?.id ?? null,
    name,
    categoryId,
    amount,
    unit,
    boughtAt,
    expireAt,
  }
}

/**
 * 查询冰箱：不传 page 返回数组（冰箱页分类/临期面板一次取全量）；传 page 返回分页对象。
 * 调味类不返回（即便库里有历史数据）。
 */
router.get('/', async (req, res, next) => {
  try {
    const keyword = String(req.query.keyword || '').trim()
    const categoryId =
      req.query.categoryId === undefined || req.query.categoryId === ''
        ? null
        : Number(req.query.categoryId)
    // 家庭条件在分页和无分页请求中始终生效。
    const params = [req.user.familyId, FOOD_CATEGORY_ID.condiment]
    const conditions = ['p.family_id = ?', 'COALESCE(p.category_id, i.category_id) <> ?']
    if (keyword) {
      conditions.push('COALESCE(p.name, i.name) LIKE ?')
      params.push(`%${keyword}%`)
    }
    if (categoryId !== null) {
      conditions.push('COALESCE(p.category_id, i.category_id) = ?')
      params.push(categoryId)
    }
    // 到期日升序：快过期的排在前面
    const [rows] = await pool.query(
      `${PANTRY_SELECT} WHERE ${conditions.join(' AND ')} ORDER BY p.expire_at, p.id`,
      params,
    )
    const list = rows.map(toPantryRow)
    if (req.query.page !== undefined && req.query.page !== '') {
      const page = Math.max(1, Number(req.query.page) || 1)
      const pageSize = Math.max(1, Math.min(100, Number(req.query.pageSize) || 10))
      const start = (page - 1) * pageSize
      sendOk(res, { list: list.slice(start, start + pageSize), total: list.length, page, pageSize })
      return
    }
    sendOk(res, list)
  } catch (error) {
    next(error)
  }
})

/** 新增冰箱食材 */
router.post('/', async (req, res, next) => {
  try {
    const payload = await normalizePantryPayload(req.body || {})
    const familyId = req.user.familyId
    const [result] = await pool.query(
      `INSERT INTO pantry_items
        (family_id, ingredient_id, name, category_id, amount, unit, bought_at, expire_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        familyId,
        payload.ingredientId,
        payload.name,
        payload.categoryId,
        payload.amount,
        payload.unit,
        payload.boughtAt,
        payload.expireAt,
      ],
    )
    sendOk(res, await getPantryRowById(familyId, result.insertId))
  } catch (error) {
    next(error)
  }
})

/** 编辑冰箱食材：名称变化会重新归类 */
router.put('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const familyId = req.user.familyId
    const current = await getPantryRowById(familyId, id)
    if (!current) throw notFound('冰箱记录不存在')

    const payload = await normalizePantryPayload(req.body || {}, current)
    // 写入和返回都检查家庭，缺失记录与其他家庭记录使用同一提示。
    const [result] = await pool.query(
      `UPDATE pantry_items SET ingredient_id = ?, name = ?, category_id = ?, amount = ?,
         unit = ?, bought_at = ?, expire_at = ? WHERE id = ? AND family_id = ?`,
      [
        payload.ingredientId,
        payload.name,
        payload.categoryId,
        payload.amount,
        payload.unit,
        payload.boughtAt,
        payload.expireAt,
        id,
        familyId,
      ],
    )
    if (!result.affectedRows) throw notFound('冰箱记录不存在')
    sendOk(res, await getPantryRowById(familyId, id))
  } catch (error) {
    next(error)
  }
})

/** 删除冰箱食材 */
router.delete('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    // 删除只影响当前家庭的记录。
    const [result] = await pool.query('DELETE FROM pantry_items WHERE id = ? AND family_id = ?', [
      id,
      req.user.familyId,
    ])
    if (!result.affectedRows) throw notFound('冰箱记录不存在')
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

export default router
