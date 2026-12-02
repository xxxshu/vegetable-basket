// 食材自动分类（R6 冰箱页）：把用户手动填写的食材名归入食材品类。
//
// 使用场景：冰箱页「手动添加/编辑」保存时由后端路由调用（前后端共用同一份归类规则）。
// 判定顺序：先由调用方做「字典/别名精确匹配」；本文件只负责匹配不到时的关键词兜底；
//           关键词也识别不了就归「其他」。
// R6 整改：冰箱不管理调味类食材（常备调料在家庭设置维护），分类器仍会识别出「调味」，
//           由调用方拒绝保存，避免「盐/油」也被录进冰箱。
//
// 与 scripts/lib/ingredient-categories.mjs 的关系：
// - 那份是构建期分类器，要解析 1010 道菜谱原文，带名称清洗、数量剥离等重逻辑；
// - 本文件只服务用户手填的短名称，规则更精简，不参与构建期数据生成；
// - 两边都按「加工品覆盖 → 调料优先 → 水果/蛋奶/水产/肉禽 → 主食/蔬菜 → 其他」的顺序判定，
//   以后若调整分类口径，两处都要同步（R9 后端也复用本文件，保证前后端同口径）。

// 8 个食材品类的 id：必须与 server/db/data/categories.json 里 type=ingredient 的记录一致
// 注意：水果 id=8 是 R1 追加的，所以「展示顺序」不等于 id 顺序，不能用下标 +1 硬推
export const FOOD_CATEGORY_ID = {
  vegetable: 1,
  meat: 2,
  aquatic: 3,
  eggMilk: 4,
  staple: 5,
  condiment: 6,
  other: 7,
  fruit: 8,
}

// 冰箱页分类面板的展示顺序（R6 整改：水果、蔬菜、肉禽、蛋奶、水产、主食、其他）
// 调味（id=6）不参与冰箱管理，所以不在这里；只改展示范围，不改品类 id 与食材数据
export const FOOD_CATEGORY_DISPLAY_ORDER = [
  FOOD_CATEGORY_ID.fruit,
  FOOD_CATEGORY_ID.vegetable,
  FOOD_CATEGORY_ID.meat,
  FOOD_CATEGORY_ID.eggMilk,
  FOOD_CATEGORY_ID.aquatic,
  FOOD_CATEGORY_ID.staple,
  FOOD_CATEGORY_ID.other,
]

// 分类面板标题兜底名称：正常取 /categories 接口返回的名称（管理端可改名），
// 这里只在接口失败/未返回对应分类时兜底，保证 7 个面板都有标题
export const FOOD_CATEGORY_FALLBACK_NAMES = {
  [FOOD_CATEGORY_ID.fruit]: '水果',
  [FOOD_CATEGORY_ID.vegetable]: '蔬菜',
  [FOOD_CATEGORY_ID.meat]: '肉禽',
  [FOOD_CATEGORY_ID.eggMilk]: '蛋奶',
  [FOOD_CATEGORY_ID.aquatic]: '水产',
  [FOOD_CATEGORY_ID.staple]: '主食',
  [FOOD_CATEGORY_ID.other]: '其他',
}

// 加工品/半成品覆盖：名称里带其他品类的关键词，但按烹饪用途应归到指定品类
// 必须放在所有关键词规则之前判断，否则「鱼豆腐」会被水产的「鱼」抢走
const CATEGORY_OVERRIDES = [
  // 菌菇虽带「蟹」，属于蔬菜
  [/蟹味菇|海鲜菇/, FOOD_CATEGORY_ID.vegetable],
  // 螺蛳粉是主食，螺蛳肉包/汤料是调味
  [/螺蛳粉/, FOOD_CATEGORY_ID.staple],
  [/螺蛳肉包|螺蛳肉酱|螺蛳汤料/, FOOD_CATEGORY_ID.condiment],
  // 海苔碎/海苔片是撒料，不归水产
  [/海苔碎|海苔末|海苔片|鲣鱼海苔碎/, FOOD_CATEGORY_ID.condiment],
  // 鱼豆腐/鱼丸/蟹棒等深加工品归「其他」，不混进水产原料
  [/鱼豆腐|鱼丸|虾丸|蟹棒|鱼饼|鱼糕/, FOOD_CATEGORY_ID.other],
  // 酒类/果汁/果干/罐头等加工品归「其他」，不混进水果/水产
  [
    /葡萄酒|力娇酒|甜酒|朗姆酒|威士忌|伏特加|白兰地|香槟|清酒|啤酒|白酒|果酒/,
    FOOD_CATEGORY_ID.other,
  ],
  [/果汁|柠檬汁|橙汁|菠萝汁|椰子汁|椰奶|椰浆|椰蓉/, FOOD_CATEGORY_ID.other],
  [/葡萄干|芒果干|柳橙干|果干|果脯|蜜饯|罐头/, FOOD_CATEGORY_ID.other],
  // 蛋挞皮/蛋挞液/奶制品是烘焙半成品/乳制品加工品
  [/蛋挞皮|蛋挞液|奶制品/, FOOD_CATEGORY_ID.other],
  // 辣椒制品/香辛料粉末归调味（先于「新鲜辣椒」判断）
  [
    /干辣椒|辣椒粉|辣椒面|辣椒碎|辣椒段|剁椒|泡椒|野山椒|糍粑辣椒|辣椒酱/,
    FOOD_CATEGORY_ID.condiment,
  ],
  [/小豆蔻|豆蔻|黑椒|五香粉|十三香|椒盐/, FOOD_CATEGORY_ID.condiment],
  // 番茄膏/茄汁属于调味汁
  [/番茄膏|茄汁/, FOOD_CATEGORY_ID.condiment],
  // 高汤是汤底，不归蔬菜
  [/蔬菜高汤|鸡汤|高汤/, FOOD_CATEGORY_ID.other],
  // 豆瓣/豆豉属于调味
  [/豆瓣$|豆鼓|豆豉/, FOOD_CATEGORY_ID.condiment],
  // 鳝类/水产干货
  [/鳝|虾皮|干贝|瑶柱/, FOOD_CATEGORY_ID.aquatic],
  // 速冻面点/面类主食
  [/水饺|云吞|烧麦|速冻包子|意大利面|方便面|泡面|面团$/, FOOD_CATEGORY_ID.staple],
  // 薯条/薯片等零食归其他
  [/薯条|薯片|薯饼/, FOOD_CATEGORY_ID.other],
  // 地瓜粉/红薯粉等淀粉类归其他
  [/地瓜粉|红薯粉|绿豆粉|豌豆粉/, FOOD_CATEGORY_ID.other],
  // 干桂花/肉桂等香料归调味
  [/桂花|肉桂|桂皮/, FOOD_CATEGORY_ID.condiment],
  // 常见香料（名字里不含葱姜蒜/椒等关键词）
  [
    /小茴香|草寇|白蔻|荜拨|葫芦巴|藏红花|味淋|味极鲜|老干妈|浓汤宝|汤料包|蒲烧汁|出汁/,
    FOOD_CATEGORY_ID.condiment,
  ],
  // 芝士/干酪归蛋奶
  [/干酪|帕马森/, FOOD_CATEGORY_ID.eggMilk],
]

// 新鲜辣椒/玉米属于蔬菜：不能被调料的「椒/玉米」关键词误判
const FRESH_PEPPER_REGEX = /青椒|甜椒|彩椒|灯笼椒|尖椒|小米椒|小米辣|杭椒|螺丝椒|线椒|菜椒/
const FRESH_CORN_REGEX = /玉米(?!淀粉|面|油|糖浆)/

// 常见蔬菜关键词（放在调料之后判断，避免「葱/姜/蒜」被算蔬菜）
const VEGETABLE_REGEX =
  /菜|瓜|茄|椒|豆|菇|菌|笋|萝卜|土豆|薯|芋|藕|番茄|西红柿|西兰花|花菜|洋葱|玉米|莲藕|芦笋|秋葵|荸荠|菱角|山药|莴笋|茭白|苦菊|紫甘蓝|羽衣甘蓝|芥蓝|菜心|菜苔|木耳|银耳|竹荪/

// 水果关键词（只列新鲜水果；果干/果脯会被上面的加工品覆盖先拦下）
const FRUIT_REGEX =
  /苹果|香蕉|橙子|橙|橘子|橘|梨|桃|葡萄|草莓|西瓜|柠檬|芒果|菠萝|蓝莓|樱桃|牛油果|火龙果|猕猴桃|提子|荔枝|桂圆|柚|枣|石榴|哈密瓜|甜瓜|木瓜|椰子|杨梅|枇杷|无花果|蔓越莓|树莓|黑莓|山竹|榴莲|百香果|柿子/

// 蛋奶关键词（蛋、奶、芝士、黄油、奶油等乳制品）
const EGG_MILK_REGEX = /蛋|奶|芝士|奶酪|黄油|奶油|酸奶|炼乳|马斯卡彭|马苏里拉|沙拉酱|干酪/

// 水产关键词（鱼虾蟹贝藻类）
const AQUATIC_REGEX =
  /鱼|虾|蟹|贝|蛤|蛏|蚬|蚝|牡蛎|鱿|墨鱼|章鱼|海参|鲍|螺|龙虾|海带|紫菜|海苔|海蜇|裙带菜/

// 肉禽关键词（猪牛羊鸡鸭鹅等）
const MEAT_REGEX =
  /猪|牛|羊|鸡|鸭|鹅|鸽子|鹌鹑|肉|排骨|五花|里脊|培根|火腿|腊肠|香肠|午餐肉|肉末|肉馅|肉丝|肉片|肉块|鸡翅|鸡腿|鸡胸|牛腩|牛柳|兔肉|猪蹄|猪肚|猪肝|鸡爪|鸡胗|鸭脖|鸭翅|肉丸|肉酱|肥牛|肥羊|酥肉/

// 主食关键词（米面粮谷类）
const STAPLE_REGEX =
  /大米|小米|糯米|黑米|糙米|米饭|米线|米粉|米糕|面粉|面条|挂面|拉面|刀削面|意面|通心粉|馒头|面包|吐司|年糕|饼|包子|饺子皮|馄饨皮|饺子|馄饨|粉丝|粉条|河粉|宽粉|红薯粉|土豆粉|燕麦|荞麦|玉米面|窝头|花卷|烧饼|油条|麻花|糍粑|汤圆|米酒/

// 其他（豆制品、坚果、饮料、加工品）：放在主食/蔬菜之前，避免「豆腐/花生」被误判
const OTHER_REGEX =
  /豆腐|豆干|豆皮|腐竹|千张|油豆腐|素鸡|烤麸|面筋|花生|核桃|腰果|杏仁|松子|瓜子|可乐|雪碧|啤酒|白酒|椰浆|罐头/

// 调料关键词：优先级高于主食/蔬菜；新鲜辣椒和玉米已在前面排除
const CONDIMENT_REGEX =
  /盐|糖|酱油|生抽|老抽|豉油|鱼露|醋|料酒|黄酒|米酒|蚝油|香油|麻油|芝麻油|辣椒油|花椒油|胡椒粉|胡椒|花椒|麻椒|青花椒|干辣椒|八角|大料|桂皮|香叶|月桂叶|孜然|咖喱|芥末|味精|味素|鸡精|鸡粉|淀粉|生粉|玉米淀粉|土豆淀粉|红薯淀粉|酵母|小苏打|泡打粉|腐乳|豆豉|酱|芝麻|五香粉|十三香|椒盐|香料|迷迭香|百里香|罗勒|蜂蜜|糖浆|枫糖|油|葱|姜|蒜|白芷|砂仁|丁香|陈皮|甘草|香茅|紫苏|薄荷/

/**
 * 清理用户输入的食材名：去掉首尾空格与内部多余空白
 * 为什么不剥括号/数量：手填库存是短名称，「番茄（大）」保留括号不影响关键词命中
 * @param {unknown} rawName 原始输入
 * @returns {string} 清理后的名称
 */
function cleanFoodName(rawName) {
  return (
    String(rawName ?? '')
      .trim()
      // 连续空白合并成一个，避免「苹 果」这类输入命中不了关键词
      .replace(/\s+/g, '')
  )
}

/**
 * 按名称关键词推断食材品类 id
 * 说明：调用方应先用食材字典/别名做精确匹配，匹配不到再调用本函数；
 *       本函数识别不了时返回「其他」，保证库存永远能落卡
 * @param {string} rawName 食材名
 * @returns {number} 品类 id（1 蔬菜 / 2 肉禽 / 3 水产 / 4 蛋奶 / 5 主食 / 6 调味 / 7 其他 / 8 水果）
 */
export function classifyFoodName(rawName) {
  const name = cleanFoodName(rawName)
  // 空名称没有分类意义，统一兜底到「其他」（调用方还会单独做必填校验）
  if (!name) return FOOD_CATEGORY_ID.other

  // 0. 加工品/半成品覆盖：优先于普通关键词，避免「鱼豆腐→水产」这类错误
  for (const [regex, categoryId] of CATEGORY_OVERRIDES) {
    if (regex.test(name)) return categoryId
  }

  // 1. 新鲜辣椒/玉米/洋葱/蒜苗属于蔬菜（优先于调料的「椒/葱/蒜/玉米」关键词）
  if (
    FRESH_PEPPER_REGEX.test(name) ||
    FRESH_CORN_REGEX.test(name) ||
    /洋葱|圆葱|蒜苗|蒜苔|蒜薹|蒜黄|油麦菜|油面筋/.test(name)
  ) {
    return FOOD_CATEGORY_ID.vegetable
  }

  // 2. 带「油」但属于其他品类的例外：油条=主食、牛油果=水果、黄油/奶油=蛋奶
  if (/油条/.test(name)) return FOOD_CATEGORY_ID.staple
  if (/牛油果/.test(name)) return FOOD_CATEGORY_ID.fruit
  if (/黄油|奶油|淡奶油|酸奶/.test(name)) return FOOD_CATEGORY_ID.eggMilk

  // 3. 米粉/面条类即使带「肉」字也属于主食（牛肉面、肉米粉）
  if (/米粉|米线|河粉|粉丝|粉条|凉皮|凉粉|肠粉|意面|面条|挂面|拉面|刀削面/.test(name)) {
    return FOOD_CATEGORY_ID.staple
  }

  // 4. 调料优先：白胡椒粉、食用盐、香叶等必须先于主食/蔬菜判断
  if (CONDIMENT_REGEX.test(name)) return FOOD_CATEGORY_ID.condiment
  // 5. 水果
  if (FRUIT_REGEX.test(name)) return FOOD_CATEGORY_ID.fruit
  // 6. 蛋奶
  if (EGG_MILK_REGEX.test(name)) return FOOD_CATEGORY_ID.eggMilk
  // 7. 水产
  if (AQUATIC_REGEX.test(name)) return FOOD_CATEGORY_ID.aquatic
  // 8. 肉禽
  if (MEAT_REGEX.test(name)) return FOOD_CATEGORY_ID.meat
  // 9. 豆制品/坚果/饮料等加工品（放在主食/蔬菜之前，避免「豆/米」误判）
  if (OTHER_REGEX.test(name)) return FOOD_CATEGORY_ID.other
  // 10. 主食
  if (STAPLE_REGEX.test(name)) return FOOD_CATEGORY_ID.staple
  // 11. 蔬菜
  if (VEGETABLE_REGEX.test(name)) return FOOD_CATEGORY_ID.vegetable

  // 12. 都识别不了：归「其他」，保证库存能正常落卡
  return FOOD_CATEGORY_ID.other
}

/** 归一手录食材，仍要求完整名称相等，不将子串视作同一种食材。 */
export function normalizeFoodName(name) {
  return String(name ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}
