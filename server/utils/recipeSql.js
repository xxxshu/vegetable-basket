// 菜谱查询公共 SQL（R9b）
// 列表/详情/计划/采购/推荐都需要同一套「菜谱摘要 + 分类名称」字段，抽到这里避免 SQL 复制不一致。
export const RECIPE_SUMMARY_SELECT = `
  SELECT r.id, r.title, r.cover, r.description, r.category_id, r.dish_category_id,
         r.method, r.difficulty, r.difficulty_stars, r.calories, r.kcal,
         r.protein, r.fat, r.carb, r.fiber, r.sodium,
         r.time_min, r.base_servings, r.status, r.source, r.has_text, r.has_video,
         r.video_bv, r.emoji, r.tags, r.main_ingredients, r.images, r.tools, r.source_info,
         ic.name AS category_name,
         dc.name AS dish_category_name, dc.key AS dish_category_key
  FROM recipes r
  LEFT JOIN categories ic ON ic.id = r.category_id
  LEFT JOIN categories dc ON dc.id = r.dish_category_id
`
