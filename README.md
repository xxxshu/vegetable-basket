# 家庭菜篮子

> 把“这周吃什么”变成“要买什么、冰箱里有什么、做完还剩多少”。

家庭菜篮子是一个移动优先的家庭膳食管理 Web 应用，覆盖菜谱浏览、每周排餐、采购清单、食材入库与做菜扣库存。家庭成员可以共享计划和库存，也可以在自己的账号中管理偏好、查看家庭动态。

[在线体验](http://vegetablebasket.duckdns.org:18080) · [GitHub 源码](https://github.com/xxxshu/vegetable-basket)

> 公网演示目前使用 HTTP。部署设备所在局域网可能不支持 NAT 回环；若在同一 Wi-Fi 下无法打开，请切换到移动网络或其他外网访问。
>
> 家庭端体验账号：用户名 <code>family</code>，密码 <code>123456</code>。这是共享演示账号，请勿录入个人敏感信息；演示数据可能被其他访客修改。也可以注册新账号，创建独立家庭体验。

## 项目概览

- **菜谱数据**：1010 道菜谱，包含配方、图文步骤或视频做法。
- **家庭协作**：注册时创建独立家庭，通过邀请码加入并共享计划、采购清单、冰箱库存与家庭动态。
- **完整业务链路**：菜谱加入计划后自动汇总待采购用量；采购入库形成冰箱批次；做菜时按实际用量扣减库存。
- **移动优先**：家庭端针对手机布局设计，同时支持桌面浏览；管理端提供桌面列表管理界面。

## 功能亮点

### 菜谱发现与家庭偏好

- 按关键词、烹饪方式、菜品分类、难度等条件筛选菜谱。
- 根据家庭忌口调整菜谱展示；可按冰箱现有食材筛选菜谱。
- 查看食材配方、图文做法或视频做法，并向家庭发送“想吃”通知。

### 每周计划与做菜扣库存

- 按北京时间定位当前日期和餐次，安排本周餐食。
- 支持同一餐次安排多道菜，并合并相同菜谱的份数。
- 做菜时确认实际食材用量；服务端在同一事务中更新已做份数并扣减相容库存，耗尽的批次不再显示。

### 采购清单与冰箱库存

- 根据本周尚未完成的计划汇总食材，进行单位换算、品类分组，并按可用库存扣减采购量。
- 支持编辑采购项、勾选食材；完成采购时可将食材加入冰箱。
- 冰箱以食材批次管理存放方式和到期信息，提供临期视图与参考性存放建议。

### 家庭与管理端

- 家庭成员可通过邀请码加入家庭，查看成员与家庭动态，并维护忌口和常备调料。
- 管理端提供菜谱、食材字典和普通用户管理。
- 前端按角色注册页面路由；后端从登录身份确定家庭范围，避免客户端提交的家庭 ID 决定数据归属。

## 项目截图

### 家庭端

| 菜谱浏览 | 当前计划 | 采购与入库 | 冰箱库存 |
| --- | --- | --- | --- |
| ![移动端菜谱](screenshots/mobile-recipes.png) | ![移动端计划](screenshots/mobile-plan.png) | ![采购完成](screenshots/mobile-shopping-complete.png) | ![移动端冰箱](screenshots/mobile-pantry.png) |

| 家庭成员与动态 | 菜谱详情 | 本周计划与汇总 |
| --- | --- | --- |
| ![家庭设置与动态](screenshots/mobile-my.png) | ![菜谱详情](screenshots/recipe-detail.png) | ![本周计划](screenshots/plan.png) |

### 管理端

| 菜谱管理 | 食材字典 | 用户管理 |
| --- | --- | --- |
| ![菜谱管理](screenshots/admin.png) | ![食材字典](screenshots/admin-ingredients.png) | ![用户管理](screenshots/admin-users.png) |

## 技术方案

| 层次 | 技术 |
| --- | --- |
| 前端 | Vue 3、Vite、Vue Router、Pinia、Element Plus、Sass、ECharts、Axios |
| 后端 | Node.js、Express、MySQL/MariaDB、mysql2 |
| 数据与认证 | 参数化 SQL、事务、scrypt 密码哈希、Node.js 内置 crypto 签发 HMAC-SHA256 Token |
| 线上部署 | Nginx 托管前端并反向代理 <code>/api</code>；Express 提供接口；MariaDB 保存业务数据 |

### 关键实现

- **家庭数据隔离**：受保护接口从认证 Token 对应的服务端用户信息取得家庭归属，数据库操作同时校验家庭范围。
- **事务与并发保护**：采购入库和做菜扣库存使用数据库事务；重复提交通过服务端状态与版本校验避免重复写入。
- **前后端共享业务口径**：采购聚合等纯函数由前端页面和 Express 服务端共同使用，减少两端计算规则不一致。
- **请求与页面状态**：Axios 统一处理 Token 和响应错误；搜索防抖、请求版本校验及页面缓存用于避免过时数据覆盖和不必要的重复请求。

## 本地运行

### 环境要求

- Node.js <code>^22.18.0</code> 或 <code>>=24.12.0</code>
- pnpm
- MySQL 8+（兼容 MariaDB）

### 启动步骤

1. 克隆项目并安装依赖：

   ~~~powershell
   git clone https://github.com/xxxshu/vegetable-basket.git
   cd vegetable-basket
   pnpm install
   ~~~

2. 复制环境变量模板为 <code>server/.env</code>，填写本机数据库连接信息和 Token 密钥：

   ~~~powershell
   Copy-Item server/.env.example server/.env
   ~~~

3. 在本地新建的空数据库环境中初始化表结构和演示数据：

   ~~~powershell
   pnpm db:reset
   ~~~

   > <code>pnpm db:reset</code> 会删除并重建 <code>DB_NAME</code> 指定的数据库。已有数据时不要运行；应根据数据库版本执行对应的增量迁移。

4. 分别在两个终端启动后端与前端：

   ~~~powershell
   pnpm server
   pnpm dev
   ~~~

   前端默认运行在 <code>http://localhost:5173</code>，后端默认运行在 <code>http://127.0.0.1:3000</code>；开发服务器会把 <code>/api</code> 请求代理到后端。

## 数据说明

菜谱正文参考 [HowToCook](https://github.com/Anduin2017/HowToCook)（Unlicense）；视频及相关数据参考 cook 开源数据（MIT）与 B 站公开内容。数据用于个人学习、毕业设计和非商业演示，版权归原作者所有。如相关权利方有异议，请联系删除。

冰箱存放建议属于参考信息，不替代食品包装说明或专业食品安全建议。
