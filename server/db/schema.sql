-- 家庭菜篮子 · MySQL 建表脚本
-- 约定：
-- - 字符集统一 utf8mb4（中文/emoji 可用）；金额字段以「分」为整数，用量以最小整数单位为整数
-- - 导入菜谱 id 段 10001+；管理端新建菜谱 id 段 1–10000（由后端 SELECT MAX 分配）
-- - 外键：子表随父表删除（ON DELETE CASCADE），食材被删除时引用置空（SET NULL）
-- - 执行方式：pnpm db:reset（drop + create + 本脚本 + seed）
SET NAMES utf8mb4;

-- 1. 用户（管理员的 family_id 为空，家庭外键在两张表就绪后追加）
CREATE TABLE users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(50) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  nickname VARCHAR(50) NOT NULL DEFAULT '',
  avatar VARCHAR(500) NOT NULL DEFAULT '',
  role VARCHAR(20) NOT NULL DEFAULT 'family',
  family_id INT UNSIGNED NULL,
  invite_code CHAR(10) CHARACTER SET ascii COLLATE ascii_bin NULL,
  joined_at DATETIME(6) NULL,
  status TINYINT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_users_username (username),
  UNIQUE KEY uk_users_invite_code (invite_code)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 2. 家庭设置（注册事务先创建家庭，再关联户主）
CREATE TABLE family (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL DEFAULT '我的家庭',
  week_budget_fen INT UNSIGNED NOT NULL DEFAULT 0,
  owner_user_id INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_family_owner (owner_user_id),
  CONSTRAINT fk_family_owner FOREIGN KEY (owner_user_id) REFERENCES users (id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

ALTER TABLE users
  ADD CONSTRAINT fk_users_family FOREIGN KEY (family_id) REFERENCES family (id);

-- 3. 家庭偏好：diet=忌口 / allergy=过敏 / pantry=常备调料
CREATE TABLE user_preference (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  family_id INT UNSIGNED NOT NULL,
  type VARCHAR(20) NOT NULL,
  value VARCHAR(100) NOT NULL,
  UNIQUE KEY uk_pref_family_type_value (family_id, type, value),
  CONSTRAINT fk_pref_family FOREIGN KEY (family_id) REFERENCES family (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 4. 分类字典：ingredient 食材品类 / method 烹饪方式 / dish 菜品分类（共用一张表）
CREATE TABLE categories (
  id INT UNSIGNED NOT NULL PRIMARY KEY,
  name VARCHAR(50) NOT NULL,
  type VARCHAR(20) NOT NULL,
  sort INT NOT NULL DEFAULT 0,
  `key` VARCHAR(50) NULL,
  UNIQUE KEY uk_categories_type_name (type, name),
  KEY idx_categories_type (type)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 5. 食材字典：种子（seed）/ 构建期生成（generated，只读）/ 管理端新增（manual）
CREATE TABLE ingredients (
  id INT UNSIGNED NOT NULL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  category_id INT UNSIGNED NOT NULL,
  unit_base VARCHAR(10) NOT NULL DEFAULT 'g',
  price_per_unit INT UNSIGNED NOT NULL DEFAULT 0,
  aliases JSON NULL,
  shelf_life_days SMALLINT UNSIGNED NOT NULL DEFAULT 7,
  source VARCHAR(20) NOT NULL DEFAULT 'manual',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_ingredients_name (name),
  KEY idx_ingredients_category (category_id),
  CONSTRAINT fk_ingredients_category FOREIGN KEY (category_id) REFERENCES categories (id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 6. 菜谱：category_id=食材品类（管理端列表/旧筛选），dish_category_id=菜品分类（R3 菜谱页筛选）
CREATE TABLE recipes (
  id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  title VARCHAR(100) NOT NULL,
  cover MEDIUMTEXT NULL,
  emoji VARCHAR(20) NULL,
  description TEXT NULL,
  category_id INT UNSIGNED NULL,
  dish_category_id INT UNSIGNED NULL,
  method VARCHAR(20) NOT NULL DEFAULT '',
  difficulty TINYINT UNSIGNED NOT NULL DEFAULT 1,
  difficulty_stars TINYINT UNSIGNED NULL,
  calories INT UNSIGNED NOT NULL DEFAULT 0,
  kcal BIGINT NULL,
  protein DECIMAL(8, 1) NOT NULL DEFAULT 0,
  fat DECIMAL(8, 1) NOT NULL DEFAULT 0,
  carb DECIMAL(8, 1) NOT NULL DEFAULT 0,
  fiber DECIMAL(8, 1) NOT NULL DEFAULT 0,
  sodium DECIMAL(10, 1) NOT NULL DEFAULT 0,
  time_min SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  base_servings SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  status TINYINT NOT NULL DEFAULT 1,
  source VARCHAR(20) NOT NULL DEFAULT 'local',
  source_id VARCHAR(300) NULL,
  source_info JSON NULL,
  video_bv VARCHAR(30) NULL,
  video_title VARCHAR(300) NULL,
  has_text TINYINT NOT NULL DEFAULT 1,
  has_video TINYINT NOT NULL DEFAULT 0,
  tags JSON NULL,
  tools JSON NULL,
  images JSON NULL,
  main_ingredients JSON NULL,
  heat_score INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_recipes_status (status),
  KEY idx_recipes_source (source),
  KEY idx_recipes_category (category_id),
  KEY idx_recipes_dish_category (dish_category_id),
  KEY idx_recipes_method (method),
  KEY idx_recipes_difficulty (difficulty),
  KEY idx_recipes_time (time_min),
  KEY idx_recipes_calories (calories),
  CONSTRAINT fk_recipes_category FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_recipes_dish_category FOREIGN KEY (dish_category_id) REFERENCES categories (id) ON DELETE SET NULL
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 7. 菜谱食材行：ingredient_id 可为空（无字典/无用量条目），name 用于展示兜底
CREATE TABLE recipe_ingredients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  recipe_id BIGINT UNSIGNED NOT NULL,
  ingredient_id INT UNSIGNED NULL,
  name VARCHAR(100) NOT NULL DEFAULT '',
  standard_name VARCHAR(100) NULL,
  amount DECIMAL(10, 2) NULL,
  unit VARCHAR(10) NOT NULL DEFAULT '',
  amount_text VARCHAR(300) NULL,
  per_servings DECIMAL(6, 2) NULL,
  optional TINYINT NOT NULL DEFAULT 0,
  sort INT NOT NULL DEFAULT 0,
  KEY idx_recipe_ingredients_recipe (recipe_id),
  KEY idx_recipe_ingredients_ingredient (ingredient_id),
  CONSTRAINT fk_recipe_ingredients_recipe FOREIGN KEY (recipe_id) REFERENCES recipes (id) ON DELETE CASCADE,
  CONSTRAINT fk_recipe_ingredients_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients (id) ON DELETE SET NULL
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 8. 菜谱步骤行
CREATE TABLE recipe_steps (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  recipe_id BIGINT UNSIGNED NOT NULL,
  order_no INT NOT NULL DEFAULT 1,
  content TEXT NOT NULL,
  duration_min SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  group_name VARCHAR(100) NOT NULL DEFAULT '',
  KEY idx_recipe_steps_recipe (recipe_id, order_no),
  CONSTRAINT fk_recipe_steps_recipe FOREIGN KEY (recipe_id) REFERENCES recipes (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 9. 文图做法分节：blocks 存 JSON（段落/列表/标题/表格），前端按 type 渲染
CREATE TABLE recipe_sections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  recipe_id BIGINT UNSIGNED NOT NULL,
  level TINYINT UNSIGNED NOT NULL DEFAULT 1,
  title VARCHAR(200) NOT NULL DEFAULT '',
  blocks JSON NULL,
  sort INT NOT NULL DEFAULT 0,
  KEY idx_recipe_sections_recipe (recipe_id, sort),
  CONSTRAINT fk_recipe_sections_recipe FOREIGN KEY (recipe_id) REFERENCES recipes (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 10. 一周计划（一个家庭一周一条）
CREATE TABLE meal_plans (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  family_id INT UNSIGNED NOT NULL,
  week_start DATE NOT NULL,
  budget_fen INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_plans_family_week (family_id, week_start),
  CONSTRAINT fk_plans_family FOREIGN KEY (family_id) REFERENCES family (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 11. 计划格子（日期 × 餐次）
CREATE TABLE meal_plan_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  plan_id INT UNSIGNED NOT NULL,
  date DATE NOT NULL,
  meal_type VARCHAR(20) NOT NULL,
  recipe_id BIGINT UNSIGNED NULL,
  servings SMALLINT UNSIGNED NOT NULL DEFAULT 2,
  sort INT NOT NULL DEFAULT 0,
  KEY idx_plan_items_plan (plan_id, date, meal_type),
  CONSTRAINT fk_plan_items_plan FOREIGN KEY (plan_id) REFERENCES meal_plans (id) ON DELETE CASCADE,
  CONSTRAINT fk_plan_items_recipe FOREIGN KEY (recipe_id) REFERENCES recipes (id) ON DELETE SET NULL
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 12. 采购清单（草稿/已确认）
CREATE TABLE shopping_lists (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  family_id INT UNSIGNED NOT NULL,
  week_start DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  plan_signature VARCHAR(500) NULL,
  recipe_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_at DATETIME NULL,
  UNIQUE KEY uk_shopping_family_week (family_id, week_start),
  CONSTRAINT fk_shopping_family FOREIGN KEY (family_id) REFERENCES family (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 13. 采购清单项：sources 记录来源菜谱（R5 验收要求）
CREATE TABLE shopping_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  list_id INT UNSIGNED NOT NULL,
  ingredient_id INT UNSIGNED NULL,
  name VARCHAR(100) NOT NULL DEFAULT '',
  amount DECIMAL(10, 2) NULL,
  unit VARCHAR(10) NOT NULL DEFAULT '',
  category_id INT UNSIGNED NULL,
  checked TINYINT NOT NULL DEFAULT 0,
  price_fen INT UNSIGNED NOT NULL DEFAULT 0,
  source VARCHAR(20) NOT NULL DEFAULT '',
  note VARCHAR(300) NULL,
  is_unknown_amount TINYINT NOT NULL DEFAULT 0,
  sources JSON NULL,
  sort INT NOT NULL DEFAULT 0,
  KEY idx_shopping_items_list (list_id),
  CONSTRAINT fk_shopping_items_list FOREIGN KEY (list_id) REFERENCES shopping_lists (id) ON DELETE CASCADE,
  CONSTRAINT fk_shopping_items_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients (id) ON DELETE SET NULL
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 14. 核算清单（确认采购后生成）
CREATE TABLE shopping_accounts (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  family_id INT UNSIGNED NOT NULL,
  week_start DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  summary JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_at DATETIME NULL,
  UNIQUE KEY uk_accounts_family_week (family_id, week_start),
  CONSTRAINT fk_accounts_family FOREIGN KEY (family_id) REFERENCES family (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 15. 核算清单项
CREATE TABLE shopping_account_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id INT UNSIGNED NOT NULL,
  ingredient_id INT UNSIGNED NULL,
  name VARCHAR(100) NOT NULL DEFAULT '',
  amount DECIMAL(10, 2) NULL,
  unit VARCHAR(10) NOT NULL DEFAULT '',
  category_id INT UNSIGNED NULL,
  price_fen INT UNSIGNED NOT NULL DEFAULT 0,
  note VARCHAR(300) NULL,
  sources JSON NULL,
  sort INT NOT NULL DEFAULT 0,
  KEY idx_account_items_account (account_id),
  CONSTRAINT fk_account_items_account FOREIGN KEY (account_id) REFERENCES shopping_accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_account_items_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients (id) ON DELETE SET NULL
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 16. 支出（确认核算后写入；统计页数据来源）
CREATE TABLE expenses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  family_id INT UNSIGNED NOT NULL,
  date DATE NOT NULL,
  amount_fen INT UNSIGNED NOT NULL DEFAULT 0,
  category_id INT UNSIGNED NULL,
  note VARCHAR(200) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_expenses_family_date (family_id, date),
  CONSTRAINT fk_expenses_family FOREIGN KEY (family_id) REFERENCES family (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 17. 冰箱（原库存）：支持字典外自由名称，category_id 为保存时自动归类结果
CREATE TABLE pantry_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  family_id INT UNSIGNED NOT NULL,
  ingredient_id INT UNSIGNED NULL,
  name VARCHAR(100) NOT NULL,
  category_id INT UNSIGNED NULL,
  amount INT UNSIGNED NOT NULL DEFAULT 0,
  unit VARCHAR(10) NOT NULL DEFAULT 'g',
  bought_at DATE NOT NULL,
  expire_at DATE NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_pantry_family (family_id),
  KEY idx_pantry_expire (expire_at),
  CONSTRAINT fk_pantry_family FOREIGN KEY (family_id) REFERENCES family (id) ON DELETE CASCADE,
  CONSTRAINT fk_pantry_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients (id) ON DELETE SET NULL
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;
