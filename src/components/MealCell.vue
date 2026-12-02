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
})

const emit = defineEmits(['add', 'edit', 'remove', 'view-detail'])
</script>

<template>
  <!-- 格子容器：只渲染今天及以后；虚线区分每一餐。 -->
  <div class="meal-cell">
    <!-- 已排的菜：菜名 + 份数 + 操作 -->
    <template v-if="items.length > 0">
      <div v-for="item in items" :key="item.id" class="meal-cell__item">
        <!-- 只有已失去菜谱引用的计划项没有详情入口。 -->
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
          <el-button link type="primary" size="small" @click="emit('edit', item)"> 改 </el-button>
          <el-button
            link
            type="danger"
            size="small"
            v-if="!item.cookedServings"
            @click="emit('remove', item)"
          >
            删
          </el-button>
        </span>
        <!-- 有已做记录不展示删除，文字说明操作为何不可用。 -->
        <span v-if="item.cookedServings" class="meal-cell__cooked">
          已做 {{ item.cookedServings }} 份 · 不可删除
        </span>
      </div>
    </template>

    <!-- 未安排的格子明确显示状态，保留添加入口。 -->
    <p v-else class="meal-cell__empty">未安排</p>

    <!-- 添加入口：当前餐格的日期和餐次一并交给选菜抽屉。 -->
    <el-button link class="meal-cell__add" @click="emit('add', { date, mealType })">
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
  min-width: 0;
  padding: $spacing-sm;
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
  flex-wrap: wrap;
  gap: $spacing-xs;
  font-size: $font-size-sm;
}

// 菜名：超出省略
.meal-cell__title {
  flex: 1 1 50%;
  min-width: 0;
  overflow-wrap: anywhere;
  color: $text-primary;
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

// 已做是家庭历史记录，单独一行，避免挤占菜名和份数位置。
.meal-cell__cooked {
  flex-basis: 100%;
  color: $text-secondary;
  font-size: $font-size-xs;
}

// 添加入口：小号链接按钮
.meal-cell__add {
  align-self: flex-start;
  padding: 0;
  font-size: $font-size-xs;
}
</style>
