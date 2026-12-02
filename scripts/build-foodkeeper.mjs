// 根据人工审核清单提取少量 FoodKeeper 规则。运行时不读原表或访问外网。
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'

const raw = await readFile(new URL('./data/foodkeeper-v128.json', import.meta.url)).catch(
  (error) => {
    if (error.code !== 'ENOENT') throw error
    throw new Error('未找到本地归档 scripts/data/foodkeeper-v128.json；现有构建产物仍可直接运行')
  },
)
const sha256 = createHash('sha256').update(raw).digest('hex')
if (sha256 !== 'a2b59acee19ed03397eb9912da5a17c19dfc37e3a0e4170e49ef2e2c92ede7ca') {
  throw new Error('FoodKeeper 原始文件与已审核 v128 输入的字节校验不一致')
}

const source = JSON.parse(raw)
const table = (name) =>
  source.sheets.find((sheet) => sheet.name === name).data.map((row) => Object.assign({}, ...row))
const version = table('Version').find((row) => row.Current_Version === 'Yes')
const products = table('Product')
const byId = new Map(products.map((row) => [row.ID, row]))
const mapping = JSON.parse(
  await readFile(new URL('./data/foodkeeper-mapping.json', import.meta.url), 'utf8'),
)
const methods = { ambient: 'Pantry', chilled: 'Refrigerate', frozen: 'Freeze' }
const metrics = {
  Days: 'days',
  Weeks: 'weeks',
  Months: 'months',
  Year: 'years',
  Years: 'years',
  Hours: 'hours',
  'When Ripe': 'ripe',
  'Package use-by date': 'package',
  'Not Recommended': 'notRecommended',
  Indefinitely: 'indefinite',
}
const names = Object.create(null)
const rules = []

for (const { id, names: labels, state, base = {}, conditional = [] } of mapping) {
  const product = byId.get(id)
  if (!product || !state || !labels.length) throw new Error(`无效映射：${id}`)
  const storage = {}
  for (const [method, field] of Object.entries(methods)) {
    // 购买后字段优先；普通字段只有在人工核对适用状态后才可启用。
    const prefix = product[`DOP_${field}_Metric`] ? `DOP_${field}` : field
    const metric = product[`${prefix}_Metric`]
    if (!metric || (prefix === field && !base[method])) continue
    const kind = metrics[metric]
    const min = product[`${prefix}_Min`]
    const max = product[`${prefix}_Max`]
    if (
      !kind ||
      (['days', 'weeks', 'months', 'years', 'hours'].includes(kind) &&
        (!Number.isInteger(min) ||
          min < 0 ||
          (max !== null && (!Number.isInteger(max) || max < min))))
    ) {
      throw new Error(`无效 FoodKeeper 时长：${id}/${prefix}`)
    }
    storage[method] = {
      kind,
      min,
      max,
      field: prefix,
      note: base[method] || '',
      conditional: conditional.includes(method),
    }
  }
  if (!Object.keys(storage).length) throw new Error(`没有可用存放规则：${id}`)
  for (const label of labels) {
    if (names[label] !== undefined) throw new Error(`重复中文映射：${label}`)
    names[label] = id
  }
  rules.push({
    id,
    product: [product.Name, product.Name_subtitle].filter(Boolean).join(' · '),
    state,
    storage,
  })
}

// 分母以实际构建字典为准，调味不属于冰箱；不将同一食材的多个别名重复计数。
const dictionary = new URL('../server/db/data/ingredients/', import.meta.url)
const items = []
for (const file of (await readdir(dictionary)).sort()) {
  if (!file.endsWith('.json')) continue
  const group = JSON.parse(await readFile(new URL(file, dictionary), 'utf8'))
  if (group.categoryKey !== 'condiment') items.push(...group.items)
}
const matches = items.filter(({ name, aliases }) =>
  [name, ...(aliases || [])].some((label) => names[label] !== undefined),
)
const direct = items.filter(({ name }) => names[name] !== undefined)
const sourceInfo = {
  input: '用户提供的原始 JSON（2026-12-02 核验）',
  reference: 'https://www.fsis.usda.gov/shared/data/EN/foodkeeper.json',
  workbook: source.fileName,
  version: version.Data_Version_Number,
  modified: '2018-09-06',
  sha256,
}
const report = {
  source: sourceInfo,
  foodKeeperProducts: products.length,
  reviewedProducts: rules.length,
  reviewedChineseNames: Object.keys(names).length,
  dictionaryEntries: items.length,
  directlyMatched: direct.length,
  matchedViaReviewedAliasOnly: matches.length - direct.length,
  unmatched: items.length - matches.length,
  coveragePercent: Number(((matches.length / items.length) * 100).toFixed(2)),
  covered: matches.map(({ name }) => name),
  examples: rules.filter(({ id }) => [21, 27, 210, 248, 250, 284, 338, 662].includes(id)),
}
for (const [path, value] of [
  ['../server/db/data/foodkeeper.json', { version: sourceInfo.version, names, rules }],
  ['./data/foodkeeper-report.json', report],
]) {
  await writeFile(new URL(path, import.meta.url), `${JSON.stringify(value, null, 2)}\n`)
}
console.log(
  `[foodkeeper] 本地规则 ${rules.length}/${products.length} 条；字典 ${matches.length}/${items.length} 项（${report.coveragePercent}%），未覆盖 ${report.unmatched} 项`,
)
