<!--
  餐次格子（S6）：一周计划里「某天 × 某一餐」的格子内容。
  - 显示该格子里的菜名与份数，提供「改份数」「删」操作
  - 空格子显示「未安排」+「+ 添加」入口
  - 只负责展示与抛事件，数据/接口由计划页处理
-->
<script setup>
defineProps({
  // 日期 YYYY-MM-DD
  date: { type: String, required: true },
  // 餐次 breakfast / lunch / dinner（事件里带回给父组件）
  mealType: { type: String, required: true },
  // 该格子里的计划项（已 join 菜谱信息）
  items: { type: Array, default: () => [] },
  // 是否禁用（R4）：过去日期只能查看，不能添加/修改/删除
  disabled: { type: Boolean, default: false },
})

const emit = defineEmits(['add', 'edit', 'remove', 'view-detail'])
</script>

<template>
  <!-- 格子容器：虚线边框区分每一餐；过去日期整体置灰禁用 -->
  <div class="meal-cell" :class="{ 'is-disabled': disabled }">
    <!-- 已排的菜：菜名 + 份数 + 操作 -->
    <template v-if="items.length > 0">
      <div v-for="item in items" :key="item.id" class="meal-cell__item">
        <!-- 过去日期也能查做法；只有已失去菜谱引用的计划项没有详情入口。 -->
        <button
          v-if="item.recipeId"
          type="button"
          class="meal-cell__title meal-cell__detail"
          @click="emit('view-detail', item)"
        >
          {{ item.recipe.title }}
        </button>
        <span v-else class="meal-cell__title">{{ item.recipe.title }}</span>
        <span class="meal-cell__servings">×{{ item.servings }}</span>
        <span class="meal-cell__actions">
          <el-button
            link
            type="primary"
            size="small"
            :disabled="disabled"
            @click="emit('edit', item)"
          >
            改
          </el-button>
          <el-button
            link
            type="danger"
            size="small"
            :disabled="disabled"
            @click="emit('remove', item)"
          >
            删
          </el-button>
        </span>
      </div>
    </template>

    <!-- 空格子提示：过期格子显示不可添加 -->
    <p v-else class="meal-cell__empty">{{ disabled ? '已过期' : '未安排' }}</p>

    <!-- 添加入口：过去日期不显示（R4 只允许今天及以后） -->
    <el-button
      v-if="!disabled"
      link
      class="meal-cell__add"
      @click="emit('add', { date, mealType })"
    >
      + 添加
    </el-button>
  </div>
</template>

<style scoped lang="scss">
// 格子：白底 + 虚线边框，最小高度保证网格整齐
.meal-cell {
  display: flex;
  flex-direction: column;
  gap: $spacing-xs;
  min-height: 92px;
  padding: $spacing-sm $spacing-md;
  background-color: $bg-white;
  border: 1px dashed $border-color;
  border-radius: $radius-sm;
  transition: border-color 0.2s;

  &:hover {
    border-color: $color-primary-light;
  }
}

// 一条已排的菜：菜名 + 份数 + 操作横排
.meal-cell__item {
  display: flex;
  align-items: center;
  gap: $spacing-xs;
  font-size: $font-size-sm;
}

// 菜名：超出省略
.meal-cell__title {
  flex: 1;
  overflow: hidden;
  color: $text-primary;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// 菜名本身是详情入口，不增加独立按钮挤占餐格空间。
.meal-cell__detail {
  padding: $spacing-xs 0;
  border: 0;
  background: transparent;
  color: $color-primary;
  font: inherit;
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

// 份数：主色强调
.meal-cell__servings {
  color: $color-primary-dark;
}

// 操作按钮：靠右
.meal-cell__actions {
  flex-shrink: 0;
}

// 空格子提示
.meal-cell__empty {
  font-size: $font-size-sm;
  color: $text-placeholder;
}

// 过去日期禁用态：浅灰底 + 降低透明度，只允许查看
.meal-cell.is-disabled {
  background-color: $bg-page;
  border-style: solid;
  border-color: $border-color-light;
  opacity: 0.72;

  &:hover {
    border-color: $border-color-light;
  }
}

// 添加入口：小号链接按钮
.meal-cell__add {
  align-self: flex-start;
  padding: 0;
  font-size: $font-size-xs;
}
</style>
