/**
 * R0 数据底座 · 文本与用量解析工具（纯函数）
 * 职责：清洗 Markdown 行内标记、从「计算」章节文本中解析数量/单位、把单位归一到项目口径。
 */
import { CATEGORY_KEYWORDS, ING_CATEGORY } from './constants.mjs'

// 数量单位 → 基准单位换算系数（g/ml 归到最小单位；斤/两换算成 g）
const WEIGHT_FACTORS = {
  g: 1,
  克: 1,
  千克: 1000,
  kg: 1000,
  公斤: 1000,
  斤: 500,
  两: 50,
}

const VOLUME_FACTORS = {
  ml: 1,
  毫升: 1,
  L: 1000,
  升: 1000,
}

// 个数类单位：只有项目 unit.js 支持合并的保留，其余仅用于展示
const COUNT_UNITS = ['个', '根', '只', '片', '把']
const UNSUPPORTED_COUNT_UNITS = [
  '颗',
  '枚',
  '瓣',
  '支',
  '条',
  '朵',
  '粒',
  '块',
  '张',
  '勺',
  '茶匙',
  '汤匙',
  '杯',
  '份',
  '碗',
  '盒',
  '袋',
  '包',
  '滴',
  '少许',
  '适量',
]

/** 清洗 Markdown 行内标记，得到可展示纯文本 */
export function cleanInline(text) {
  if (!text) return ''
  return String(text)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // 去掉图片
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // 链接只留文字
    .replace(/\*\*([^*]+)\*\*/g, '$1') // 加粗
    .replace(/`([^`]+)`/g, '$1') // 行内代码
    .replace(/\s+/g, ' ')
    .trim()
}

/** 去掉原料名里的括号说明（如「手枪腿（或者鸡胸脯肉）」→「手枪腿」） */
export function baseIngredientName(name) {
  const cleaned = cleanInline(name)
    .replace(/[（(][^）)]*[）)]/g, '') // 成对括号
    .replace(/[（(].*$/, '') // 未闭合括号（数据里偶见）
    .trim()
  return cleaned || cleanInline(name)
}

// 中文数字 → 阿拉伯数字（支持「一」「十二」「半」「两」等常见写法）
const CN_DIGITS = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  半: 0.5,
}

/** 解析中文数字（仅覆盖菜谱用量里出现的 1–99 与「半」） */
function parseChineseNumber(text) {
  if (!text) return NaN
  if (text === '半') return 0.5
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text)
  if (text.includes('十')) {
    const [left, right] = text.split('十')
    const tens = left ? CN_DIGITS[left] : 1
    const ones = right ? CN_DIGITS[right] : 0
    if (tens === undefined || ones === undefined) return NaN
    return tens * 10 + ones
  }
  if (text.length === 1 && CN_DIGITS[text] !== undefined) return CN_DIGITS[text]
  return NaN
}

// 用量起始位置：数字/中文数字 + 单位
const AMOUNT_START_REGEX = new RegExp(
  '(\\d+(?:\\.\\d+)?|[一二三四五六七八九十半两]+)\\s*(?:g|克|kg|千克|公斤|斤|两|ml|毫升|L|升|个|根|只|颗|枚|把|瓣|支|条|朵|粒|块|张|勺|茶匙|汤匙|杯|份|碗|盒|袋|包)',
)

/** 找到文本中第一个用量写法的起点；找不到返回 -1 */
export function findAmountStartIndex(text) {
  const value = cleanInline(text)
  const equalIndex = value.search(/[=＝]|用量为/)
  const amountIndex = value.search(AMOUNT_START_REGEX)
  const candidates = [equalIndex, amountIndex].filter((index) => index >= 0)
  return candidates.length > 0 ? Math.min(...candidates) : -1
}

/**
 * 从「计算」或「原料」条目里抽取可展示的用量文本。
 * 例如：`小葱 2 根` → `2 根`；`盐 = 1.5-2g * 份数` → `1.5-2g * 份数`；无用量返回空串。
 */
export function extractAmountText(item) {
  const text = cleanInline(item)
  const equalMatch = text.match(/[=＝]\s*(.+)$/)
  if (equalMatch) return cleanInline(equalMatch[1])
  const usageMatch = text.match(/用量为\s*(.+)$/)
  if (usageMatch) return cleanInline(usageMatch[1])
  const index = findAmountStartIndex(text)
  if (index >= 0)
    return text
      .slice(index)
      .replace(/^[=＝]\s*/, '')
      .trim()
  return ''
}

// 明显不是食材的名称特征（说明文字/容器/工具/模糊词）
const NAME_REJECT_REGEX =
  /[。！？；：]|容器|容量|用于|建议|根据|个人口味|以上|以下|左右|适量|少许|若干|冰箱|微波|烤箱|锅|刀|炉|机|设备|工具|餐具|保鲜|厨房|制作|配料|材料|步骤|方法|时间|火候|份数|总量|每份|一份|人份/

/**
 * 从条目文本中抽取干净食材名；非食材返回空串。
 * 例：`干辣椒（依照个人口味）2-3 个` → `干辣椒`；`注：...` → ``；`鱼 建议新手...` → `鱼`
 */
export function extractIngredientName(item) {
  let text = cleanInline(item)
  if (!text) return ''
  if (/^(注|备注|提示|说明|小贴士|建议|提前|准备)/.test(text)) return ''
  // 原料清单偶有「数量在前」的写法：1 袋 半成品意大利面 / 未过期的一袋速冻水饺
  // 先去掉状态词和开头的数量+单位，否则 findAmountStartIndex 会从 0 开始导致名称为空
  text = text
    .replace(/^(未过期的|未开封的|解冻的|新鲜的|袋装的)\s*/, '')
    .replace(new RegExp(`^(?:${AMOUNT_START_REGEX.source})\\s*`), '')
  // 截掉用量/等号之后的内容
  const amountIndex = findAmountStartIndex(text)
  let candidate = amountIndex >= 0 ? text.slice(0, amountIndex) : text
  // 去掉逗号后的说明部分
  candidate = candidate.split(/[，,；;]/)[0]
  candidate = baseIngredientName(candidate)
  // 含连续空白时取第一段（如「鱼 建议新手…」）
  const firstToken = candidate.split(/\s+/)[0]
  if (firstToken && firstToken.length <= 10) candidate = firstToken
  // 去掉结尾的冒号/顿号/连接词
  candidate = candidate
    .replace(/[：:、\s]+$/g, '')
    .replace(/^(还有|以及|外加|另需|需要)/, '')
    .replace(/[的之]$/g, '')
    .trim()
  if (!candidate || candidate.length > 16) return ''
  if (NAME_REJECT_REGEX.test(candidate)) return ''
  return candidate
}

/**
 * 判断一个名称是否像「食材」（用于计算章节兜底条目与字典生成，过滤说明性长句）。
 * 规则保持克制：只挡明显是句子/说明/多选项/品牌词的情况。
 */
export function isPlausibleIngredientName(name) {
  const value = String(name || '').trim()
  if (!value) return false
  if (value.length > 10) return false
  if (/[。！？；：，、/\\*()（）[\]【】]/.test(value)) return false
  if (
    /(或|如果|基于|建议|通常|用量|热量|份量|成正比|拳头|牌子|准备|放入|觉得|含有|特有|二选一|制成|左右|以上|以下)/.test(
      value,
    )
  )
    return false
  if (/等.+类/.test(value)) return false
  if (/^(淹|鉴于|食材|其中|根据|所有|每|各种|两种|三种)/.test(value)) return false
  if (value.endsWith('的')) return false
  return true
}

/**
 * 把「西红柿、鸡蛋」这类合并条目拆成多个食材名；
 * 只按顿号拆（不拆「葱姜蒜」这种无分隔写法）。
 */
export function splitIngredientNames(name) {
  const cleaned = baseIngredientName(name)
  if (!cleaned) return []
  const parts = cleaned
    .split('、')
    .map((part) => part.trim())
    .filter(Boolean)
  // 每个子项都要像食材，否则保留整体（避免把说明文字拆碎）
  if (
    parts.length > 1 &&
    parts.every((part) => part.length <= 16 && !NAME_REJECT_REGEX.test(part))
  ) {
    return parts
  }
  return [cleaned]
}

/**
 * 解析一份用量文本为结构化数量。
 * 输入示例：`1 个（约 180g） * 份数`、`4ml * 鸡蛋/个`、`1.5-2g * 份数`、`300g`、`少许`
 * 输出：{ amount, unit, amountText, supported }
 *   - amount/unit 为项目可用口径（g/ml/个/根/只/片/把），解析失败为 null
 *   - amountText 始终保留原始文本，供 UI 展示
 */
export function parseAmount(rawText) {
  const amountText = cleanInline(rawText)
  if (!amountText) return null

  // 1. 括号里的克数/毫升数优先（HowToCook 常用「1 个（约 180g）」表达）
  const paren = amountText.match(/[（(]\s*约?\s*(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)\s*[)）]/i)
  if (paren) {
    const num = Number(paren[1])
    const unitRaw = paren[2]
    const unit = /ml|毫升/i.test(unitRaw) ? 'ml' : 'g'
    if (Number.isFinite(num)) {
      return { amount: Math.round(num), unit, unitRaw, amountText, supported: true }
    }
  }

  // 2. 常见「数值[-数值] 单位」，例如 1.5-2g、4ml、1 个、半勺、两片
  const match = amountText.match(
    /(\d+(?:\.\d+)?|[一二三四五六七八九十半两]+)(?:\s*[-~～至]\s*(\d+(?:\.\d+)?|[一二三四五六七八九十半两]+))?\s*(g|克|kg|千克|公斤|斤|两|ml|毫升|L|升|个|根|只|片|把|颗|枚|瓣|支|条|朵|粒|块|张|勺|茶匙|汤匙|杯|份|碗|盒|袋|包)/i,
  )
  if (!match) return { amount: null, unit: null, unitRaw: null, amountText, supported: false }

  const first = parseChineseNumber(match[1])
  const second = match[2] === undefined ? first : parseChineseNumber(match[2])
  if (!Number.isFinite(first) || !Number.isFinite(second)) {
    return { amount: null, unit: null, unitRaw: match[3], amountText, supported: false }
  }
  const rawUnit = match[3]
  const value = (first + second) / 2 // 区间取中值，避免极端值

  // 重量：统一归到 g（取整，遵循项目「整数克」约定）
  if (WEIGHT_FACTORS[rawUnit] !== undefined) {
    return {
      amount: Math.round(value * WEIGHT_FACTORS[rawUnit]),
      unit: 'g',
      unitRaw: rawUnit,
      amountText,
      supported: true,
    }
  }
  // 体积：统一归到 ml
  if (VOLUME_FACTORS[rawUnit] !== undefined) {
    return {
      amount: Math.round(value * VOLUME_FACTORS[rawUnit]),
      unit: 'ml',
      unitRaw: rawUnit,
      amountText,
      supported: true,
    }
  }
  // 个数类：项目可合并的单位向上取整；其余只展示不结构化（走按需购买）
  if (COUNT_UNITS.includes(rawUnit)) {
    return {
      amount: Math.ceil(value),
      unit: rawUnit,
      unitRaw: rawUnit,
      amountText,
      supported: true,
    }
  }
  if (UNSUPPORTED_COUNT_UNITS.includes(rawUnit)) {
    return { amount: null, unit: null, unitRaw: rawUnit, amountText, supported: false }
  }
  return { amount: null, unit: null, unitRaw: rawUnit, amountText, supported: false }
}

/**
 * 根据原料在「计算」中出现的单位，推断食材基准单位。
 * 规则：ml 类出现 → ml；个数类出现且没有 g/ml → 个；否则 g。
 */
export function guessUnitBaseFromUnits(units) {
  const list = units.filter(Boolean)
  const hasVolume = list.some((u) => ['ml', '毫升', 'L', '升'].includes(u))
  const hasWeight = list.some((u) => ['g', '克', 'kg', '千克', '斤', '两'].includes(u))
  const countHits = list.filter((u) =>
    ['个', '根', '只', '片', '把', '颗', '枚', '瓣', '支', '条', '朵', '粒', '块', '张'].includes(
      u,
    ),
  ).length
  if (hasVolume && !hasWeight) return 'ml'
  if (hasWeight) return 'g'
  if (countHits > 0) return '个'
  return 'g'
}

/** 判断文本是否为「可选/按口味」原料 */
export function isOptionalText(text) {
  const t = String(text || '')
  return /可选|可加|按需|依据个人|根据个人|喜欢|不放|随意|点缀|装饰|增香/.test(t)
}

/** 拆分顿号/逗号分隔的名称列表 */
export function splitNames(text) {
  return String(text || '')
    .split(/[、,，;；/]/)
    .map((s) => cleanInline(s))
    .filter(Boolean)
}

/** 是否像厨具/器皿（HowToCook 原料清单里混有工具） */
export function isToolName(name, toolKeywords) {
  const n = baseIngredientName(name)
  return toolKeywords.some((k) => n.includes(k))
}

/**
 * 按关键词推断食材品类 id（用于新食材归类）。
 * 顺序即优先级：水果 → 蛋奶 → 水产 → 肉禽 → 主食 → 调味 → 蔬菜。
 * 命中不了返回 null（调用方兜底到「其他」，id 7）。
 */
export function guessCategoryFromKeywords(name) {
  const n = baseIngredientName(name)
  if (!n) return null
  for (const rule of CATEGORY_KEYWORDS) {
    if (rule.keywords.some((keyword) => n.includes(keyword))) {
      return ING_CATEGORY[rule.category].id
    }
  }
  return null
}
