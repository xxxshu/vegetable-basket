<!-- 本周采购：独立勾选、编辑与完成采购。 -->
<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { ArrowRight, DocumentCopy, Download, Plus, RefreshRight } from '@element-plus/icons-vue'

import { getIngredients } from '@/api/dict'
import EmptyState from '@/components/EmptyState.vue'
import { usePlanClock } from '@/composables/usePlanClock'
import { useShoppingStore } from '@/stores'
import { STORAGE_METHODS, UNITS } from '@/utils/constants'
import { formatWeekRange } from '@/utils/date'
import { exportElementToPdf } from '@/utils/exportPdf'
import { canMerge } from '@/utils/unit'

const store = useShoppingStore()
const { today, weekStart } = usePlanClock()
const rangeText = computed(() => formatWeekRange(weekStart.value))
// 分开记录列表读取、数据库写入和导出，不把导出中的页面误判为正在保存清单。
const loadFailed = ref(false)
const loading = ref(true)
const writing = ref(false)
const exporting = ref(false)
const printRef = ref(null)
const ingredientOptions = ref([])
const editVisible = ref(false)
const completionVisible = ref(false)
const edit = reactive({ item: null, ingredientId: null, unit: '', amount: undefined, note: '' })
const completionRows = ref([])

// 已补数量的行由服务端移回所属分类，未知项仍保留一个单独的分组。
const groups = computed(() => {
  const list = store.purchaseList
  if (!list) return []
  const unknown = list.unmergeableGroup
  return unknown.items.length
    ? [...list.groups, { ...unknown, categoryId: 'unknown' }]
    : list.groups
})
// 从服务端回传的 checked 得出勾选项；这里不另存第二份勾选状态。
const selected = computed(() =>
  groups.value.flatMap((group) => group.items.filter((item) => item.checked)),
)
const needsAmount = computed(() => completionRows.value.some((item) => item.needsAmount))
const manualIngredient = computed(() =>
  ingredientOptions.value.find((item) => item.id === edit.ingredientId),
)
const unitOptions = computed(() => {
  if (edit.item || !manualIngredient.value) return UNITS
  return UNITS.filter((unit) => canMerge(unit, manualIngredient.value.unitBase))
})

/** 读取当前周并按服务端提示首次生成；读取失败不能当成清单不存在。 */
async function loadAll() {
  // 捕获本次日期，旧日期的读取不能关闭新请求的加载状态。
  const day = today.value
  loading.value = true
  loadFailed.value = false
  try {
    let loaded = await store.fetchPurchaseList(weekStart.value)
    if (day !== today.value) return
    if (loaded && store.canGenerate) loaded = await store.generate()
    if (day === today.value) loadFailed.value = !loaded
  } catch {
    // 请求层已显示具体原因，页面保留重试入口。
    if (day === today.value) loadFailed.value = true
  } finally {
    if (day === today.value) loading.value = false
  }
}

// 第一次进入和北京时间变日都重读；跨周不沿用上周抽屉或勾选快照。
watch(today, loadAll, { immediate: true })
watch(weekStart, () => {
  editVisible.value = false
  completionVisible.value = false
})

/**
 * 把用户的新选择交给服务端；响应前仍呈现上次已保存值。
 * @param {object} item 当前采购行
 * @param {Event} event 原生复选框 change 事件
 * @returns {Promise<void>} 请求成功后由 store 替换清单，失败维持旧状态
 */
async function toggleItem(item, event) {
  const input = event.target
  const checked = input.checked
  // 原生 change 已经改变勾选外观，先还原；真正成功后再由响应式数据驱动外观。
  input.checked = item.checked
  if (writing.value) return
  writing.value = true
  try {
    await store.updatePurchaseItem(item, { checked })
  } catch {
    // 保留原状态，错误由请求层提示。
  } finally {
    writing.value = false
  }
}

/**
 * 把已知数量和单位复制到草稿，避免没点保存就改变列表。
 * @param {object} item 选中的采购行
 * @returns {void} 打开编辑抽屉；不提交请求
 */
function openEdit(item) {
  if (writing.value) return
  Object.assign(edit, {
    item,
    ingredientId: null,
    unit: UNITS.includes(item.unit) ? item.unit : '',
    amount: item.isUnknownAmount || !(item.amount > 0) ? undefined : item.amount,
    note: '',
  })
  editVisible.value = true
}

/** 手动添加不要求先排餐；字典只在需要时加载，失败可关闭后重试。 */
async function openManual() {
  Object.assign(edit, { item: null, ingredientId: null, amount: undefined, unit: '', note: '' })
  editVisible.value = true
  if (ingredientOptions.value.length) return
  try {
    ingredientOptions.value = await getIngredients()
  } catch {
    // 不用错误数据填充选项；请求层会反馈加载失败。
  }
}

/** 新选食材时带出字典的基准单位，已有行的编辑不重新套用字典单位。 */
function chooseIngredient() {
  edit.unit = manualIngredient.value?.unitBase ?? ''
}

/** 保存抽屉的本地草稿；取消时不发请求。 */
async function saveEdit() {
  if (writing.value) return
  if (!edit.item && !edit.ingredientId) return ElMessage.warning('请选择食材')
  if (!Number.isInteger(edit.amount) || edit.amount < 1 || !unitOptions.value.includes(edit.unit))
    return ElMessage.warning('请输入正整数数量并选择单位')
  writing.value = true
  try {
    const data = { amount: edit.amount, unit: edit.unit }
    if (edit.item) await store.updatePurchaseItem(edit.item, data)
    else await store.addPurchaseItem({ ...data, ingredientId: edit.ingredientId, note: edit.note })
    editVisible.value = false
  } catch {
    // 保存失败保留用户输入，不显示假成功。
  } finally {
    writing.value = false
  }
}

/** 显式移除抽屉中的原食材；不会删除其他行或改变冰箱。 */
async function removeItem() {
  if (writing.value || !edit.item) return
  try {
    await ElMessageBox.confirm(`从本周采购清单移除「${edit.item.name}」？`, '移除食材', {
      type: 'warning',
      confirmButtonText: '移除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  writing.value = true
  try {
    await store.removePurchaseItem(edit.item)
    editVisible.value = false
  } catch {
    // 未能移除时保留原清单和抽屉。
  } finally {
    writing.value = false
  }
}

/** 唯一可覆盖手动修改的入口，确认前不发送重建请求。 */
async function rebuildList() {
  if (writing.value) return
  try {
    await ElMessageBox.confirm(
      '手动修改和勾选会重置，已清除的食材可能重新出现。',
      '按最新计划重建？',
      { type: 'warning', confirmButtonText: '确认重建', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  writing.value = true
  try {
    if (await store.generate(true)) ElMessage.success('已按最新计划重建')
    else loadFailed.value = true
  } catch {
    // 请求层已反馈错误，保留旧清单。
  } finally {
    writing.value = false
  }
}

/** 冻结本次所选行；调整存放方式只编辑抽屉中的副本。 */
function openCompletion() {
  if (writing.value || !selected.value.length) return
  completionRows.value = selected.value.map((item) => ({ ...item }))
  completionVisible.value = true
}

/** 有缺量的非调味行复用原行抽屉，不在完成流程内另造编辑表单。 */
function editMissing(item) {
  completionVisible.value = false
  openEdit(item)
}

/**
 * 仅清除或入库后清除，仍由服务端校验这批项是否都保持勾选。
 * @param {'clear'|'pantry'} mode 用户选中的完成方式
 * @returns {Promise<void>} 成功关闭抽屉并显示结果，失败不移除本地条目
 */
async function complete(mode) {
  if (writing.value || (mode === 'pantry' && needsAmount.value)) return
  writing.value = true
  try {
    // 只提交行 ID 和存放选择，数量和勾选状态从数据库取，不能以抽屉快照为准。
    const items = completionRows.value.map(({ id, storageMethod }) => ({ id, storageMethod }))
    const result = await store.completePurchase(mode, items)
    completionVisible.value = false
    ElMessage.success(
      result.storedCount
        ? `已入库 ${result.storedCount} 项，清除 ${result.clearedCount} 项`
        : `已清除 ${result.clearedCount} 项`,
    )
  } catch {
    // 并发冲突或入库失败时不做本地清除。
  } finally {
    writing.value = false
  }
}

/** 生成当前采购清单的纯文本，复制内容与屏幕分组一致。 */
function buildListText() {
  const lines = ['家庭菜篮子 · 采购清单', `周期：${rangeText.value}`, '']
  groups.value.forEach((group) => {
    lines.push(`【${group.categoryName}】`)
    group.items.forEach((item) => {
      const source = item.sources.length ? `（来源：${item.sources.join('、')}）` : ''
      lines.push(`${item.checked ? '[已购] ' : ''}${item.name}  ${item.display}${source}`)
    })
  })
  lines.push('', `共 ${store.purchaseItemCount} 项`)
  return lines.join('\n')
}

/** 兜底复制：老浏览器没有 Clipboard API 时用隐藏 textarea + execCommand */
function fallbackCopy(text) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()
  const copied = document.execCommand('copy')
  document.body.removeChild(textarea)
  return copied
}

/** 复制采购清单文本到剪贴板 */
async function handleCopy() {
  const text = buildListText()
  if (!store.purchaseItemCount) {
    ElMessage.warning('当前没有可复制的采购清单')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('采购清单已复制到剪贴板')
  } catch {
    // 剪贴板权限被拒时走兜底方案
    if (fallbackCopy(text)) ElMessage.success('采购清单已复制到剪贴板')
    else ElMessage.error('复制失败，请手动选择文本复制')
  }
}

/** 导出采购清单为 PDF（离屏打印区域 → html2canvas → jsPDF） */
async function handleExportPdf() {
  if (!printRef.value) return
  exporting.value = true
  try {
    // 先让离屏打印区反映本次清单，再把真实 DOM 交给 PDF 工具。
    await nextTick()
    await exportElementToPdf(printRef.value, `采购清单-${weekStart.value}.pdf`)
    ElMessage.success('PDF 已导出')
  } catch (error) {
    console.warn('[采购清单] PDF 导出失败：', error)
    ElMessage.error('PDF 导出失败，请重试')
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <section class="shopping-page">
    <!-- 标题、周范围以及随时可用的手动添加。 -->
    <header class="page-heading shopping-heading">
      <div>
        <h1 class="page-title">采购清单</h1>
        <p class="shopping-range">{{ rangeText }}</p>
      </div>
      <div class="shopping-tools">
        <el-tooltip content="复制清单" :disabled="!store.purchaseItemCount">
          <el-button
            :icon="DocumentCopy"
            :disabled="!store.purchaseItemCount"
            aria-label="复制清单"
            @click="handleCopy"
          />
        </el-tooltip>
        <el-tooltip content="导出 PDF" :disabled="!store.purchaseItemCount">
          <el-button
            :icon="Download"
            :disabled="!store.purchaseItemCount"
            :loading="exporting"
            aria-label="导出 PDF"
            @click="handleExportPdf"
          />
        </el-tooltip>
        <el-button :icon="Plus" :disabled="loading || writing || loadFailed" @click="openManual"
          >添加食材</el-button
        >
      </div>
    </header>

    <!-- 读取失败和确实没有采购项分开；只有已保存清单才显示重建。 -->
    <el-skeleton v-if="loading" animated :rows="6" />
    <EmptyState
      v-else-if="loadFailed"
      description="暂时无法读取采购清单"
      action-text="重新加载"
      @action="loadAll"
    />
    <template v-else>
      <!-- 服务端标记来源变化后只提示重建，不能自动覆盖已勾选或手动改过的清单。 -->
      <aside v-if="store.needsRebuild" class="shopping-rebuild">
        <span>本周待做计划与清单不一致，已保留当前采购项。</span>
        <el-button :icon="RefreshRight" :disabled="writing" @click="rebuildList"
          >按最新计划重建</el-button
        >
      </aside>
      <!-- 已有空清单可能是处理完了；没有清单才属于未初始化。 -->
      <EmptyState
        v-if="!store.purchaseItemCount"
        :description="
          store.purchaseList ? '当前没有待处理的采购项' : '本周没有待做计划，可以手动添加采购食材'
        "
      />

      <!-- 已知品类和未知用量共用一组行；勾选与行编辑是独立的可聚焦控件。 -->
      <div v-else class="shopping-groups">
        <section v-for="group in groups" :key="group.categoryId" class="shopping-group">
          <header class="shopping-group-head">
            <h2>{{ group.categoryName }}</h2>
            <span>{{ group.items.length }} 项</span>
          </header>
          <ul class="shopping-rows">
            <li
              v-for="item in group.items"
              :key="item.id"
              class="shopping-row"
              :class="{ 'is-checked': item.checked }"
            >
              <label class="shopping-check" @click.stop>
                <input
                  :aria-label="`已购：${item.name}`"
                  type="checkbox"
                  :checked="item.checked"
                  :disabled="writing"
                  @change="toggleItem(item, $event)"
                />
              </label>
              <button
                class="shopping-item"
                type="button"
                :disabled="writing"
                :aria-label="`编辑：${item.name}`"
                @click="openEdit(item)"
              >
                <span class="shopping-item-info">
                  <span class="shopping-name">{{ item.name }}</span>
                  <span v-if="item.sources.length" class="shopping-source"
                    >来源：{{ item.sources.join('、') }}</span
                  >
                </span>
                <span class="shopping-amount">{{ item.display }}</span>
                <el-icon aria-hidden="true"><ArrowRight /></el-icon>
              </button>
            </li>
          </ul>
        </section>
      </div>
    </template>

    <!-- 向屏幕阅读器和用户同步报告已选数，零项时禁用完成。 -->
    <footer v-if="!loading && !loadFailed" class="shopping-footer">
      <span aria-live="polite"
        >已选 <strong>{{ selected.length }}</strong> / {{ store.purchaseItemCount }} 项</span
      >
      <el-button type="primary" :disabled="!selected.length || writing" @click="openCompletion">
        完成采购（{{ selected.length }}）
      </el-button>
    </footer>

    <!-- 行编辑只显示数量和单位；手动创建时才选择食材。 -->
    <el-drawer
      v-model="editVisible"
      :title="edit.item ? edit.item.name : '添加食材'"
      direction="btt"
      size="auto"
      append-to-body
      destroy-on-close
      class="shopping-drawer"
      :show-close="!writing"
      :close-on-click-modal="!writing"
      :close-on-press-escape="!writing"
    >
      <el-form label-position="top" @submit.prevent="saveEdit">
        <el-form-item v-if="!edit.item" label="食材">
          <el-select
            v-model="edit.ingredientId"
            filterable
            placeholder="搜索食材"
            @change="chooseIngredient"
          >
            <el-option
              v-for="item in ingredientOptions"
              :key="item.id"
              :label="item.name"
              :value="item.id"
            />
          </el-select>
        </el-form-item>
        <div class="shopping-edit-fields">
          <el-form-item label="数量">
            <el-input-number v-model="edit.amount" :controls="false" placeholder="填写数量" />
          </el-form-item>
          <el-form-item label="单位">
            <el-select v-model="edit.unit" placeholder="选择单位">
              <el-option v-for="unit in unitOptions" :key="unit" :label="unit" :value="unit" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item v-if="!edit.item" label="备注（选填）">
          <el-input v-model="edit.note" maxlength="300" />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="shopping-drawer-actions">
          <el-button v-if="edit.item" type="danger" plain :disabled="writing" @click="removeItem"
            >移除</el-button
          >
          <el-button v-else :disabled="writing" @click="editVisible = false">取消</el-button>
          <el-button type="primary" :loading="writing" @click="saveEdit">保存</el-button>
        </div>
      </template>
    </el-drawer>

    <!-- 完成抽屉只列本次所选；入库量来自食材行，存放方式在提交前可修改。 -->
    <el-drawer
      v-model="completionVisible"
      :title="`完成采购（${completionRows.length} 项）`"
      direction="btt"
      size="auto"
      append-to-body
      destroy-on-close
      class="shopping-drawer"
      :show-close="!writing"
      :close-on-click-modal="!writing"
      :close-on-press-escape="!writing"
    >
      <!-- 缺量只阻止入库，不阻止仅清除；调味从始至终不入库。 -->
      <p v-if="needsAmount" class="shopping-drawer-hint">
        补齐标注的数量与单位后才能加入冰箱，也可以仅清除已购项。
      </p>
      <ul class="shopping-completion-list">
        <!-- 逐行展示打开抽屉时勾选的批次候选，最终以服务端校验为准。 -->
        <li v-for="item in completionRows" :key="item.id" class="shopping-completion-row">
          <div class="shopping-item-info">
            <strong>{{ item.name }}</strong>
            <span class="shopping-source">{{
              item.isCondiment ? '调味 · 不入库' : item.display
            }}</span>
          </div>
          <el-button v-if="item.needsAmount" :disabled="writing" @click="editMissing(item)"
            >补填数量</el-button
          >
          <div v-else-if="!item.isCondiment" class="shopping-storage">
            <span>{{ item.hasStorageAdvice ? '存放方式（建议）' : '存放方式（默认可改）' }}</span>
            <el-select
              v-model="item.storageMethod"
              :aria-label="`${item.name}的存放方式`"
              :disabled="writing"
            >
              <el-option
                v-for="(label, method) in STORAGE_METHODS"
                :key="method"
                :label="label"
                :value="method"
              />
            </el-select>
          </div>
        </li>
      </ul>
      <template #footer>
        <div class="shopping-drawer-actions">
          <el-button :disabled="writing" @click="complete('clear')">仅清除已购</el-button>
          <el-button type="primary" :disabled="needsAmount || writing" @click="complete('pantry')"
            >加入食材并清除</el-button
          >
        </div>
      </template>
    </el-drawer>

    <!-- 复制/PDF 保留；打印内容不含核算、金额，也不暴露为页面标题。 -->
    <div v-if="store.purchaseItemCount" ref="printRef" class="shopping-print" aria-hidden="true">
      <h2>家庭菜篮子 · 采购清单</h2>
      <p>周期：{{ rangeText }} · 共 {{ store.purchaseItemCount }} 项</p>
      <table>
        <thead>
          <tr>
            <th>食材</th>
            <th>数量</th>
            <th>采购状态</th>
          </tr>
        </thead>
        <tbody v-for="group in groups" :key="group.categoryId">
          <tr>
            <th colspan="3">{{ group.categoryName }}</th>
          </tr>
          <tr v-for="item in group.items" :key="item.id">
            <td>{{ item.name }}</td>
            <td>{{ item.display }}</td>
            <td>{{ item.checked ? '已购' : '待购' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped lang="scss">
// 页面底部给采购操作和移动端导航留出独立空间。
.shopping-page {
  padding-bottom: 96px;
}

// 周范围在标题下自然排列，工具组可在窄屏另起一行。
.shopping-heading {
  align-items: flex-start;
  flex-wrap: wrap;
}
// 周期是切换到新一周时的范围提示，不与标题争主次。
.shopping-range {
  margin: $spacing-xs 0 0;
  color: $text-regular;
  font-size: $font-size-sm;
}
// 三个辅助操作在窄屏可以换行，不挤压日期或影响底部主要动作。
.shopping-tools {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm;
}
// 重置组件默认按钮间距，工具组统一使用 gap。
.shopping-tools :deep(.el-button + .el-button) {
  margin-left: 0;
}
// 图标工具保留统一的指针命中区域。
.shopping-tools :deep(.el-button) {
  min-width: 44px;
  min-height: 40px;
}

// 重建提示单独占一行，不把次要动作和完成采购并列。
.shopping-rebuild {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: $spacing-sm;
  padding: $spacing-sm $spacing-md;
  margin-bottom: $spacing-md;
  background: $bg-white;
  border: 1px solid $border-color;
  border-radius: $radius-sm;
  color: $text-regular;
}

// 分组自上而下显示；桌面与手机都保持相同的扫描顺序和对齐线。
.shopping-groups {
  display: grid;
  gap: $spacing-md;
}
// 边界只用来识别品类，不给每个食材再包一层面板。
.shopping-group {
  min-width: 0;
  border: 4px solid $border-color-light;
  border-radius: $radius-md;
  overflow: hidden;
  background: $bg-white;
}
// 组名与计数共用基线，最后紧邻组内食材。
.shopping-group-head {
  display: flex;
  align-items: baseline;
  gap: $spacing-sm;
  padding: 10px $spacing-md;
  border-bottom: 1px solid $border-color-light;
  color: $text-secondary;
}
// 品类标题略高于计数，让用户先看见食材类别。
.shopping-group-head h2 {
  margin: 0;
  color: $text-primary;
  font-size: $font-size-md;
}
// 项数保持次要层级，不抢主操作的选中数。
.shopping-group-head span {
  font-size: $font-size-sm;
}

// 每行使用独立原生勾选和正文按钮，键盘无需通过双重点击触发编辑。
.shopping-rows,
.shopping-completion-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
// 选框占固定列，食材名可折行但不改变各组选择位置。
.shopping-row {
  display: grid;
  grid-template-columns: 48px minmax(0, 1fr);
  min-height: 50px;
  transition: 0.3s all;
}
.shopping-row:hover {
  background: $bg-page;
}
// 组内只用细线分隔，避免密集重复边框。
.shopping-row + .shopping-row,
.shopping-completion-row + .shopping-completion-row {
  border-top: 1px solid $border-color-light;
}
// 选框扩大可点击面积但不抢占正文编辑按钮。
.shopping-check {
  display: grid;
  place-items: center;
  min-height: 44px;
  cursor: pointer;
}
// 保持浏览器原生选中反馈和系统键盘交互。
.shopping-check input {
  width: 19px;
  height: 19px;
  margin: 0;
  accent-color: $color-primary;
  cursor: pointer;
}
// 数量与进入箭头留在右侧，长来源在左侧折行。
.shopping-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: $spacing-sm;
  padding: 8px $spacing-md 8px 0;
  border: 0;
  background: none;
  color: $text-regular;
  text-align: left;
  font: inherit;
  cursor: pointer;
  min-width: 0;
}
// 仅能编辑时反馈悬停。
.shopping-item:not(:disabled):hover .shopping-name {
  color: $color-primary;
}
// 键盘操作可分别看出当前聚焦的是勾选还是编辑。
.shopping-item:focus-visible,
.shopping-check input:focus-visible {
  outline: 2px solid $color-primary;
  outline-offset: -2px;
}
// 食材名与来源同列，过长名称不能撑出面板。
.shopping-item-info {
  display: grid;
  min-width: 0;
  gap: $spacing-xs;
  overflow-wrap: anywhere;
}
// 食材名是每行首要信息。
.shopping-name {
  color: $text-primary;
  font-size: $font-size-md;
  font-weight: 600;
}
// 次要来源仍然保留足够文字对比。
.shopping-source {
  color: $text-secondary;
  font-size: $font-size-sm;
  line-height: 1.35;
}
// 让行内数字取相同字宽，方便对比。
.shopping-amount {
  color: $text-regular;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
// 已购同时以勾选与删除线表达，不只依赖颜色。
.is-checked .shopping-name {
  color: $text-secondary;
  text-decoration: line-through;
}
// 已选项用浅底，与未买项区分但不降低点击范围。
.is-checked {
  background: $bg-page;
}

// 固定操作区和内容共边，始终保留主要按钮的点击高度。
.shopping-footer {
  position: fixed;
  z-index: 20;
  right: max(#{$spacing-lg}, calc((100% - #{$content-max-width}) / 2));
  left: max(#{$spacing-lg}, calc((100% - #{$content-max-width}) / 2));
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: $spacing-sm;
  padding: $spacing-sm $spacing-md;
  color: $text-regular;
  background: $bg-white;
  border: 1px solid $border-color;
  border-radius: $radius-md $radius-md 0 0;
}
// 固定操作按钮与抽屉页脚使用同样的触摸高度。
.shopping-footer :deep(.el-button),
.shopping-drawer-actions :deep(.el-button) {
  min-height: 44px;
}

// 抽屉与冰箱面板一致：手机全宽、桌面限宽，内容滚动且页脚常驻。
:global(.shopping-drawer.el-drawer) {
  width: min(100%, 560px);
  max-height: 90%;
  margin: 0 auto;
}
// 标题和表单之间以内容区的内边距分隔。
:global(.shopping-drawer .el-drawer__header) {
  margin-bottom: 0;
}
// 全宽抽屉在带底部手势区的手机上不遮挡操作按钮。
:global(.shopping-drawer .el-drawer__footer) {
  padding-bottom: max(16px, env(safe-area-inset-bottom));
}
// 主操作保持靠右，清除或移除不与它混排。
.shopping-drawer-actions {
  display: flex;
  justify-content: space-between;
  gap: $spacing-sm;
}
// 数量与单位相邻，用户一次扫读两个必须字段。
.shopping-edit-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: $spacing-md;
}
// 让组件输入框匹配当前列宽度。
.shopping-edit-fields :deep(.el-input-number) {
  width: 100%;
}
// 完成项左侧列数量，右侧放补填动作或存放选择。
.shopping-completion-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: $spacing-sm;
  padding: $spacing-sm 0;
}
// 每条存放选择保持同宽，不挤出右侧边缘。
.shopping-storage {
  flex: 0 0 128px;
  color: $text-regular;
  font-size: $font-size-sm;
}
// 标签与其选择框形成单个字段组。
.shopping-storage .el-select {
  margin-top: $spacing-xs;
}
// 缺量说明先于具体食材，避免把禁用误认为故障。
.shopping-drawer-hint {
  color: $color-accent;
  margin: 0 0 $spacing-md;
}

// 打印区位于视口外，导出沿用既有 HTML 转 PDF 工具。
.shopping-print {
  position: fixed;
  top: 0;
  left: -10000px;
  width: 760px;
  padding: 24px;
  color: $text-primary;
  background: $bg-white;
}
// 显式设置行高和间距，保证截图生成的表头不覆盖日期印字。
.shopping-print h2 {
  margin: 0 0 8px;
  line-height: 1.4;
}
// 打印区保持统一的正文行高，不复用面向触摸操作的界面行。
.shopping-print p {
  margin: 0 0 16px;
  line-height: 1.6;
}
// PDF 表格占满纸面区域，避免重复边框。
.shopping-print table {
  width: 100%;
  border-collapse: collapse;
}
// 输出单元格按统一左边缘排版。
.shopping-print th,
.shopping-print td {
  text-align: left;
  padding: 8px;
  border-bottom: 1px solid $border-color-light;
}
// 输出表头保留轻底色，即使打印灰度也能识别。
.shopping-print th {
  background: $bg-page;
}

// 手机缩减分组并排与页头留白，优先保留采购行的可读宽度。
@media (max-width: $bp-mobile) {
  // 手机底部操作放在导航的上方，最后一行不被遮住。
  .shopping-page {
    padding-bottom: 130px;
  }
  // 固定栏与移动页面的 16px 边距对齐。
  .shopping-footer {
    left: $spacing-md;
    right: $spacing-md;
    bottom: calc(#{$bottom-tab-height} + env(safe-area-inset-bottom));
  }
  // 手机工具按钮同样保持至少 44px 的点击高度。
  .shopping-tools :deep(.el-button) {
    min-height: 44px;
  }
}
</style>
