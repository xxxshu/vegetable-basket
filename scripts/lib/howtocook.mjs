/**
 * R0 数据底座 · HowToCook Markdown 解析器
 * 输入：F:\cook-refs\HowToCook\dishes/**\/*.md（374 篇菜谱 + 1 个模板）
 * 输出：结构化菜谱对象（标题/简介/难度/卡路里/分节内容/步骤/原料/工具/计算条目）
 *
 * 说明：HowToCook 的结构由 CI 强制（4 个 H2 顺序固定），这里按 H2/H3 状态机解析，
 * 不引任何 Markdown 解析库（零新增依赖、构建期执行）。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { HOWTOCOOK_DISHES_ROOT, TOOL_KEYWORDS } from './constants.mjs'
import {
  baseIngredientName,
  cleanInline,
  extractAmountText,
  extractIngredientName,
  isOptionalText,
  isToolName,
  splitIngredientNames,
} from './units.mjs'

// HowToCook 固定 4 个二级章节（解析时用于识别原料/计算/操作）
const SECTION_INGREDIENTS = '必备原料和工具'
const SECTION_CALC = '计算'
const SECTION_STEPS = '操作'

/** 递归收集 dishes 下的菜谱 md（排除 template 模板目录） */
export function collectDishFiles(root = HOWTOCOOK_DISHES_ROOT) {
  const files = []
  walk(root)
  files.sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-Hans-CN'))
  return files

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'template') continue // 模板不是菜谱
        walk(abs)
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const relPath = relative(root, abs).replace(/\\/g, '/')
        const parts = relPath.split('/')
        const categoryDir = parts[0]
        // 目录名与文件名同名时折叠成「分类/菜名」，便于和 cook 的 link 对齐
        const mdPath = relPath.replace(/\.md$/, '')
        const segments = mdPath.split('/')
        const last = segments[segments.length - 1]
        const prev = segments[segments.length - 2]
        const dishKey = last === prev ? segments.slice(0, -1).join('/') : mdPath
        files.push({ absPath: abs, relPath, categoryDir, dishKey })
      }
    }
  }
}

/** 解析单篇 HowToCook 菜谱 */
export function parseHowToCookRecipe(file) {
  const raw = readFileSync(file.absPath, 'utf8').replace(/\r\n/g, '\n')
  const lines = raw.split('\n')
  const warnings = []

  const titleLine = lines.find((line) => /^#\s+/.test(line))
  const title = cleanInline((titleLine || '').replace(/^#\s+/, '')).replace(/的做法$/, '')
  if (!title) warnings.push('缺少 H1 标题')

  const difficultyLine = lines.find((line) => line.includes('预估烹饪难度'))
  const stars = (difficultyLine || '').match(/★/g)
  const difficultyStars = stars ? Math.min(stars.length, 5) : null

  const kcalLine = lines.find((line) => line.includes('预估卡路里'))
  const kcalMatch = (kcalLine || '').match(/(\d+)\s*大卡/)
  const kcal = kcalMatch ? Number(kcalMatch[1]) : null

  // 简介：H1 之后、难度行之前的正文段落
  const titleIndex = lines.findIndex((line) => /^#\s+/.test(line))
  const difficultyIndex = lines.findIndex((line) => line.includes('预估烹饪难度'))
  const description = lines
    .slice(titleIndex + 1, difficultyIndex > titleIndex ? difficultyIndex : titleIndex + 10)
    .map((line) => cleanInline(line))
    .filter(Boolean)
    .join(' ')

  const sections = parseSections(lines)
  const tools = parseTools(sections)
  const ingredients = parseIngredients(sections)
  const calcEntries = parseCalcEntries(sections)
  const steps = parseSteps(sections)
  const timeMin = parseTimeMinutes(description)
  const images = collectImages(raw)

  if (!sections.some((section) => section.title === SECTION_INGREDIENTS))
    warnings.push('缺少原料章节')
  if (!sections.some((section) => section.title === SECTION_STEPS)) warnings.push('缺少操作章节')
  if (steps.length === 0) warnings.push('未解析到步骤')

  return {
    relPath: file.relPath,
    dir: dirname(file.absPath),
    dishKey: file.dishKey,
    categoryDir: file.categoryDir,
    title,
    description,
    difficultyStars,
    kcal,
    timeMin,
    sections,
    steps,
    ingredients,
    calcEntries,
    tools,
    images,
    warnings,
  }
}

/** 解析所有 HowToCook 菜谱 */
export function parseAllHowToCook() {
  const files = collectDishFiles()
  return files.map((file) => parseHowToCookRecipe(file))
}

/** 把全部行按 H2/H3 切成 sections（blocks 保留段落/列表/表格/小标题） */
function parseSections(lines) {
  const sections = []
  let currentSection = null
  let currentSub = ''
  let inCodeFence = false
  let index = 0

  while (index < lines.length) {
    const line = lines[index]
    const trimmed = line.trim()

    // 跳过 H1 与标题后的元信息行
    if (/^#\s+/.test(line) || /预估烹饪难度|预估卡路里/.test(line)) {
      index += 1
      continue
    }
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence
      index += 1
      continue
    }
    if (inCodeFence) {
      index += 1
      continue
    }
    if (/^##\s+/.test(trimmed)) {
      currentSection = { title: cleanInline(trimmed.replace(/^##\s+/, '')), blocks: [] }
      sections.push(currentSection)
      currentSub = ''
      index += 1
      continue
    }
    if (!currentSection) {
      index += 1
      continue
    }
    if (/^###\s+/.test(trimmed)) {
      currentSub = cleanInline(trimmed.replace(/^###\s+/, ''))
      currentSection.blocks.push({ type: 'heading', level: 3, text: currentSub })
      index += 1
      continue
    }
    if (!trimmed) {
      index += 1
      continue
    }
    if (trimmed.startsWith('|')) {
      // 表格：连续以 | 开头的行
      const tableLines = []
      while (index < lines.length && /^\s*\|/.test(lines[index])) {
        tableLines.push(lines[index])
        index += 1
      }
      const table = parseTable(tableLines)
      if (table) currentSection.blocks.push({ type: 'table', ...table })
      continue
    }
    if (/^([-*+])\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const ordered = /^\d+\.\s+/.test(trimmed)
      const items = []
      while (index < lines.length) {
        const itemLine = lines[index]
        if (!itemLine.trim()) {
          index += 1
          // 空行后若还是列表则继续（HowToCook 列表偶有空行）
          if (index < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[index])) continue
          break
        }
        const itemMatch = itemLine.match(/^\s*([-*+]|\d+\.)\s+(.*)$/)
        if (!itemMatch) {
          // 缩进的续行：并入上一条
          if (items.length > 0) items[items.length - 1] += `；${cleanInline(itemLine)}`
          index += 1
          continue
        }
        items.push(cleanInline(itemMatch[2]))
        index += 1
      }
      if (items.length > 0) {
        currentSection.blocks.push({ type: 'list', ordered, items, sub: currentSub })
      }
      continue
    }
    // 普通段落（含引用块）：合并连续非空行
    const paragraphLines = []
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^(#|\||[-*+]\s|\d+\.\s|```)/.test(lines[index].trim())
    ) {
      paragraphLines.push(lines[index].replace(/^>\s*/, ''))
      index += 1
    }
    const paragraph = cleanInline(paragraphLines.join(' '))
    // HowToCook 每篇结尾固定语（“如果您遵循本指南…”）对用户没有价值，R3 起不进入展示数据
    if (paragraph && !/如果您遵循本指南/.test(paragraph)) {
      currentSection.blocks.push({ type: 'paragraph', text: paragraph })
    } else if (!paragraph) {
      index += 1
    }
  }

  return sections
}

/** 解析 Markdown 表格为 { header, rows } */
function parseTable(tableLines) {
  const rows = tableLines
    .map((line) => line.trim())
    .map((line) => line.replace(/^\|/, '').replace(/\|$/, ''))
    .map((line) => line.split('|').map((cell) => cleanInline(cell)))
    .filter((cells) => cells.some((cell) => cell))
  if (rows.length === 0) return null
  const header = rows[0]
  const body = rows.slice(1).filter((cells) => !cells.every((cell) => /^:?-{2,}:?$/.test(cell)))
  return { header, rows: body }
}

/** 解析原料清单（只负责「必备原料和工具」章节；工具单独返回） */
function parseIngredients(sections) {
  const ingredients = []
  const byName = new Map()
  const section = sections.find((item) => item.title === SECTION_INGREDIENTS)
  if (!section) return ingredients

  let subsection = ''
  for (const block of section.blocks) {
    if (block.type === 'heading') {
      subsection = block.text
      continue
    }
    if (block.type !== 'list') continue
    for (const rawItem of block.items) {
      const item = cleanInline(rawItem)
      if (!item) continue
      // 工具：不作为食材（但如果在「### 可选工具」里也忽略）
      if (isToolName(baseIngredientName(item), TOOL_KEYWORDS)) continue
      const names = splitIngredientNames(extractIngredientName(item) || '')
      if (names.length === 0) continue
      const optional = isOptionalText(item) || /可选|进阶|替代|其他/.test(subsection)
      for (const name of names) {
        if (byName.has(name)) {
          if (optional) byName.get(name).optional = true
          continue
        }
        const entry = {
          name,
          optional,
          amountText: extractAmountText(item),
        }
        byName.set(name, entry)
        ingredients.push(entry)
      }
    }
  }
  return ingredients
}

/** 从「### 工具」等小节解析工具清单（供详情展示） */
function parseTools(sections) {
  const tools = new Set()
  for (const section of sections) {
    let inToolSub = false
    for (const block of section.blocks) {
      if (block.type === 'heading') {
        inToolSub = /工具|器皿|设备/.test(block.text)
        continue
      }
      if (!inToolSub || block.type !== 'list') continue
      for (const item of block.items) {
        const name = baseIngredientName(item)
        if (isCleanToolName(name)) tools.add(name)
      }
    }
  }
  // 原料章节里混入的工具也并入（按关键词判断）
  for (const section of sections) {
    if (section.title !== SECTION_INGREDIENTS) continue
    for (const block of section.blocks) {
      if (block.type !== 'list') continue
      for (const item of block.items) {
        const name = baseIngredientName(item)
        if (isToolName(name, TOOL_KEYWORDS) && isCleanToolName(name)) tools.add(name)
      }
    }
  }
  return [...tools]
}

/** 工具名过滤：挡掉说明性长句（工具小节里偶有「硬质炒勺，用于…」） */
function isCleanToolName(name) {
  if (!name || name.length > 16) return false
  if (/[。！？，,：:；;]/.test(name)) return false
  if (/^(注|备注|提示|说明)/.test(name)) return false
  return true
}

/**
 * 解析「计算」章节的「名称 + 用量」条目。
 * 兼容多种写法：`名称 = 用量`、`名称 用量`、`名称，说明 用量`、表格里的「1 份」列。
 * 名称里含顿号（如「姜、蒜瓣、干辣椒」）时会拆成多个条目。
 */
function parseCalcEntries(sections) {
  const section = sections.find((item) => item.title === SECTION_CALC)
  if (!section) return []
  const entries = []
  const pushEntry = (rawName, rawAmount, optional) => {
    const amountText = cleanInline(rawAmount || extractAmountText(rawName || ''))
    const names = splitIngredientNames(extractIngredientName(rawName || '') || '')
    for (const name of names) {
      entries.push({ name, amountText, optional })
    }
  }
  for (const block of section.blocks) {
    if (block.type === 'list') {
      for (const item of block.items) {
        const name = extractIngredientName(item)
        if (!name) continue
        pushEntry(name, extractAmountText(item), isOptionalText(item))
      }
    } else if (block.type === 'table') {
      // 表格：第一列为原料名，第二列为「1 份」用量
      for (const row of block.rows) {
        if (row.length < 2) continue
        const name = extractIngredientName(row[0])
        if (!name) continue
        pushEntry(name, row[1], false)
      }
    } else if (block.type === 'paragraph') {
      // 段落文本里若出现明确的「名称 数值 单位」，也拆一条（仅在有数字用量时）
      const amountText = extractAmountText(block.text)
      const name = extractIngredientName(block.text)
      if (name && amountText) pushEntry(name, amountText, false)
    }
  }
  return entries
}

/** 从操作章节解析步骤（有序/无序列表；H3 作为分组标题） */
function parseSteps(sections) {
  const stepSection = sections.find((item) => item.title === SECTION_STEPS)
  if (!stepSection) return []
  const steps = []
  let group = ''
  for (const block of stepSection.blocks) {
    if (block.type === 'heading') {
      group = block.text
      continue
    }
    if (block.type !== 'list') continue
    for (const item of block.items) {
      const content = cleanInline(item)
      if (!content) continue
      steps.push({ order: steps.length + 1, content, durationMin: null, group })
    }
  }
  return steps
}

/** 从简介中解析耗时（分钟）；识别「约 15 分钟」「1 至 2 小时」 */
function parseTimeMinutes(description) {
  if (!description) return null
  const hourMatch = description.match(/(\d+(?:\.\d+)?)\s*(?:个)?\s*(?:小时|h\b)/i)
  const minuteMatch = description.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min\b)/i)
  if (hourMatch) {
    const hours = Number(hourMatch[1])
    if (Number.isFinite(hours)) return Math.round(hours * 60)
  }
  if (minuteMatch) {
    const minutes = Number(minuteMatch[1])
    if (Number.isFinite(minutes)) return Math.round(minutes)
  }
  return null
}

/** 收集正文中的图片引用（仅用于 R0R3 的封面补齐；按行解析以支持文件名里的括号） */
function collectImages(raw) {
  const images = []
  for (const line of raw.split('\n')) {
    // 整行图片语法：![alt](path)；路径可能包含中文/括号/空格
    const match = line.trim().match(/^!\[[^\]]*\]\((.+)\)\s*$/)
    if (!match) continue
    const src = match[1].trim()
    if (!src || /^https?:/i.test(src)) continue
    images.push(src)
  }
  return images
}
