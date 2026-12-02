# 家庭菜篮子计划系统（vegetable-basket）

> 和家人一起排餐。按计划采购并把食材收入冰箱，做完菜后确认实际用量，更新库存。

一个**移动优先**的家庭做饭规划工具。成员用邀请码加入同一家庭，共享计划、采购清单、冰箱和家庭动态。项目用于毕业设计演示与前端实习简历展示。

- 前端：Vue 3.5 + Vite + Vue Router + Pinia + Element Plus + ECharts + axios + Sass
- 后端（R9）：Node.js + Express + MySQL（最小全栈，认证用 Node 内置 `crypto`，无 TypeScript）
- 数据：HowToCook 菜谱文本 + cook 视频数据融合，共 **1010 道菜谱**，封面 100%、视频做法 987 道
- 当前版本：第二轮重构，使用真实 Express + MySQL 接口，按下方步骤在本地演示。

## 在线演示

[第一轮 R8 静态演示](https://vegetable-basket-flax.vercel.app) 使用 Mock 数据。第二轮的家庭协作、采购入库和做菜扣库存可通过下方的本地启动步骤体验。

## 项目截图

截图来自第二轮本地生产预览，使用独立 MySQL 验收库和测试账号。

### 手机（390 px）

| 当前计划 | 完成采购 | 确认做菜用量 | 家庭成员与动态 |
| --- | --- | --- | --- |
| ![当前计划](screenshots/mobile-plan.png) | ![完成采购](screenshots/mobile-shopping-complete.png) | ![确认做菜用量](screenshots/mobile-cooking.png) | ![我的](screenshots/mobile-my.png) |

| 菜谱 | 采购清单 | 冰箱 |
| --- | --- | --- |
| ![移动端菜谱](screenshots/mobile-recipes.png) | ![移动端采购](screenshots/mobile-shopping.png) | ![移动端冰箱](screenshots/mobile-pantry.png) |

### 桌面（1440 px）

| 菜谱 | 本周计划与两张汇总图 |
| --- | --- |
| ![菜谱](screenshots/recipes.png) | ![本周计划](screenshots/plan.png) |

| 菜谱详情 | 文图做法 | 智能配菜 |
| --- | --- | --- |
| ![菜谱详情](screenshots/recipe-detail.png) | ![文图做法](screenshots/recipe-text.png) | ![智能配菜](screenshots/recommend.png) |

| 采购清单 | 冰箱 |
| --- | --- |
| ![采购清单](screenshots/shopping.png) | ![冰箱](screenshots/pantry.png) |

| 菜谱管理 | 食材字典 | 用户管理 |
| --- | --- | --- |
| ![菜谱管理](screenshots/admin.png) | ![食材字典](screenshots/admin-ingredients.png) | ![用户管理](screenshots/admin-users.png) |

## 核心功能

- **菜谱库**：1010 道菜谱卡片；关键词（防抖 300ms）/ 烹饪方式 / 菜品分类 / 难度 / 排序；「现有食材可做」Switch（读取冰箱主料）；点击卡片打开**底部抽屉**，查看用料、文图或视频做法。忌口命中的菜谱排在结果末尾，用户可以加入计划或发送一次「想吃」通知。
- **文图做法独立页**：抽屉里的「文图做法」跳独立页面，按 H2/H3 分节渲染步骤与配图（构建期解析，不引入运行时 Markdown 库）。
- **视频做法**：内置 B 站视频跳转，无视频的菜谱按钮置灰。
- **计划**：默认进入「当前计划」，按北京时间定位今天的餐次，可切换三餐、查看做法、确认主要食材用量并记为已做。「一周计划」仅显示今天至周日，同格同菜合并份数（上限 10 份）；本周汇总仍覆盖周一至周日。
- **智能配菜**：避开家庭忌口，按未过期库存的命中种数优先，同等命中时工作日偏好简单菜。「一键填入」按家庭实际人数填充今天起空着的午餐和晚餐。
- **采购清单**：首次用北京时间今天至周日的未做份数生成。此后保留手改与勾选，只在确认后按计划重建；选中项可仅清除或加入冰箱后清除。无计划也能手动添加，保留复制和 PDF 导出。
- **冰箱**：7 个品类折叠面板和「按临期」视图，单独呈现日期未设置的批次。点击整行编辑；添加时可选冷藏、冷冻或常温，包装日期优先。已审核食材提供 FoodKeeper 存放参考，未匹配不推算日期。
- **我的**：查看家庭成员、户主、个人邀请码与最近 20 条动态。家庭动态在页面前台时自动更新，可为当前账号清空。忌口和常备调料在修改后自动保存。
- **管理端**：菜谱管理、食材字典和用户管理。分类字典只读；管理员可搜索、删除普通账号，户主删除后由最早加入的剩余成员继任。
- **通用能力**：动态路由 + 角色权限、401 并发去重并回登录页、统一响应与错误拦截、Express 路由 + 中间件 + MySQL 参数化 SQL/事务、ESLint flat + Prettier + husky/lint-staged。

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

# 3. 首次运行建库与导入种子数据（db:reset 会删除并重建 DB_NAME 指定的库）
pnpm db:reset

# 4. 启动后端（默认 http://127.0.0.1:3000，健康检查 /api/health）
pnpm server

# 5. 另开一个终端启动前端（http://localhost:5173，/api 由 Vite 代理到 3000）
pnpm dev

# 6. 代码检查与格式化
pnpm lint
pnpm format

# 7. 生产构建 + 本地预览（预览默认将 /api 转发到 3000）
pnpm build
pnpm preview
```

已有数据库时，先停止后端并备份。R9b 库从 `pnpm db:migrate:v21` 起顺序执行至 `pnpm db:migrate:v26`，已升级的库只运行尚未执行的迁移。V2-6 会合并历史同格同菜并原样保留份数；重复记录合计超出 10 份时迁移会停止，需先核对原记录。不要用 `db:reset` 或 `db:seed` 代替迁移。

已有库升到 V2-6 后，执行 `pnpm db:migrate:v28` 增加个人动态清空位置，再启动新版后端。原有动态继续保留。

V2-7 沿用 V2-6 的表结构。旧采购清单和手改保留，页面只提示确认重建；完成采购清空明细后仍保留本周清单记录。

### 本地演示顺序

种子库账号为家用 `family`、管理员 `admin`，密码均为 `123456`。家庭协作和账号删除可使用两个新注册的账号演示。

1. 用两个浏览器会话注册 A 和 B。在 A 的「我的」复制邀请码，让 B 在自己的「我的」确认加入。被离开的单人家庭数据会清理，目标家庭数据保留。
2. A 在菜谱详情发送「想吃」通知并加入今天的计划。B 在「我的」查看动态，再去采购页勾选食材。「加入食材并清除」后，A 可在冰箱查看入库批次。
3. 从「计划 → 当前计划」选对应餐次，点「记为已做」并填实际用量。再到「一周计划」对照本周主要食材种数和各烹饪方式的计划份数。
4. 在管理员的「用户管理」删除验收用的 A 后，B 在「我的」刷新可看到自己成为户主，原家庭的共享数据继续可见。

**后端说明**：

- `server/` 是唯一的接口来源，前端已删除 Mock（R9b）；开发期由 Vite 代理转发 `/api`，生产期要求后端与静态站同域或配置网关。
- 另有 `/api/health` 健康检查。接口统一响应 `{ code: 0, message: 'ok', data }`。业务校验失败返回 HTTP 200 + `code != 0`，未登录 401、无权限 403、不存在 404。
- 种子数据可重复导入：`pnpm db:reset`（重建库）或 `pnpm db:seed`（仅清表重导）；刷新数据库后回到初始演示状态。
- 演示数据含 2 个账号、一个单人家庭（常备调料 27 项）、上周计划 6 项和冰箱 13 条。
- `pnpm foodkeeper:build` 使用本地归档的用户提供 FoodKeeper v128 JSON 与人工审核映射。原件不纳入版本库；已有构建产物可直接启动。覆盖统计及来源见构建报告，运行时不请求外站。存放参考不是安全保证，包装标注优先。

> 数据构建脚本 `pnpm catalog:build` 仅在需要重新生成数据时使用，依赖本机外部数据源（HowToCook / cook，不在仓库内）；日常开发无需执行。构建产物在 `server/db/data/`，供 `pnpm db:seed` 导入。

## 后端结构（`server/`）

```text
server/
├─ index.js              # Express 入口：CORS / JSON / 路由 / 404 / 错误中间件 / 健康检查
├─ config.js             # 环境变量（端口、MySQL、token 密钥、CORS 白名单）
├─ .env.example          # 环境变量模板（server/.env 不入库）
├─ db/
│  ├─ pool.js            # mysql2 连接池 + withTransaction 事务封装
│  ├─ schema.sql         # 用户、家庭、动态、分类、食材、菜谱、计划、采购和冰箱
│  ├─ migrate-v21.mjs    # 将现有 R9b 数据库升级到 V2-1
│  ├─ migrate-v22.mjs    # 为 V2-1 的家庭账号补充邀请码和加入时间
│  ├─ migrate-v23.mjs    # 现有库增量迁移到 V2-3
│  ├─ migrate-v24.mjs    # 新增冰箱批次存放与日期字段
│  ├─ migrate-v25.mjs    # 新增家庭动态表
│  ├─ migrate-v26.mjs    # 合并历史同格同菜并增加已做份数及版本字段
│  ├─ migrate-v28.mjs    # 增加个人动态清空位置
│  ├─ reset.mjs          # pnpm db:reset：DROP → CREATE → schema → seed
│  ├─ seed.mjs           # 从 db/data 构建产物导入全量种子数据
│  └─ data/              # 菜谱 catalog / 食材 / 分类 / 演示账号 JSON（R0 产物，已提交）
├─ middleware/           # auth（Bearer token / 管理员）、response、error
├─ routes/               # auth / recipes / dict / plans / family / users / pantry / shopping / stats / recommend
└─ utils/                # password、token、errors、mappers、recipeSql、business（公共数据访问）
```

- **表关系**：`recipes` ← `recipe_ingredients` / `recipe_steps` / `recipe_sections`；`meal_plans` → `meal_plan_items`；`shopping_lists` → `shopping_items`。冰箱、采购和计划记录按家庭隔离。导入菜谱 id 段 10001+，管理端新建 1–10000。
- **核心算法复用**：采购聚合 `src/utils/aggregate.js`、智能推荐 `src/utils/recommend.js` 是前后端共用的纯函数（后端 `server/routes/shopping.js`、`recommend.js` 直接 import），保证「页面展示」与「接口结果」同一口径。
- **只读数据**：导入菜谱（`source != 'local'`）与构建期生成食材（`source = 'generated'`）在管理端只读，接口层统一返回 403。

## 页面与路由

| 路由 | 角色 | 说明 |
| --- | --- | --- |
| `/login` | 公开 | 登录和注册（用户名 5–12 位、密码 6–18 位，支持 `?redirect=` 回跳） |
| `/recipes` | 家庭 / 管理员 | 菜谱库（卡片 + 筛选 + 现有食材可做 + 抽屉） |
| `/recipes/:id/text` | 家庭 / 管理员 | 文图做法独立页 |
| `/plan`、`/plan/current` | 家庭 | 当前计划、做法、确认食材用量并记为已做 |
| `/plan/week` | 家庭 | 一周计划、本周汇总、智能配菜、一键填入 |
| `/shopping` | 家庭 | 勾选、编辑、完成采购及导出 |
| `/pantry` | 家庭 | 冰箱（7 个分类折叠面板 + 临期双视图） |
| `/settings` | 家庭 | 我的（邀请码、家庭成员、家庭动态和设置） |
| `/admin/recipes`、`/admin/recipes/edit/:id?` | 管理员 | 菜谱管理 / 新增编辑（导入菜谱只读） |
| `/admin/ingredients` | 管理员 | 食材字典管理 |
| `/admin/users` | 管理员 | 普通用户查询 / 删除 |

- **手机（≤768px）**：底部 Tab「菜谱 / 计划 / 采购 / 冰箱 / 我的」，顶部导航隐藏；「我的」进入家庭设置页。
- **桌面（≥769px）**：顶部导航「菜谱 / 计划 / 采购清单 / 冰箱 / 我的」+ 右上角用户下拉。
- 登录页与 404 兜底在启动时注册。首次进入受保护页面时，守卫核实登录态，按 `meta.roles` 注册业务路由，再重新匹配原地址。

## 采购清单聚合引擎（`src/utils/aggregate.js`）

纯函数 `aggregateShoppingList(input)` 一次性完成清单计算，不依赖 Vue 或接口，**前端与后端共用同一份实现**（后端生成清单时直接 import，口径不会漂移）：

1. **收集**：遍历本周计划项 → 菜谱食材 ×（份数 / 菜谱默认份数），四舍五入为整数；
2. **归一**：名称/别名反查标准食材（西红柿 → 番茄）；
3. **排除水类**：自来水 / 清水 / 开水 / 热水等一律不进入采购清单；
4. **调味按需**：调味类（品类 id=6）不识别菜谱份量，归入「调味」分组并显示「按需购买」；
5. **合并换算**：可换算单位（g/kg、ml/L）归一到最小单位并累加；计数单位（个/根/把/片…）按食材所属品类单独成行；
6. **过滤**：排除常备调料；已安排菜谱的忌口食材仍保留在清单里；
7. **分组 + 来源**：按食材品类分组、组内数量降序；每一行记录来源菜谱 `sources`，清单展示「来源：××菜」；

> 采购数量来自计划中的未做份数。冰箱库存用于「现有食材可做」筛选、智能配菜和做菜后的实际扣减。

## 智能配菜规则（可解释，不接大模型）

`src/utils/recommend.js` 先排除忌口命中的菜谱，再按可用库存命中数排序。同一食材多批只计一次；低于今天或数量为零的库存不参与。命中数相同时，工作日优先较简单的菜，最后按 ID 稳定排序。理由仅展示实际命中的库存或工作日简单易做。

「一键填入」跳过排过的菜，不覆盖已有餐次，按家庭实际人数填份数。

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
| 图片资源 | **945 个文件 / 约 65.2 MB** | `public/images/recipes/`，B 站封面 + HowToCook 压缩封面，仓库内提交以便离线演示 |

**数据来源与许可**：

- 菜谱正文参考 [HowToCook](https://github.com/Anduin2017/HowToCook)（**Unlicense / 公有领域**），仅用于学习与演示；
- 视频与视频封面来自 cook 开源数据（**MIT**）及 B 站公开内容，版权归原作者所有，仅用于非商业的学习演示；如相关权利方认为不合适，请联系删除；
- 构建脚本 `scripts/build-catalog.mjs` + `scripts/lib/*` 负责解析 Markdown/CSV、结构化用量、生成食材字典与 B 站封面映射；脚本读取本机外部数据源，产物已提交仓库（`server/db/data/`）。

## 接口契约（真实后端）

以下路径均以 `/api` 为前缀。受保护的接口使用 `Authorization: Bearer <token>`。成功响应为 `{ code: 0, message: 'ok', data }`，分页结果为 `{ list, total, page, pageSize }`。业务校验失败使用 HTTP 200 + `code: 400`，未认证、禁止访问、找不到资源和服务端异常分别使用 HTTP 401、403、404、500。

| 模块 | 方法与路径 | 主要行为 |
| --- | --- | --- |
| 健康检查 | `GET /health` | 检查服务和数据库连接 |
| 认证 | `POST /auth/register、POST /auth/login`、`GET /auth/me` | 注册时创建独立家庭。注册与登录返回 `{ token, userInfo }`。家庭归属以数据库中账号的当前记录为准 |
| 菜谱 | `GET /recipes`、`GET /recipes/:id`、`POST /recipes/:id/want-to-eat` | 列表筛选和忌口排序、详情、同一人对同一道菜发送一次想吃通知 |
| 菜谱管理 | `POST /recipes`、`PUT / DELETE /recipes/:id`、`PUT /recipes/:id/status` | 管理员新增、编辑、删除或上下架自建菜谱。导入菜谱只读 |
| 字典 | `GET /categories、GET /ingredients`、`POST /ingredients`、`PUT / DELETE /ingredients/:id` | 分类只读。管理员管理手工食材字典 |
| 家庭 | `GET / PUT /family`、`GET /family/members、GET /family/activities`、`POST /family/join` | `members` 读取个人邀请码及成员。加入需传 `{ inviteCode, confirm: true }`。动态返回该账号清空之后最近 20 条。`DELETE /family/activities` 仅清空当前账号所见的动态 |
| 用户管理 | `GET /admin/users`、`DELETE /admin/users/:id` | 管理员查询普通账号和删除。删户主后最早加入的剩余成员继任 |
| 计划 | `GET /plans`、`POST /plans/items`、`PUT / DELETE /plans/items/:id` | `weekStart` 以北京时间周一为起点。同日同餐同菜合并，合计最多 10 份 |
| 做菜 | `GET / POST /plans/items/:id/cooking` | GET 返回 `{ version, pendingServings, rows }`。POST 提交 `{ version, rows: [{ key, unit, amount }] }`，扣减和记录已做在同一事务中完成 |
| 采购 | `GET /shopping`、`POST /shopping/generate` | GET 返回 `{ list, canGenerate, needsRebuild }`。首次创建后，只有 `rebuild: true` 会重建已有清单 |
| 采购编辑 | `POST /shopping/items`、`PATCH / DELETE /shopping/items/:id` | 手动新增、修改勾选或用量、删除明细。返回更新后的清单 |
| 完成采购 | `POST /shopping/complete` | 接收 `{ weekStart, mode, items: [{ id, storageMethod? }] }`。模式为 `clear` 或 `pantry`，返回 `{ list, clearedCount, storedCount }` |
| 冰箱 | `GET /pantry、GET /pantry/storage-advice`、`POST /pantry`、`PUT / DELETE /pantry/:id` | 返回存放建议及真实批次。包装到期日可选，未知到期日返回 `null` |
| 本周汇总 | `GET /stats/category-share`、`GET /stats/recipe-distribution` | 覆盖周一至周日的全部计划，分别按品类计算主要食材种数和按做法计算计划份数 |
| 智能配菜 | `POST /ai/recommend` | 基于家庭忌口和未过期库存给出推荐 |

## 主要构建产物

下表来自本地 `pnpm build` 输出。分块体积是产物测量值。

| JavaScript 分块 | 体积 | gzip | 用途 |
| --- | ---: | ---: | --- |
| `index-*.js` | 174.34 kB | 64.06 kB | 应用入口 |
| ECharts 共享核心（`createSeriesDataSimply-*.js`） | 359.19 kB | 121.82 kB | 热量仪表盘与周计划图表共用 |
| `RecipeCaloriesGauge-*.js` | 10.41 kB | 4.32 kB | 打开带热量数据的菜谱详情时加载 |
| `ChartCard-*.js` | 153.94 kB | 53.77 kB | 打开一周计划的汇总区时加载 |
| `html2canvas-*.js` | 199.40 kB | 46.74 kB | 点击采购清单 PDF 导出时加载 |
| `jspdf.es.min-*.js` | 399.68 kB | 129.91 kB | 点击采购清单 PDF 导出时加载 |

## 部署

- 前端为 SPA，`vercel.json` 已配置所有路径 rewrite 到 `/index.html`；构建命令 `pnpm build`，产物目录 `dist/`。
- **R9 起前端依赖真实后端**：生产环境 `/api` 需要与静态站同域的后端服务（或网关转发）。当前**尚未部署后端**，所以**不要直接重新部署静态前端**（会登录失败）；线上链接继续保留 R8 Mock 版本。
- 本地验证构建产物时，启动已初始化数据库的后端，再执行 `pnpm build && pnpm preview`。打开 <http://localhost:4173>，`preview` 会继承 `server.proxy` 并把 `/api` 转发到 3000。
- 内部文档（AGENTS / docs / stage / memory / handover / putOff / screenshots / `server/.env`）通过 `.vercelignore` 排除，不会上传到 Vercel 构建环境。

## 目录结构

```text
vegetable-basket/
├─ src/
│  ├─ api/            # 接口层：auth / recipe / dict / plan / shopping / pantry / family / stats / recommend
│  ├─ components/     # 公共组件：AppMenu、ProTable、SearchForm、RecipeCard、RecipeDetailDrawer、ChartCard、RecommendDrawer、BottomTabBar…
│  ├─ composables/    # useTable、useDebounce、useChart、useLogout
│  ├─ layouts/        # FamilyLayout（顶部导航 + 底部 Tab）、AdminLayout（侧栏 + 面包屑）
│  ├─ router/         # 路由表（动态注册）、守卫
│  ├─ stores/         # Pinia：user（持久化）、shopping
│  ├─ styles/         # 全局变量（断点 / 主题 / 间距）与 reset
│  ├─ utils/          # request、aggregate、recommend、unit、date、foodCategory、echarts、permission…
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

第二轮 V2-0 至 V2-7 依次更新了公共界面、注册与家庭隔离、家庭协作、周汇总、冰箱批次、想吃通知、做菜扣减和采购入库。V2-8 对第二轮流程做交叉回归并更新本页及截图。

## 已知限制

- 后端只在本地运行，未部署公网：线上 Vercel 链接仍是 R8 静态 + Mock 版本；本地演示需同时启动 MySQL 与 `pnpm server`。
- 演示数据来自第三方（HowToCook / cook / B 站），仅用于学习与演示，版权归原作者；请勿用于商业用途。
- 管理端以桌面表格为主，窄屏时可在表格内横向滚动。
- 智能配菜为**规则算法**，不保证现有数量足够做完整菜谱。
- 项目没有文件上传服务：管理端封面以 dataURL 存进数据库。
- 数据构建脚本依赖本机外部数据源（HowToCook / cook），普通运行项目不需要执行。

## 数据与许可

- 项目代码用于个人毕业设计与简历展示。
- 菜谱正文数据 [HowToCook](https://github.com/Anduin2017/HowToCook)（Unlicense）；视频数据 cook（MIT）；视频封面来自 B 站公开内容，版权归原作者所有。
- 如相关权利方对数据/图片使用有异议，请联系删除。
