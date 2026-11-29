<!--
  配置化搜索表单（S5）：用 fields 描述"有哪些查询项"，避免每个列表页复制一套 el-form。
  用法：
  <SearchForm v-model="filters" :fields="filterFields" :show-search="false" @search="handleSearch" @reset="handleReset" />
  fields 项：{ type: 'input' | 'select' | 'number', label, prop, placeholder?, options?, width? }
-->
<script setup>
import { reactive, watch } from 'vue'

const props = defineProps({
  // 查询条件对象（v-model）
  modelValue: { type: Object, required: true },
  // 查询项配置
  fields: { type: Array, required: true },
  // 是否显示「查询」按钮：实时刷新的列表可关掉，只保留重置
  showSearch: { type: Boolean, default: true },
})

const emit = defineEmits(['update:modelValue', 'search', 'reset'])

// 本地表单：与父组件 modelValue 双向同步，避免直接修改父组件对象
const form = reactive({ ...props.modelValue })

// 父组件重置/初始化时，把值同步回本地表单
watch(
  () => props.modelValue,
  (value) => Object.assign(form, value),
  { deep: true },
)

// 本地表单任一字段变化 → 通过 v-model 通知父组件（父组件据此触发查询/防抖）
watch(form, () => emit('update:modelValue', { ...form }), { deep: true })

/**
 * 重置处理：所有字段回到默认值（defaultValue，未配置则空字符串），
 * 通过 v-model 同步给父组件，由父组件按自身策略重新查询（实时列表 / 防抖列表都适用）。
 */
function handleReset() {
  props.fields.forEach((field) => {
    form[field.prop] = field.defaultValue ?? ''
  })
  emit('reset')
}
</script>

<template>
  <!-- 搜索表单：按 fields 配置渲染查询项 + 操作按钮 -->
  <el-form class="search-form" :inline="true" @submit.prevent>
    <!-- 按字段配置渲染：input / select / number 三种类型 -->
    <el-form-item
      v-for="field in fields"
      :key="field.prop"
      :label="field.label"
      class="search-form__field"
    >
      <!-- 文本输入 -->
      <el-input
        v-if="field.type === 'input'"
        v-model="form[field.prop]"
        :placeholder="field.placeholder || '请输入'"
        :style="{ width: field.width || '220px' }"
        clearable
        @keyup.enter="emit('search')"
      />
      <!-- 下拉选择 -->
      <el-select
        v-else-if="field.type === 'select'"
        v-model="form[field.prop]"
        :placeholder="field.placeholder || '全部'"
        :style="{ width: field.width || '140px' }"
        clearable
      >
        <el-option
          v-for="option in field.options || []"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <!-- 数字输入 -->
      <el-input-number
        v-else-if="field.type === 'number'"
        v-model="form[field.prop]"
        :min="field.min ?? 0"
        :max="field.max ?? 9999"
        :style="{ width: field.width || '140px' }"
      />
    </el-form-item>

    <!-- 操作按钮：查询（可选） + 重置 -->
    <el-form-item class="search-form__actions">
      <el-button v-if="showSearch" type="primary" @click="emit('search')">查询</el-button>
      <el-button @click="handleReset">重置</el-button>
    </el-form-item>
  </el-form>
</template>

<style scoped lang="scss">
// 筛选作为一个任务区，表格和卡片直接在其下展开，不再包住整页。
.search-form {
  display: flex;
  flex-wrap: wrap;
  column-gap: $spacing-md;
  padding: $spacing-md $spacing-md 0;
  margin-bottom: $spacing-md;
  background-color: $bg-white;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
}

// gap 负责字段间距，移除 inline form 默认的额外右边距。
.search-form :deep(.el-form-item) {
  margin-right: 0;
  margin-bottom: $spacing-md;
}

// 手机筛选每行两列，标签放上方，输入框可缩到屏幕允许的宽度。
@media (max-width: $bp-mobile) {
  .search-form {
    gap: 0 $spacing-sm;
    padding: $spacing-md $spacing-md 0;
  }

  // 每个条件保留自己的可见标签，便于扫读当前筛选。
  .search-form__field {
    display: flex;
    flex: 1 1 calc(50% - #{$spacing-sm});
    flex-direction: column;
    min-width: 0;
  }

  // 关键词字段独占一行，长菜名不挤在两个窄输入框内。
  .search-form__field:first-child {
    flex-basis: 100%;
  }

  // 顶部标签减少纵向空白，仍与输入框左边缘对齐。
  .search-form__field :deep(.el-form-item__label) {
    justify-content: flex-start;
    height: auto;
    padding-bottom: $spacing-xs;
    line-height: 1.4;
  }

  // 覆盖字段配置的固定宽度；仅在小屏发生，不改查询数据结构。
  .search-form__field :deep(.el-form-item__content),
  .search-form__field :deep(.el-input),
  .search-form__field :deep(.el-select),
  .search-form__field :deep(.el-input-number) {
    width: 100% !important;
    min-width: 0;
  }

  // 控件达到触摸高度，重置区与字段保持同样的节奏。
  .search-form :deep(.el-input__wrapper),
  .search-form :deep(.el-select__wrapper),
  .search-form__actions :deep(.el-button) {
    min-height: 44px;
  }
}
</style>
