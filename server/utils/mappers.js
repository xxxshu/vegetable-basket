// 行数据 → 接口响应字段的映射（R9a）
// 目的：数据库 snake_case 列名统一转成前端使用的 camelCase，避免每个路由重复写转换。
/**
 * 解析 JSON 列：MySQL 的 JSON 列经 mysql2 可能返回字符串或对象，这里统一兜底
 * @param {unknown} value 列值
 * @param {unknown} fallback 解析失败时的默认值
 * @returns {any}
 */
export function parseJson(value, fallback = null) {
  if (value === null || value === undefined) return fallback
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch {
    return fallback
  }
}

/**
 * 用户行 → 前端需要的用户信息（绝不返回 password_hash）
 * @param {object} row users 表行
 * @returns {{ id:number, username:string, nickname:string, avatar:string, role:string, familyId:number|null, isFamilyOwner:boolean }}
 */
export function toUserInfo(row) {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    avatar: row.avatar,
    role: row.role,
    // 平台角色与家庭身份独立，管理员没有家庭归属。
    familyId: row.role === 'family' ? row.family_id : null,
    isFamilyOwner: row.role === 'family' && row.family_id !== null && row.owner_user_id === row.id,
  }
}

/**
 * 分类行 → 前端字段
 * @param {object} row categories 表行
 * @returns {{ id:number, name:string, type:string, sort:number, key:string }}
 */
export function toCategory(row) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    sort: row.sort,
    key: row.key || '',
  }
}

/**
 * 食材行 → 前端字段（管理端字典页/菜谱编辑下拉/聚合都会用到）
 * @param {object} row ingredients 表行（可带 join 出来的 category_name）
 * @returns {object}
 */
export function toIngredient(row) {
  return {
    id: row.id,
    name: row.name,
    categoryId: row.category_id,
    categoryName: row.category_name || '',
    unitBase: row.unit_base,
    pricePerUnit: row.price_per_unit,
    aliases: parseJson(row.aliases, []),
    shelfLifeDays: row.shelf_life_days,
    source: row.source,
  }
}

/**
 * 菜谱行（带分类名称 join）→ 列表卡片/管理端表格字段
 * 字段口径与 Mock 的 toImportedSummary / toLocalRecipeSummary 保持一致，R9b 前端切真实接口不用改页面。
 * @param {object} row recipes 查询行（LEFT JOIN categories 两处 + 已解析 JSON）
 * @returns {object}
 */
export function toRecipeSummary(row) {
  return {
    id: Number(row.id),
    title: row.title,
    cover: row.cover || '',
    description: row.description || '',
    categoryId: row.category_id === null ? null : Number(row.category_id),
    categoryName: row.category_name || '',
    dishCategoryId: row.dish_category_id === null ? null : Number(row.dish_category_id),
    dishCategoryKey: row.dish_category_key || 'other',
    dishCategoryName: row.dish_category_name || '其他',
    method: row.method || '',
    difficulty: Number(row.difficulty) || 1,
    difficultyStars: row.difficulty_stars === null ? null : Number(row.difficulty_stars),
    calories: Number(row.calories) || 0,
    kcal: row.kcal === null ? null : Number(row.kcal),
    timeMin: Number(row.time_min) || 0,
    baseServings: Number(row.base_servings) || 1,
    status: Number(row.status),
    source: row.source,
    // 导入菜谱来自构建脚本，管理端只读（R7 只读标记的前端依据）
    readOnly: row.source !== 'local',
    hasText: Boolean(row.has_text),
    hasVideo: Boolean(row.has_video),
    videoBv: row.video_bv || '',
    emoji: row.emoji || '',
    tags: parseJson(row.tags, []),
    mainIngredients: parseJson(row.main_ingredients, []),
  }
}
