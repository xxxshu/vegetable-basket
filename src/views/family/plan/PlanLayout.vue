<template>
  <!-- 两种排餐视图共用模块导航；链接保留浏览器后退与直接访问能力。 -->
  <nav class="plan-tabs" aria-label="计划视图">
    <RouterLink :to="{ name: 'PlanCurrent' }">当前计划</RouterLink>
    <RouterLink :to="{ name: 'PlanWeek' }">一周计划</RouterLink>
  </nav>
  <!-- 子页分别持有各自的交互和弹层。 -->
  <RouterView />
</template>

<style scoped lang="scss">
// 子导航沿用已批准颜色，整行分隔让当前视图不依赖背景色才能判断。
.plan-tabs {
  display: flex;
  gap: $spacing-lg;
  margin-bottom: $spacing-md;
  border-bottom: 1px solid $border-color-light;
}

// 点击区完整且行高稳定，不让切换时文字或布局跳动。
.plan-tabs a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 $spacing-xs;
  border-bottom: 2px solid transparent;
  color: $text-regular;
  text-decoration: none;
}

// 视图名称与底线共同指示当前项。
.plan-tabs a.router-link-exact-active {
  border-color: $color-primary;
  color: $color-primary-dark;
  font-weight: 600;
}
</style>
