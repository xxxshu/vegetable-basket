<!--
  菜谱卡片（S4；R3 起用于菜谱列表/选菜/推荐）
  - 封面：有图显示图片，无图用 emoji 或「菜名首字 + 主色渐变」占位
  - 信息：菜名 / 简介 / 难度星级 / 热量 / 耗时 / 菜品分类 + 烹饪方式标签
  - 收藏功能已在 R3 验收整改中整体移除
-->
<script setup>
import { computed } from 'vue'
import { Timer } from '@element-plus/icons-vue'
import { getRecipeKcal, getRecipeMethodLabel, getRecipeStars } from '@/utils/recipeDisplay'

const props = defineProps({
  // 列表接口返回的菜谱摘要
  recipe: { type: Object, required: true },
})

const emit = defineEmits(['click'])

// 封面占位文字/emoji：没有封面图时优先用接口给的 emoji（导入菜谱），否则用菜名首字
const coverText = computed(() => props.recipe.emoji || props.recipe.title?.slice(0, 1) || '菜')
// 分类文案：导入菜谱有菜品分类（dishCategoryName）时优先展示，本地菜谱退回食材品类
const categoryText = computed(
  () => props.recipe.dishCategoryName || props.recipe.categoryName || '未分类',
)
// 难度星级：导入菜谱有 difficultyStars(1-5)；管理端新建菜谱用 difficulty(1-3) 近似映射
const difficultyStars = computed(() => getRecipeStars(props.recipe))
const difficultyLabel = computed(() => `难度 ${difficultyStars.value} 星，共 5 星`)
const methodLabel = computed(() => getRecipeMethodLabel(props.recipe))
const caloriesLabel = computed(() => {
  // 卡片仅列真实热量，来源和区间在详情内说明。
  const kcal = getRecipeKcal(props.recipe)
  return kcal === null ? '热量未知' : `${kcal} kcal`
})
</script>

<template>
  <!-- 整张卡片可点击：进入菜谱详情 -->
  <article class="recipe-card" @click="emit('click', recipe)">
    <!-- 封面区：有图显示图片，无图用渐变占位 + emoji/菜名首字 -->
    <div class="recipe-card__cover">
      <img v-if="recipe.cover" class="recipe-card__img" :src="recipe.cover" :alt="recipe.title" />
      <span v-else class="recipe-card__cover-placeholder">{{ coverText }}</span>

      <!-- 视频标记：有 B 站视频的导入菜谱在封面左上角提示 -->
      <span v-if="recipe.hasVideo" class="recipe-card__badge">视频</span>
    </div>

    <!-- 信息区：菜名 / 简介 / 元信息 / 标签 -->
    <div class="recipe-card__body">
      <h3 class="recipe-card__title">{{ recipe.title }}</h3>
      <p class="recipe-card__desc">{{ recipe.description }}</p>

      <!-- 难度 + 热量 + 耗时（导入菜谱可能缺热量/耗时，缺失时显示"未知"而不是 0） -->
      <div class="recipe-card__meta">
        <div class="recipe-card__difficulty">
          <span aria-hidden="true">难度</span>
          <el-rate :model-value="difficultyStars" disabled :aria-label="difficultyLabel" />
        </div>
        <span class="recipe-card__meta-item">{{ caloriesLabel }}</span>
        <span class="recipe-card__meta-item">
          <el-icon><Timer /></el-icon>
          {{ recipe.timeMin ? `${recipe.timeMin} 分钟` : '耗时未知' }}
        </span>
      </div>

      <!-- 标签：菜品分类 + 烹饪方式（同名时只显示一次） -->
      <div class="recipe-card__tags">
        <el-tag size="small" type="info" effect="plain">{{ categoryText }}</el-tag>
        <el-tag v-if="methodLabel" size="small" type="success" effect="plain">
          {{ methodLabel }}
        </el-tag>
        <!-- 允许浏览包含忌口食材的菜，不把结果当作过敏筛查。 -->
        <el-tag v-if="recipe.matchesPreferences" size="small" type="warning" effect="plain">
          含忌口食材
        </el-tag>
      </div>
    </div>
  </article>
</template>

<style scoped lang="scss">
// 菜谱以图片和菜名为主，默认仅描边，避免整页叠加阴影
.recipe-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  cursor: pointer;
  background-color: $bg-white;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
  transition:
    transform 0.2s,
    box-shadow 0.2s;

  &:hover {
    transform: translateY(-2px);
    box-shadow: $shadow-hover;
  }
}

// 封面区：固定 4:3 比例
.recipe-card__cover {
  position: relative;
  aspect-ratio: 4 / 3;
  overflow: hidden;
}

// 真实封面图：铺满不变形
.recipe-card__img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

// 无图时以品牌浅底和首字兜底，不编造菜谱照片
.recipe-card__cover-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 44px;
  font-weight: 700;
  color: $color-primary;
  background-color: rgba($color-primary, 0.08);
}

// 收藏按钮样式已在 R3 验收整改中移除（收藏功能整体删除）

// 视频标记：封面左上角小标签（导入菜谱有 B 站视频时展示）
.recipe-card__badge {
  position: absolute;
  top: $spacing-sm;
  left: $spacing-sm;
  padding: 2px $spacing-sm;
  font-size: $font-size-xs;
  line-height: 1.4;
  color: $bg-white;
  background-color: rgba(0, 0, 0, 0.45);
  border-radius: $radius-sm;
}

// 信息区：内容纵向排列
.recipe-card__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: $spacing-xs;
  padding: $spacing-md;
}

// 菜名：单行省略
.recipe-card__title {
  overflow: hidden;
  font-size: $font-size-md;
  color: $text-primary;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// 简介：最多两行，超出省略
.recipe-card__desc {
  display: -webkit-box;
  overflow: hidden;
  font-size: $font-size-sm;
  color: $text-secondary;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

// 元信息行：难度标签 + 热量 + 耗时
.recipe-card__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: $spacing-sm;
  margin-top: $spacing-xs;
}

// 元信息文字：小号辅助色
.recipe-card__meta-item {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 紧凑 Rate：手机双列卡片也能完整显示五颗星，颜色沿用暖色提示。
.recipe-card__difficulty {
  display: inline-flex;
  align-items: center;
  gap: $spacing-xs;
  color: $color-accent;
  font-size: $font-size-xs;

  :deep(.el-rate) {
    --el-rate-icon-size: 13px;
    --el-rate-icon-margin: 1px;
    --el-rate-fill-color: #{$color-accent};

    height: auto;
  }
}

// 标签行：品类 + 烹饪方式
.recipe-card__tags {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-xs;
  margin-top: $spacing-xs;
}

// 手机断点：2 列卡片变窄后降低封面高度、收紧内边距，避免内容挤成一团
@media (max-width: $bp-mobile) {
  .recipe-card__cover {
    aspect-ratio: 4 / 3;
  }

  .recipe-card__body {
    gap: 2px;
    padding: $spacing-sm;
  }

  .recipe-card__title {
    font-size: $font-size-base;
  }

  .recipe-card__meta {
    gap: $spacing-xs;
    margin-top: 2px;
  }

  .recipe-card__tags {
    gap: 2px;
    margin-top: 2px;
  }
}
</style>
