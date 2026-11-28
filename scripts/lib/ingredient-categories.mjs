/**
 * R5 数据重构：食材分类器 & 分类文件定义
 * 目标：所有食材数据按品类拆分到 server/db/data/ingredients/*.json；
 *       解析菜谱时先按名称推断品类，再只在该品类的字典里查找，避免跨品类错误合并
 *       （典型问题：草鱼被并进「鱼」、白胡椒粉被分到主食、食用盐没有归一到盐）。
 */
import { ING_CATEGORY } from './constants.mjs'
import { baseIngredientName } from './units.mjs'

// 食材品类 id → 输出文件（与 server/db/data/categories.json 对齐）
export const INGREDIENT_CATEGORY_FILES = [
  { key: 'vegetable', file: 'vegetable.json', id: ING_CATEGORY.vegetable.id, name: '蔬菜' },
  { key: 'meat', file: 'meat.json', id: ING_CATEGORY.meat.id, name: '肉禽' },
  { key: 'aquatic', file: 'aquatic.json', id: ING_CATEGORY.aquatic.id, name: '水产' },
  { key: 'eggMilk', file: 'egg-milk.json', id: ING_CATEGORY.eggMilk.id, name: '蛋奶' },
  { key: 'staple', file: 'staple.json', id: ING_CATEGORY.staple.id, name: '主食' },
  { key: 'condiment', file: 'condiment.json', id: ING_CATEGORY.condiment.id, name: '调味' },
  { key: 'fruit', file: 'fruit.json', id: ING_CATEGORY.fruit.id, name: '水果' },
  { key: 'other', file: 'other.json', id: ING_CATEGORY.other.id, name: '其他' },
]

// 新鲜辣椒类：属于蔬菜，不能被「椒」关键词误判成调料
const FRESH_PEPPER_REGEX = /青椒|甜椒|彩椒|灯笼椒|尖椒|小米椒|小米辣|杭椒|螺丝椒|线椒|菜椒|辣椒苗/
// 玉米（但玉米淀粉/玉米面/玉米油是调料/主食）
const FRESH_CORN_REGEX = /玉米(?!淀粉|面|油|糖浆)/
// 常见蔬菜关键词（放在调料之后判断，避免"葱/姜/蒜"被算蔬菜）
const VEGETABLE_REGEX =
  /菜|瓜|茄|椒|豆|菇|菌|笋|萝卜|土豆|薯|芋|藕|番茄|西红柿|西兰花|花菜|洋葱|玉米|莲藕|芦笋|秋葵|荸荠|菱角|山药|莴笋|茭白|苦菊|紫甘蓝|羽衣甘蓝|芥蓝|菜心|菜苔|木耳|银耳|竹荪/
// 水果关键词
const FRUIT_REGEX =
  /苹果|香蕉|橙子|橙|橘子|橘|梨|桃|葡萄|草莓|西瓜|柠檬|芒果|菠萝|蓝莓|樱桃|牛油果|火龙果|猕猴桃|提子|荔枝|桂圆|柚|枣|石榴|哈密瓜|甜瓜|木瓜|椰子|杨梅|枇杷|无花果|蔓越莓|树莓|黑莓|山竹|榴莲|百香果|柿子/
// 蛋奶关键词
const EGG_MILK_REGEX =
  /蛋|奶|芝士|奶酪|黄油|奶油|酸奶|炼乳|马斯卡彭|马苏里拉|沙拉酱|淡奶油|奶酪片|奶昔/
// 水产关键词
const AQUATIC_REGEX =
  /鱼|虾|蟹|贝|蛤|蛏|蚬|蚝|牡蛎|鱿|墨鱼|章鱼|海参|鲍|螺|龙虾|海带|紫菜|海苔|海蜇|瑶柱|干贝|裙带菜|鱼丸|鱼豆腐|虾滑|鱼片|鱼柳|三文鱼|金枪鱼|鳕鱼|带鱼|鲈鱼|黄鱼|草鱼|鲫鱼|鲤鱼|鲩鱼|鲳鱼|秋刀鱼|巴沙鱼|龙利鱼|鲅鱼|沙丁鱼|多宝鱼|胖头鱼|黑鱼|鲶鱼|泥鳅|黄鳝|鳗鱼|扇贝|花甲|文蛤|青口|生蚝/
// 肉禽关键词
const MEAT_REGEX =
  /猪|牛|羊|鸡|鸭|鹅|鸽子|鹌鹑|肉|排骨|五花|里脊|培根|火腿|腊肠|香肠|午餐肉|肉末|肉馅|肉丝|肉片|肉块|鸡翅|鸡腿|鸡胸|牛腩|牛柳|羊肉|兔肉|猪蹄|猪肚|猪肝|鸡爪|鸡胗|鸭脖|鸭翅|肉丸|肉酱|肥牛|肥羊|酥肉/
// 主食关键词
const STAPLE_REGEX =
  /大米|小米|糯米|黑米|糙米|米饭|米线|米粉|米糕|面粉|面条|挂面|拉面|刀削面|意面|通心粉|馒头|面包|吐司|年糕|饼|包子|饺子皮|馄饨皮|饺子|馄饨|粉丝|粉条|河粉|宽粉|红薯粉|土豆粉|燕麦|荞麦|玉米面|窝头|花卷|烧饼|油条|麻花|糍粑|汤圆|米酒/
// 其他（豆制品、坚果、饮料、加工品）
const OTHER_REGEX =
  /豆腐|豆干|豆皮|腐竹|千张|油豆腐|素鸡|烤麸|面筋|花生|核桃|腰果|杏仁|松子|瓜子|可乐|雪碧|啤酒|白酒|椰浆|罐头/

// 调料关键词（优先级高于主食/蔬菜；新鲜辣椒和玉米已先排除）
const CONDIMENT_REGEX =
  /盐|糖|酱油|生抽|老抽|豉油|鱼露|醋|料酒|黄酒|米酒|蚝油|香油|麻油|芝麻油|辣椒油|花椒油|油泼辣子|辣椒粉|胡椒粉|胡椒|花椒|麻椒|青花椒|干辣椒|辣椒段|辣椒面|辣椒碎|八角|大料|桂皮|香叶|月桂叶|孜然|咖喱|芥末|味精|味素|鸡精|鸡粉|淀粉|生粉|玉米淀粉|土豆淀粉|红薯淀粉|酵母|小苏打|泡打粉|腐乳|豆豉|酱|芝麻|五香粉|十三香|椒盐|香料|迷迭香|百里香|罗勒|蜂蜜|糖浆|枫糖|油|葱|姜|蒜|山奈|草果|白芷|砂仁|丁香|陈皮|甘草|香茅|紫苏|薄荷/

// 已明确归类、但名字里带其他品类关键词的加工食材（按名称精确覆盖，优先于关键词）
const CATEGORY_OVERRIDES = [
  // 菌菇虽然带「蟹/海鲜」，但属于蔬菜
  [/蟹味菇|海鲜菇|蟹味菇段/, ING_CATEGORY.vegetable.id],
  // 螺蛳粉是主食，不是水产；螺蛳肉包/汤料属于调味
  [/螺蛳粉|袋装螺蛳粉/, ING_CATEGORY.staple.id],
  [/螺蛳肉包|螺蛳肉酱|螺蛳汤料|螺蛳卤/, ING_CATEGORY.condiment.id],
  // 海苔碎/鲣鱼海苔碎是撒料，不归水产
  [/海苔碎|海苔末|海苔片|鲣鱼海苔碎/, ING_CATEGORY.condiment.id],
  // 鱼豆腐/鱼丸/蟹棒等深加工品归「其他」，不混进水产原料
  [/鱼豆腐|鱼丸|虾丸|蟹棒|鱼饼|鱼糕|鱼豆腐串/, ING_CATEGORY.other.id],
  // 酒类/果汁/椰汁/果干/坚果/罐头等加工品归「其他」，不混进水果/水产
  [
    /白葡萄酒|红葡萄酒|葡萄酒|蓝橙力娇酒|橙味甜酒|朗姆酒|威士忌|伏特加|白兰地|香槟|清酒|啤酒|白酒|果酒/,
    ING_CATEGORY.other.id,
  ],
  [/果汁|柠檬汁|橙汁|菠萝汁|椰子汁|椰奶|椰浆|椰蓉/, ING_CATEGORY.other.id],
  [/葡萄干|芒果干|柳橙干|果干|果脯|蜜饯|乌枣|石榴粉|去壳核桃/, ING_CATEGORY.other.id],
  [/罐头|水浸金枪鱼/, ING_CATEGORY.other.id],
  // 蛋挞皮/蛋挞液/奶制品是烘焙半成品/乳制品加工品，归「其他」
  [/蛋挞皮|蛋挞液|奶制品/, ING_CATEGORY.other.id],
  // 糍粑辣椒是辣椒制品/调料，不归主食
  [/糍粑辣椒|辣椒酱/, ING_CATEGORY.condiment.id],
  // 干辣椒/辣椒面/剁椒/泡椒等辣椒制品先于「新鲜辣椒」判断
  [/干辣椒|辣椒粉|辣椒面|辣椒碎|辣椒段|剁椒|泡椒|野山椒|干线椒|干红椒/, ING_CATEGORY.condiment.id],
  // 香辛料粉末
  [/小豆蔻|豆蔻|黑椒|洋葱粉|香菜粉|甜椒粉|红椒粉|花椒粉|五香粉|十三香/, ING_CATEGORY.condiment.id],
  // 淀粉/根茎粉类
  [/魔芋粉|紫薯粉|鹰嘴豆粉|红薯粉$/, ING_CATEGORY.other.id],
  // 番茄膏/茄汁/酸黄瓜汁属于调味汁
  [/番茄膏|茄汁|酸黄瓜汁|黄瓜汁/, ING_CATEGORY.condiment.id],
  // 蔬菜高汤是汤底，不是蔬菜
  [/蔬菜高汤|高汤/, ING_CATEGORY.other.id],
  // 玉米鸡是鸡肉食材
  [/玉米鸡/, ING_CATEGORY.meat.id],
  // 豆瓣/豆豉（含错别字豆鼓）/豆母子属于调味
  [/豆瓣$|豆鼓|豆豉|豆母子/, ING_CATEGORY.condiment.id],
  // 常见香料（名字里不含葱姜蒜/椒等关键词）
  [/肉桂|桂皮/, ING_CATEGORY.condiment.id],
  [
    /小茴香|草寇|白蔻|荜拨|葫芦巴|藏红花|味淋|味极鲜|老干妈|浓汤宝|汤料包|蒲烧汁|出汁/,
    ING_CATEGORY.condiment.id,
  ],
  [/^香果$/, ING_CATEGORY.condiment.id],
  [/麻辣鲜|新奥尔良烤翅调料|烤撒料|卤料包|南乳|香草精|吉士粉/, ING_CATEGORY.condiment.id],
  // 水产干货/鳝类
  [/鳝|白鱔|开洋|虾皮/, ING_CATEGORY.aquatic.id],
  // 面/饭类主食
  [
    /意大利面|方便面|快熟面|风干快熟面|面食|饭$|粟米|江南米|巴斯马蒂|薏米|碱水面|泡面|红薯粉丝|绿豆粉丝/,
    ING_CATEGORY.staple.id,
  ],
  // 蔬菜/香草
  [
    /西葫芦|口蘑|欧芹|香芹|茴香|虫草花|黄花菜|黄花|蓟|西蓝花|胡箩卜|凤尾|商芝|美人辣/,
    ING_CATEGORY.vegetable.id,
  ],
  // 水果（山楂片/山楂干属于果干，归其他）
  [/山楂片|山楂干|山楂脯/, ING_CATEGORY.other.id],
  [/耙耙柑|奇异果|山楂/, ING_CATEGORY.fruit.id],
  [/青柠/, ING_CATEGORY.fruit.id],
  // 肉类切件/内脏/加工肉
  [/肋排|大排|乳鸽|血肠|红肠|午餐肉|手枪腿|火枪腿/, ING_CATEGORY.meat.id],
  // 糖制品/乳制品加工品
  [/棉花糖|加糖炼乳|果蜜/, ING_CATEGORY.other.id],
  // 速冻面点/薯条等半成品
  [/水饺|云吞|烧麦|速冻包子/, ING_CATEGORY.staple.id],
  [/薯条|薯片|薯饼/, ING_CATEGORY.other.id],
  // 鸡汤等高汤归其他
  [/鸡汤|高汤|肉汤汁/, ING_CATEGORY.other.id],
  // 芝士/干酪归蛋奶
  [/干酪|帕马森/, ING_CATEGORY.eggMilk.id],
  // 干桂花属于香辛料
  [/桂花/, ING_CATEGORY.condiment.id],
  // 地瓜粉/红薯粉等淀粉类归其他
  [/地瓜粉|红薯粉|绿豆粉|豌豆粉/, ING_CATEGORY.other.id],
]

/**
 * 按名称推断食材品类 id（粗分类，用于先分类后查字典）
 * @param {string} rawName 原始食材名
 * @returns {number} 品类 id
 */
export function classifyIngredientCategory(rawName) {
  const name = baseIngredientName(rawName)
  if (!name) return ING_CATEGORY.other.id

  // 0. 人工明确覆盖的加工食材
  for (const [regex, categoryId] of CATEGORY_OVERRIDES) {
    if (regex.test(name)) return categoryId
  }

  // 1. 新鲜辣椒/玉米属于蔬菜（优先于调料关键词）；洋葱/蒜苗等虽含葱蒜但属于蔬菜
  if (
    FRESH_PEPPER_REGEX.test(name) ||
    FRESH_CORN_REGEX.test(name) ||
    /洋葱|圆葱|蒜苗|蒜苔|蒜薹|蒜黄|大蒜叶|油麦菜|油豆腐|油面筋/.test(name)
  ) {
    return ING_CATEGORY.vegetable.id
  }
  // 2. 含"油"但属于其他品类的例外：油条=主食、牛油果=水果、黄油/奶油=蛋奶
  if (/油条/.test(name)) return ING_CATEGORY.staple.id
  if (/牛油果/.test(name)) return ING_CATEGORY.fruit.id
  if (/黄油|奶油|淡奶油|酸奶/.test(name)) return ING_CATEGORY.eggMilk.id
  // 米粉/米线/面条类即使带「肉」字也属于主食（肉米粉/牛肉面）
  if (/米粉|米线|河粉|粉丝|粉条|凉皮|凉粉|肠粉|意面|面条|挂面|拉面|刀削面/.test(name)) {
    return ING_CATEGORY.staple.id
  }
  // 3. 调料优先（白胡椒粉、食用盐、香叶等必须先于主食/蔬菜）
  if (CONDIMENT_REGEX.test(name)) return ING_CATEGORY.condiment.id
  // 4. 水果
  if (FRUIT_REGEX.test(name)) return ING_CATEGORY.fruit.id
  // 5. 蛋奶
  if (EGG_MILK_REGEX.test(name)) return ING_CATEGORY.eggMilk.id
  // 6. 水产
  if (AQUATIC_REGEX.test(name)) return ING_CATEGORY.aquatic.id
  // 7. 肉禽
  if (MEAT_REGEX.test(name)) return ING_CATEGORY.meat.id
  // 8. 豆制品/坚果/饮料等加工品（放在主食/蔬菜之前，避免"豆/米"误判）
  if (OTHER_REGEX.test(name)) return ING_CATEGORY.other.id
  // 9. 主食
  if (STAPLE_REGEX.test(name)) return ING_CATEGORY.staple.id
  // 10. 蔬菜
  if (VEGETABLE_REGEX.test(name)) return ING_CATEGORY.vegetable.id
  // 11. 其他
  return ING_CATEGORY.other.id
}

/** 品类 id → 输出文件信息 */
export function getIngredientCategoryFile(categoryId) {
  return (
    INGREDIENT_CATEGORY_FILES.find((item) => item.id === Number(categoryId)) ||
    INGREDIENT_CATEGORY_FILES.find((item) => item.key === 'other')
  )
}
