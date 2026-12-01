<!--
  管理端 · 食材字典管理（S9；R7：标注来源，导入生成条目只读）
  - 列表：ProTable + 搜索（名称/别名、品类），分页
  - 新增/编辑：名称、品类、基准单位、保质期、别名
  - 删除：被菜谱 / 冰箱 / 采购清单引用时后端拒绝
  - R7：source=generated（构建期从菜谱解析生成）的条目只读，编辑/删除置灰
-->
<script setup>
import { computed, onMounted, reactive, ref } from 'vue'

import {
  createIngredient,
  deleteIngredient,
  getCategories,
  getIngredientPage,
  updateIngredient,
} from '@/api/dict'
import ProTable from '@/components/ProTable.vue'
import SearchForm from '@/components/SearchForm.vue'

// 表格 ref：增删改后 reload
const tableRef = ref(null)

// 查询条件：关键词（名称/别名）+ 品类
const filters = ref({ keyword: '', categoryId: '' })

// 食材品类下拉：来自分类字典（type=ingredient）
const categoryOptions = ref([])

// 搜索项配置：品类选项异步加载，用 computed 保持响应式
const filterFields = computed(() => [
  {
    type: 'input',
    label: '名称/别名',
    prop: 'keyword',
    placeholder: '搜索食材名或别名',
    width: '200px',
  },
  {
    type: 'select',
    label: '品类',
    prop: 'categoryId',
    options: categoryOptions.value,
    width: '140px',
  },
])

// 基准单位选项：与食材数据 model 一致（g / ml / 个）
const UNIT_OPTIONS = [
  { label: 'g（克）', value: 'g' },
  { label: 'ml（毫升）', value: 'ml' },
  { label: '个', value: '个' },
]

// 表格列：别名用 slot 处理展示格式，导入数据通过「来源」列标注，操作列放编辑/删除
const columns = [
  { prop: 'name', label: '食材名称', minWidth: 140 },
  { prop: 'categoryName', label: '品类', width: 100 },
  { prop: 'unitBase', label: '基准单位', width: 100 },
  { prop: 'shelfLifeDays', label: '保质期(天)', width: 110 },
  { label: '别名', minWidth: 180, slot: 'aliases' },
  { label: '来源', width: 120, slot: 'source' },
  { label: '操作', width: 150, slot: 'actions' },
]

const dialog = reactive({
  visible: false,
  mode: 'create',
  submitting: false,
  form: {
    name: '',
    categoryId: '',
    unitBase: 'g',
    shelfLifeDays: 7,
    aliasesText: '',
  },
})

// 编辑中的食材 id
let editingId = null

// 弹窗标题
const dialogTitle = computed(() => (dialog.mode === 'create' ? '新增食材' : '编辑食材'))

// 表单校验规则：名称/品类/基准单位/保质期必填
const formRules = {
  name: [{ required: true, message: '请输入食材名称', trigger: 'blur' }],
  categoryId: [{ required: true, message: '请选择食材品类', trigger: 'change' }],
  unitBase: [{ required: true, message: '请选择基准单位', trigger: 'change' }],
  shelfLifeDays: [{ required: true, message: '请输入保质期天数', trigger: 'change' }],
}

const formRef = ref(null)

/**
 * 来源文案：seed=构建期人工种子；generated=构建期从菜谱解析生成（只读）；manual=管理端新增
 * @param {object} row 当前食材行
 * @returns {string} 来源文案
 */
function sourceText(row) {
  if (row.source === 'generated') return '导入生成'
  if (row.source === 'seed') return '种子'
  return '管理端新增'
}

/**
 * 来源标签颜色：导入生成用 info（只读感），种子用 warning（构建期维护），管理端新增用 success（可操作）
 * @param {object} row 当前食材行
 * @returns {string} el-tag 类型
 */
function sourceTagType(row) {
  if (row.source === 'generated') return 'info'
  if (row.source === 'seed') return 'warning'
  return 'success'
}

/** 打开新增弹窗：默认单位 g、保质期 7 天 */
function openCreate() {
  editingId = null
  dialog.mode = 'create'
  dialog.form = {
    name: '',
    categoryId: '',
    unitBase: 'g',
    shelfLifeDays: 7,
    aliasesText: '',
  }
  dialog.visible = true
}

/**
 * 打开编辑弹窗：把分转成元、别名数组转成逗号分隔文本
 * @param {object} row 当前食材行
 */
function openEdit(row) {
  editingId = row.id
  dialog.mode = 'edit'
  dialog.form = {
    name: row.name,
    categoryId: row.categoryId,
    unitBase: row.unitBase,
    shelfLifeDays: row.shelfLifeDays,
    aliasesText: (row.aliases || []).join('，'),
  }
  dialog.visible = true
}

/** 别名文本 → 数组：支持中文逗号/英文逗号/顿号分隔 */
function parseAliases(text) {
  return String(text || '')
    .split(/[,，、]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * 保存食材（新增 / 编辑）
 * 副作用：成功后关闭弹窗并刷新表格
 */
async function handleSubmit() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  dialog.submitting = true
  try {
    const payload = {
      name: dialog.form.name,
      categoryId: dialog.form.categoryId,
      unitBase: dialog.form.unitBase,
      shelfLifeDays: dialog.form.shelfLifeDays,
      aliases: parseAliases(dialog.form.aliasesText),
    }
    if (dialog.mode === 'create') {
      await createIngredient(payload)
      ElMessage.success('食材已新增')
    } else {
      await updateIngredient(editingId, payload)
      ElMessage.success('食材已更新')
    }
    dialog.visible = false
    tableRef.value?.reload()
  } catch {
    // 失败提示由请求层统一弹出（例如"已被菜谱引用，不能修改基准单位"）
  } finally {
    dialog.submitting = false
  }
}

/**
 * 删除食材：二次确认 → 调接口（后端校验引用关系）
 * @param {object} row 当前食材行
 */
async function handleDelete(row) {
  const confirmed = await ElMessageBox.confirm(
    `确定删除食材「${row.name}」吗？被菜谱 / 冰箱 / 采购清单引用时无法删除。`,
    '删除确认',
    { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
  )
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return

  try {
    await deleteIngredient(row.id)
    ElMessage.success('已删除')
    tableRef.value?.reload()
  } catch {
    // 失败提示由请求层统一弹出
  }
}

// 页面挂载：加载食材品类下拉
onMounted(async () => {
  try {
    const categoryList = await getCategories({ type: 'ingredient' })
    categoryOptions.value = categoryList.map((item) => ({ label: item.name, value: item.id }))
  } catch {
    // 字典加载失败不影响列表展示
  }
})
</script>

<template>
  <section class="ingredients-page">
    <!-- 标题与操作直接归当前页面，表格和表单自行分组 -->
    <header class="page-heading">
      <h1 class="page-title">食材字典</h1>
      <!-- 右上角：新增食材 -->
      <div class="page-actions">
        <el-button type="primary" @click="openCreate">新增食材</el-button>
      </div>
    </header>

    <!-- 搜索：名称/别名、品类 -->
    <SearchForm v-model="filters" :fields="filterFields" :show-search="false" />

    <!-- 食材表格 -->
    <ProTable
      ref="tableRef"
      :columns="columns"
      :api="getIngredientPage"
      :params="filters"
      empty-text="暂无食材"
    >
      <!-- 别名列：数组 → 标签，没有别名显示“—”. -->
      <template #aliases="{ row }">
        <template v-if="row.aliases?.length">
          <el-tag
            v-for="alias in row.aliases"
            :key="alias"
            size="small"
            type="info"
            effect="plain"
            class="ingredient-row__alias"
          >
            {{ alias }}
          </el-tag>
        </template>
        <span v-else class="ingredient-row__empty">—</span>
      </template>

      <!-- 来源列：区分构建期种子 / 导入生成（只读）/ 管理端新增 -->
      <template #source="{ row }">
        <el-tag :type="sourceTagType(row)" size="small" effect="plain">
          {{ sourceText(row) }}
        </el-tag>
      </template>

      <!-- 操作列：编辑 / 删除；导入生成的条目为构建期数据，按钮置灰 -->
      <template #actions="{ row }">
        <el-button
          link
          type="primary"
          :disabled="row.source === 'generated'"
          :title="row.source === 'generated' ? '导入生成的食材为只读数据' : '编辑'"
          @click="openEdit(row)"
        >
          编辑
        </el-button>
        <el-button
          link
          type="danger"
          :disabled="row.source === 'generated'"
          :title="row.source === 'generated' ? '导入生成的食材为只读数据' : '删除'"
          @click="handleDelete(row)"
        >
          删除
        </el-button>
      </template>
    </ProTable>

    <!-- 字典维护规则：导入项只读，引用中的单位不能随意更改 -->
    <p class="ingredients__hint">
      食材被菜谱引用后不能修改基准单位。 「导入生成」的食材来自 R0
      数据构建脚本，为只读条目，请通过构建脚本维护。
    </p>

    <!-- 新增/编辑弹窗 -->
    <el-dialog v-model="dialog.visible" :title="dialogTitle" width="560px">
      <el-form ref="formRef" :model="dialog.form" :rules="formRules" label-width="96px">
        <el-form-item label="食材名称" prop="name">
          <el-input v-model="dialog.form.name" placeholder="请输入食材名称" maxlength="20" />
        </el-form-item>

        <el-form-item label="食材品类" prop="categoryId">
          <el-select v-model="dialog.form.categoryId" placeholder="选择品类" class="dialog-width">
            <el-option
              v-for="item in categoryOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="基准单位" prop="unitBase">
          <el-select v-model="dialog.form.unitBase" class="dialog-width">
            <el-option
              v-for="item in UNIT_OPTIONS"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
          <p class="dialog-help">已被菜谱引用的食材不能修改基准单位（会把历史用量口径改坏）</p>
        </el-form-item>

        <el-form-item label="保质期(天)" prop="shelfLifeDays">
          <el-input-number
            v-model="dialog.form.shelfLifeDays"
            :min="1"
            :max="3650"
            :step="1"
            :precision="0"
          />
        </el-form-item>

        <el-form-item label="别名" prop="aliasesText">
          <el-input
            v-model="dialog.form.aliasesText"
            placeholder="多个别名用逗号分隔，如：西红柿，番茄"
          />
          <p class="dialog-help">别名用于采购聚合时的名称归一（例如「西红柿」= 番茄）</p>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="dialog.submitting" @click="handleSubmit">
          保存
        </el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped lang="scss">
// 口径说明：弱化展示
.ingredients__hint {
  margin-top: $spacing-md;
  font-size: $font-size-sm;
  line-height: 1.6;
  color: $text-secondary;
}

// 别名标签：多个标签自动换行留间距
.ingredient-row__alias {
  margin-right: $spacing-xs;
}

// 无别名占位
.ingredient-row__empty {
  color: $text-placeholder;
}

// 弹窗控件：占满一行
.dialog-width {
  width: 100%;
}

// 字段帮助文案：单独占一行的小字
.dialog-help {
  width: 100%;
  margin-top: $spacing-xs;
  font-size: $font-size-xs;
  line-height: 1.5;
  color: $text-secondary;
}
</style>
