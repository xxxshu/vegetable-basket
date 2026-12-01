# 家庭菜篮子计划系统（vegetable-basket）

> 把「这周吃什么」变成「要买什么、花多少钱」——菜谱 → 一周计划 → 采购清单 → 预算统计。

一个**移动优先**的家庭做饭规划工具：1000+ 道菜谱按周排餐，自动生成采购清单，采购后录入实付金额，用图表看支出与结构，并提供一套**可解释的规则推荐**（不接大模型）。项目用于毕业设计演示与前端实习简历展示。

- 前端：Vue 3.5 + Vite + Vue Router + Pinia + Element Plus + ECharts + axios + Sass
- 后端（R9）：Node.js + Express + MySQL（最小全栈，认证用 Node 内置 `crypto`，无 TypeScript）
- 数据：HowToCook 菜谱文本 + cook 视频数据融合，共 **1010 道菜谱**，封面 100%、视频做法 987 道
- 阶段：S0–S10 + 重构 R0–R9 **全部完成**（2026-11-29）

## 在线演示

- 地址：<https://vegetable-basket-flax.vercel.app>
- 演示账号（登录页可一键填入）：

| 角色 | 账号 | 密码 | 说明 |
| --- | --- | --- | --- |
| 家庭用户 | `family` | `123456` | 菜谱 / 计划 / 采购 / 冰箱 / 统计 / 设置 |
| 管理员 | `admin` | `123456` | 菜谱管理 / 分类管理 / 食材字典（也可访问 `/stats`） |

> **说明**：线上链接是 **R8 静态 + Mock 版本**（2026-11-29 部署）。R9 已把源码切到真实 Express + MySQL 后端，但后端尚未部署到公网，因此 R9 版本**以本地运行演示**为准；线上旧链接仍可体验完整前端交互（数据为内存 Mock，刷新恢复种子）。手机（375px）访问会进入底部 Tab 布局。

## 项目截图

### 桌面端

| 菜谱库（1010 道） | 菜谱详情（底部抽屉） |
| --- | --- |
| ![菜谱库](screenshots/recipes.png) | ![菜谱详情](screenshots/recipe-detail.png) |

| 文图做法独立页 | 一周计划 |
| --- | --- |
| ![文图做法](screenshots/recipe-text.png) | ![一周计划](screenshots/plan.png) |

| 采购清单 | 冰箱 |
| --- | --- |
| ![采购清单](screenshots/shopping.png) | ![冰箱](screenshots/pantry.png) |

| 数据统计 | 智能配菜 |
| --- | --- |
| ![数据统计](screenshots/stats.png) | ![智能配菜](screenshots/recommend.png) |

| 管理端 · 菜谱管理 | 管理端 · 食材字典 |
| --- | --- |
| ![管理端菜谱](screenshots/admin.png) | ![管理端食材字典](screenshots/admin-ingredients.png) |

### 移动端（375px）

| 菜谱 | 一周计划 | 冰箱 | 我的 |
| --- | --- | --- | --- |
| ![移动端菜谱](screenshots/mobile-recipes.png) | ![移动端计划](screenshots/mobile-plan.png) | ![移动端冰箱](screenshots/mobile-pantry.png) | ![移动端我的](screenshots/mobile-my.png) |

## 核心功能

- **菜谱库**：1010 道菜谱卡片；关键词（防抖 300ms）/ 烹饪方式 / 菜品分类 / 难度 / 排序；「现有食材可做」Switch（读取冰箱主料）；点击卡片打开**底部抽屉**（食材、标签、文图/视频入口、加入本周计划）。
- **文图做法独立页**：抽屉里的「文图做法」跳独立页面，按 H2/H3 分节渲染步骤与配图（构建期解析，不引入运行时 Markdown 库）。
- **视频做法**：内置 B 站视频跳转，无视频的菜谱按钮置灰。
- **一周计划**：仅本周；过去日期显示但禁用；7×3 网格（手机为当天 3 餐卡片）；周预算可改并默认继承家庭设置；支持改份数 / 删除。
- **智能配菜（规则推荐）**：按冰箱命中 ×3 + 预算 ×2 + 营养缺口 ×2 + 难度 ×1 加权打分，输出 Top7 与可读理由；支持「一键填入」从今天起填充空着的午餐/晚餐（份数 2，不覆盖已排）。
- **采购清单**：进入页面按本周计划**自动生成**（计划指纹变化自动刷新，已确认清单锁定）；调味类「按需购买」、水类不采购、每行标注来源菜谱；支持预览确认、复制文本、导出 PDF；核算页录入实付金额、确认后写入一条支出。
- **冰箱**：7 个品类折叠面板（水果/蔬菜/肉禽/蛋奶/水产/主食/其他，调味不纳入）；「按分类 / 按临期」双视图（≤3 天优先食用）；手动添加支持自由名称，保存时自动归类（字典/别名 → 关键词兜底 → 其他）。
- **数据统计**：支出趋势（含家庭预算虚线）、品类占比（环形）、菜谱分布（柱状）3 张图；支持本周 / 近 4 周 / 近 8 周切换。
- **我的**：查看家庭成员、户主和个人邀请码，输入邀请码可申请加入其他家庭。周预算、忌口和常备调料仍在本页设置。
- **管理端**：菜谱管理、分类管理、食材字典和用户管理。管理员可以搜索、删除普通账号，户主删除后由最早加入的剩余成员继任。
- **通用能力**：动态路由 + 角色权限、401 并发去重并回登录页、统一响应与错误拦截、Express 路由 + 中间件 + MySQL 参数化 SQL/事务、手写 `deepClone`、ESLint flat + Prettier + husky/lint-staged。

## 技术栈

| 类别 | 技术 |
| --- | --- |
| 前端运行时 | Vue 3.5（`<script setup>`）、Vue Router 5、Pinia 4 + 持久化插件 |
| UI | Element Plus 2（按需自动导入）、Sass（scoped + 全局变量注入）、@element-plus/icons-vue |
| 图表 | ECharts 6（`echarts/core` 按需注册 + `useChart` / `ChartCard` 封装 + `ResizeObserver`） |
| 请求 | axios 1（`create` + 双拦截器 + 401 并发去重），开发期 Vite 代理 `/api` → 3000 |
| 后端 | Node.js 24 + Express 5 + MySQL（mysql2 连接池 / 参数化 SQL / 事务） |
| 认证 | scrypt 密码哈希 + HMAC-SHA256 token（Node 内置 `crypto`，7 天过期） |
| 构建期数据脚本 | Node 24 内置 `fs`/`path`/`url`/`fetch`，**零新增依赖**，产物提交仓库 |
| 工程 | Vite 8、ESLint 10（flat）+ oxlint + Prettier 3、husky + lint-staged |
| 部署 | 前端 Vercel 静态托管（`vercel.json` SPA rewrite）；后端本地运行（MySQL + `pnpm server`） |

> 没有 TypeScript、没有单元测试框架：接口由 Express 提供、数据存 MySQL，便于本地完整演示与答辩讲解。

## 快速开始

环境要求：Node `^22.18.0 || >=24.12.0`、`pnpm`、**MySQL 8/9**（本地默认 3306）。

```sh
# 1. 安装依赖（会触发 husky prepare）
pnpm install

# 2. 配置后端环境变量（复制模板后填入本机 MySQL 密码）
#    server/.env 已被 .gitignore 排除，不会提交
cp server/.env.example server/.env
#    编辑 server/.env：DB_USER / DB_PASSWORD / DB_NAME，TOKEN_SECRET 换成长随机串

# 3. 首次运行建库与导入种子数据（1010 菜谱 / 710 食材 / 演示账号等）
pnpm db:reset

# 4. 启动后端（默认 http://127.0.0.1:3000，健康检查 /api/health）
pnpm server

# 5. 另开一个终端启动前端（http://localhost:5173，/api 由 Vite 代理到 3000）
pnpm dev

# 6. 代码检查与格式化
pnpm lint
pnpm format

# 7. 生产构建 + 本地预览（预览也需要后端在 3000 运行，否则接口 404）
pnpm build
pnpm preview
```

已有数据库时，先停止后端并备份。R9b 库先运行 `pnpm db:migrate:v21`，再运行 `pnpm db:migrate:v22`。已升级到 V2-1 的库直接运行 `pnpm db:migrate:v22`。原演示账号 `family` 仍是演示家庭的户主。

**演示流程**：用 `family / 123456` 登录 → 菜谱库挑菜加入计划 → 智能配菜 / 一键填入 → 采购清单自动生成并确认 → 核算录入实付并确认（统计页支出 +1 条）。管理端用 `admin / 123456` 登录。

也可以在登录页点击「注册新账号」。注册成功后以户主身份进入自己的家庭，计划、冰箱、采购和家庭设置独立保存。

**后端说明**：

- `server/` 是唯一的接口来源，前端已删除 Mock（R9b）；开发期由 Vite 代理转发 `/api`，生产期要求后端与静态站同域或配置网关。
- 业务接口共 **49 个**，另有 `/api/health` 健康检查。接口统一响应 `{ code: 0, message: 'ok', data }`。业务校验失败返回 HTTP 200 + `code != 0`，未登录 401、无权限 403、不存在 404。
- 种子数据可重复导入：`pnpm db:reset`（重建库）或 `pnpm db:seed`（仅清表重导）；刷新数据库后回到初始演示状态。
- 演示数据含 2 个账号、一个单人家庭（周预算 ¥400、常备调料 27 项）、近 7 周历史支出、上周计划 6 项和冰箱 13 条。

> 数据构建脚本 `pnpm catalog:build` 仅在需要重新生成数据时使用，依赖本机外部数据源（HowToCook / cook，不在仓库内）；日常开发无需执行。构建产物在 `server/db/data/`，供 `pnpm db:seed` 导入。

## 后端结构（`server/`）

```text
server/
├─ index.js              # Express 入口：CORS / JSON / 路由 / 404 / 错误中间件 / 健康检查
├─ config.js             # 环境变量（端口、MySQL、token 密钥、CORS 白名单）
├─ .env.example          # 环境变量模板（server/.env 不入库）
├─ db/
│  ├─ pool.js            # mysql2 连接池 + withTransaction 事务封装
│  ├─ schema.sql         # 17 张表（用户/家庭/分类/食材/菜谱/计划/采购/核算/支出/冰箱）
│  ├─ migrate-v21.mjs    # 将现有 R9b 数据库升级到 V2-1
│  ├─ migrate-v22.mjs    # 为 V2-1 的家庭账号补充邀请码和加入时间
│  ├─ reset.mjs          # pnpm db:reset：DROP → CREATE → schema → seed
│  ├─ seed.mjs           # 从 db/data 构建产物导入全量种子数据
│  └─ data/              # 菜谱 catalog / 食材 / 分类 / 演示账号 JSON（R0 产物，已提交）
├─ middleware/           # auth（Bearer token / 管理员）、response、error
├─ routes/               # auth / recipes / dict / plans / family / users / pantry / shopping / stats / recommend / expenses
└─ utils/                # password、token、errors、mappers、recipeSql、business（公共数据访问）
```

- **表关系**：`recipes` ← `recipe_ingredients` / `recipe_steps` / `recipe_sections`；`meal_plans` → `meal_plan_items`；`shopping_lists` → `shopping_items`；`shopping_accounts` → `shopping_account_items` → 确认后写 `expenses`；`pantry_items` 独立。导入菜谱 id 段 10001+，管理端新建 1–10000。
- **核心算法复用**：采购聚合 `src/utils/aggregate.js`、智能推荐 `src/utils/recommend.js` 是前后端共用的纯函数（后端 `server/routes/shopping.js`、`recommend.js` 直接 import），保证「页面展示」与「接口结果」同一口径。
- **只读数据**：导入菜谱（`source != 'local'`）与构建期生成食材（`source = 'generated'`）在管理端只读，接口层统一返回 403。

## 页面与路由

| 路由 | 角色 | 说明 |
| --- | --- | --- |
| `/login` | 公开 | 登录和注册（用户名 5–12 位、密码 6–18 位，支持 `?redirect=` 回跳） |
| `/recipes` | 家庭 / 管理员 | 菜谱库（卡片 + 筛选 + 现有食材可做 + 抽屉） |
| `/recipes/:id/text` | 家庭 / 管理员 | 文图做法独立页 |
| `/plan` | 家庭 | 一周计划（仅本周、周预算、智能配菜、一键填入） |
| `/shopping` | 家庭 | 采购清单 / 核算清单双 Tab |
| `/pantry` | 家庭 | 冰箱（7 个分类折叠面板 + 临期双视图） |
| `/stats` | 家庭 / 管理员 | 家庭查看本家庭统计，管理员查看平台上架菜谱分布 |
| `/settings` | 家庭 | 我的（邀请码、家庭成员和设置） |
| `/admin/recipes`、`/admin/recipes/edit/:id?` | 管理员 | 菜谱管理 / 新增编辑（导入菜谱只读） |
| `/admin/categories`、`/admin/ingredients` | 管理员 | 分类管理 / 食材字典管理 |
| `/admin/users` | 管理员 | 普通用户查询 / 删除 |

- **手机（≤768px）**：底部 Tab「菜谱 / 计划 / 采购 / 冰箱 / 我的」，顶部导航隐藏；「我的」进入家庭设置页。
- **桌面（≥769px）**：顶部导航「菜谱 / 一周计划 / 采购清单 / 冰箱 / 数据统计 / 我的」+ 右上角用户下拉（退出登录）。
- 路由采用**动态注册**：登录后按 `meta.roles` 过滤再 `addRoute`，未注册地址在路由层不存在；404 兜底最后注册。

## 采购清单聚合引擎（`src/utils/aggregate.js`）

纯函数 `aggregateShoppingList(input)` 一次性完成清单计算，不依赖 Vue 或接口，**前端与后端共用同一份实现**（后端生成清单时直接 import，口径不会漂移）：

1. **收集**：遍历本周计划项 → 菜谱食材 ×（份数 / 菜谱默认份数），四舍五入为整数；
2. **归一**：名称/别名反查标准食材（西红柿 → 番茄）；
3. **排除水类**：自来水 / 清水 / 开水 / 热水等一律不进入采购清单；
4. **调味按需**：调味类（品类 id=6）不识别菜谱份量，归入「调味」分组并显示「按需购买」；
5. **合并换算**：可换算单位（g/kg、ml/L）归一到最小单位并累加；计数单位（个/根/把/片…）按食材所属品类单独成行；
6. **过滤**：常备调料、忌口食材直接排除（名称/别名归一后匹配）；
7. **分组 + 来源**：按食材品类分组、组内数量降序；每一行记录来源菜谱 `sources`，清单展示「来源：××菜」；
8. **计价**：数量 × 均价，全程整数克/毫升 + 整数分，避免浮点误差（无用量/不可换算项不参与计价）。

> 库存（冰箱）不参与采购抵扣——这是 R5 验收时用户明确要求移除的旧逻辑；冰箱只用于「现有食材可做」筛选与智能配菜打分。

## 智能配菜规则（可解释，不接大模型）

打分公式（`src/utils/recommend.js`，前端展示与后端接口共用，权重集中在 `WEIGHTS` 常量）：

```
score = 3 × 冰箱命中食材数
      + 2 × 预算匹配度
      + 2 × 营养匹配度
      + 1 × 难度匹配度
忌口命中 → 一票否决（直接排除）
```

- **冰箱命中**：菜谱任意食材在冰箱中（数量 > 0）记 1 次命中，按食材 id 去重；自由名称条目无 `ingredientId`，不参与命中判断。
- **预算匹配**：以「周预算 ÷ 21 餐」为每餐基准，每份成本越低分越高（成本为 0 → 1 分；等于每餐预算 → 0.5 分；达到每餐预算 2 倍 → 0 分）。
- **营养匹配**：只对「建议摄入下限」的三个指标（蛋白质 / 碳水 / 膳食纤维）计算本周日均缺口；脂肪、钠属于上限指标，不参与加分，避免推荐重油重盐。
- **难度匹配**：工作日偏好简单菜（简单 1 / 普通 0.67 / 困难 0.33），周末给中性分。
- **推荐理由**：按「冰箱命中 → 营养缺口 → 预算 → 工作日难度」优先级生成 1–2 条可读理由，例如「可用掉冰箱里的番茄、鸡蛋」「本周蛋白质摄入偏少，这道菜每份含 14g」。
- **一键填入**：从今天起把空着的午餐/晚餐按推荐顺序填入（份数默认 2，不覆盖已排、跳过本周已排菜）。

## 响应式与移动端

- 断点写在 `src/styles/variables.scss`：`$bp-mobile: 768px`、`$bp-tablet: 1024px`，桌面优先 + `max-width` 覆盖。
- 自建 `BottomTabBar`（不引第二个 UI 库）：5 个入口、路由高亮、`env(safe-area-inset-bottom)` 适配 iOS 安全区。
- 底部抽屉交互：菜谱详情 / 智能配菜 / 选菜抽屉统一 `el-drawer direction="btt"`，手机全宽、桌面限宽居中。
- 家庭端逐页移动优先（菜谱 2 列卡片、计划当天 3 餐、采购单列、冰箱单列折叠面板、设置 label 在上）；管理端按要求保持桌面表格布局。

## 数据说明

| 项目 | 数量 | 说明 |
| --- | --- | --- |
| 菜谱目录 | **1010 道** | HowToCook 374 篇正文 + cook 887 条视频数据的并集，剔除重复与无内容条目后按 id 去重；另移除 9 条既无封面也无视频的菜谱（`scripts/data/recipe-exclusions.json`） |
| 封面 | **1010 / 1010** | B 站视频封面优先（960px WebP），其余为 HowToCook 配图压缩封面 |
| 视频做法 | **987 道** | B 站 BV 号，点击「视频做法」新窗口打开 |
| 文图做法 | **365 道** | HowToCook 原始 Markdown 在构建期解析为结构化分节，后端按 `recipe_sections` 表返回 |
| 食材字典 | **710 条** | 人工种子 90 + 构建期从菜谱解析生成 620，按 8 个品类拆分 JSON（蔬菜/肉禽/水产/蛋奶/主食/调味/水果/其他），入库为 `ingredients` 表 |
| 图片资源 | **1153 个文件 / 约 76MB** | `public/images/recipes/`，B 站封面 + HowToCook 压缩封面，仓库内提交以便离线演示 |

**数据来源与许可**：

- 菜谱正文参考 [HowToCook](https://github.com/Anduin2017/HowToCook)（**Unlicense / 公有领域**），仅用于学习与演示；
- 视频与视频封面来自 cook 开源数据（**MIT**）及 B 站公开内容，版权归原作者所有，仅用于非商业的学习演示；如相关权利方认为不合适，请联系删除；
- 构建脚本 `scripts/build-catalog.mjs` + `scripts/lib/*` 负责解析 Markdown/CSV、结构化用量、生成食材字典与 B 站封面映射；脚本读取本机外部数据源，产物已提交仓库（`server/db/data/`）。

## 接口契约（真实后端，共 49 个业务接口）

统一响应：`{ code: 0, message: 'ok', data }`；分页：`{ list, total, page, pageSize }`；业务校验失败 HTTP 200 + code 400（前端统一提示）；`401` 未登录 / `403` 无权限 / `404` 不存在 / `500` 服务端。请求头带 `Authorization: Bearer <token>`。

| 模块 | 接口（部分示例） | 数量 |
| --- | --- | --- |
| 认证 | `POST /auth/register`、`POST /auth/login`、`GET /auth/me` | 3 |
| 菜谱 | `GET /recipes`、`GET /recipes/:id`、`POST/PUT/DELETE /recipes`、`PUT /recipes/:id/status` | 6 |
| 字典 | `/categories`、`/ingredients` 的查询 + 管理端 CRUD（GET 传 `page` 返回分页对象） | 8 |
| 一周计划 | `GET /plans`、`/plans/items` 增改删、`PUT /plans/budget` | 5 |
| 采购 / 核算 | `/shopping`、`/shopping/generate`、`/shopping/account`、确认清单/核算等 | 12 |
| 冰箱 | `GET /pantry`（数组）、增 / 改 / 删 | 4 |
| 家庭设置 | `GET /family`、`PUT /family` | 2 |
| 家庭协作 | `GET /family/members`、`POST /family/join` | 2 |
| 用户管理 | `GET /admin/users`、`DELETE /admin/users/:id` | 2 |
| 统计 | `/stats/expense-trend`、`/stats/category-share`、`/stats/recipe-distribution` | 3 |
| 智能配菜 | `POST /ai/recommend` | 1 |
| 支出 | `GET /expenses` | 1 |

注册提交 `username`、`password` 和 `confirmPassword`。注册和登录返回 `{ token, userInfo }`，`userInfo` 含 `familyId` 与 `isFamilyOwner`。家庭接口通过当前账号的数据库记录确定归属，其他家庭的资源 ID 返回 404。

关键约定：金额一律用「分」（整数）；用量一律整数最小单位（g / ml / 个）；周日期 `YYYY-MM-DD`，一周从周一开始；SQL 全部参数化，写操作使用事务。

## 构建体积（本地 `pnpm build` 实测，2026-11-29）

| 产物 | 体积 | gzip | 说明 |
| --- | --- | --- | --- |
| 首屏入口 `index-*.js` | 134.66 kB | 50.66 kB | Vue + Router + Pinia + 路由与请求层（Mock 与菜谱数据已移除） |
| 首屏其余公共 chunk `index.es-*.js` | 147.87 kB | 47.39 kB | Element Plus 按需组件等公共依赖 |
| 统计页 chunk `stats-*.js` | 547.85 kB | 184.72 kB | ECharts 按需注册，仅进入统计页时加载 |
| `html2canvas` | 194.74 kB | 45.43 kB | 导出采购清单 PDF 时才动态加载 |
| `jspdf` | 390.32 kB | 125.91 kB | 同上 |
| CSS 合计 | 约 259 kB | — | 按路由拆分 |
| `dist/` 总体积 | 约 78.4 MB / 1252 文件 | — | 主要是 `public/images/` 的菜谱封面等静态资源（约 76MB） |

> 相比 R8（Mock 版）首屏入口约 874 kB：删除 Mock 与构建期菜谱详情导入后，入口降到约 135 kB，菜谱详情不再打包 2.46 MB 分块（改由后端接口按需返回）。

## 部署

- 前端为 SPA，`vercel.json` 已配置所有路径 rewrite 到 `/index.html`；构建命令 `pnpm build`，产物目录 `dist/`。
- **R9 起前端依赖真实后端**：生产环境 `/api` 需要与静态站同域的后端服务（或网关转发）。当前**尚未部署后端**，所以**不要直接重新部署静态前端**（会登录失败）；线上链接继续保留 R8 Mock 版本。
- 本地验证构建产物时，启动已初始化数据库的后端，再执行 `pnpm build && pnpm preview`。打开 <http://localhost:4173>，`preview` 会继承 `server.proxy` 并把 `/api` 转发到 3000。
- 内部文档（AGENTS / docs / stage / memory / handover / putOff / screenshots / `server/.env`）通过 `.vercelignore` 排除，不会上传到 Vercel 构建环境。

## 目录结构

```text
vegetable-basket/
├─ src/
│  ├─ api/            # 接口层：auth / recipe / dict / plan / shopping / pantry / family / stats / recommend / expense
│  ├─ components/     # 公共组件：AppMenu、PageContainer、ProTable、SearchForm、RecipeCard、RecipeDetailDrawer、ChartCard、RecommendDrawer、BottomTabBar…
│  ├─ composables/    # useTable、useDebounce、useChart、useLogout
│  ├─ layouts/        # FamilyLayout（顶部导航 + 底部 Tab）、AdminLayout（侧栏 + 面包屑）
│  ├─ router/         # 路由表（动态注册）、守卫
│  ├─ stores/         # Pinia：user（持久化）、shopping
│  ├─ styles/         # 全局变量（断点 / 主题 / 间距）与 reset
│  ├─ utils/          # request、aggregate、recommend、unit、date、foodCategory、deepClone、echarts、permission…
│  └─ views/          # 登录、家庭端、管理端页面
├─ server/            # 最小后端（Express + MySQL）：入口、配置、db、middleware、routes、utils
│  └─ db/data/        # 菜谱/食材/分类/账号构建产物（供 seed 导入）
├─ public/images/     # 菜谱封面等静态图片
├─ scripts/           # 构建期数据融合脚本（Node 内置模块，零依赖）
├─ screenshots/       # README 功能截图
├─ docs/              # 产品/技术设计文档（内部维护，不提交公开仓库）
└─ stage/             # 阶段交付记录（内部维护，不提交公开仓库）
```

## 重构进度

S0–S10 完成「能演示」的桌面优先版本后，R0–R9 做了移动优先重构与全栈接入：

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| R0 | 数据底座：HowToCook + cook 融合、图片本地化、校验报告 | ✅ |
| R1 | 数据接入与回归：Mock 切融合目录、分类与字典扩展 | ✅ |
| R2 | 移动端骨架：断点、底部 Tab、布局响应式 | ✅ |
| R3 | 菜谱页重写：卡片 + 底部抽屉、文图独立页、删工作台/收藏 | ✅ |
| R4 | 一周计划：仅本周、周预算、智能配菜 + 一键填入 | ✅ |
| R5 | 采购清单：自动生成、调味按需、来源备注、移除库存抵扣 | ✅ |
| R6 | 冰箱：7 分类折叠面板、临期双视图、自由名称自动归类 | ✅ |
| R7 | 统计/设置/管理端收口：3 图、移动端设置、导入数据只读、死代码清理 | ✅ |
| R8 | 收尾：全量自测、构建/预览、README/截图、部署 | ✅（2026-11-29 已部署） |
| R9a | 后端基础设施：Express/MySQL 骨架、17 张表、种子、认证、菜谱/字典/管理端 CRUD | ✅ |
| R9b | 后端业务接口 + 前端切真实接口：计划/冰箱/设置/采购/核算/支出/统计/推荐，删除 Mock，全链路联调 | ✅ |

## 已知限制

- 后端只在本地运行，未部署公网：线上 Vercel 链接仍是 R8 静态 + Mock 版本；本地演示需同时启动 MySQL 与 `pnpm server`。
- 演示数据来自第三方（HowToCook / cook / B 站），仅用于学习与演示，版权归原作者；请勿用于商业用途。
- 管理端不做手机适配（按要求保持桌面表格布局）。
- 智能配菜为**规则算法**，不是大模型推荐；权重与口径见上文。
- 分类改名不会追溯历史采购清单里的分类快照；食材单价 / 基准单位调整只影响之后生成的清单。
- 项目没有文件上传服务：管理端封面以 dataURL 存进数据库。
- 数据构建脚本依赖本机外部数据源（HowToCook / cook），普通运行项目不需要执行。

## 数据与许可

- 项目代码用于个人毕业设计与简历展示。
- 菜谱正文数据 [HowToCook](https://github.com/Anduin2017/HowToCook)（Unlicense）；视频数据 cook（MIT）；视频封面来自 B 站公开内容，版权归原作者所有。
- 如相关权利方对数据/图片使用有异议，请联系删除。
