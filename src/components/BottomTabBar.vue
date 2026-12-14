<!--
  家庭端移动端底部导航（R2）
  - 只在手机（≤$bp-mobile）显示；桌面/平板隐藏，沿用顶部导航
  - 5 个入口：菜谱 / 计划 / 采购 / 冰箱 / 我的（R7：我的 Tab 进入家庭设置页，设置页在手机端聚合「数据统计 / 退出登录」入口）
  - 用 router-link 导航，当前路由高亮；底部预留 iOS 安全区
-->
<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { Calendar, Dish, Refrigerator, ShoppingCart, User } from '@element-plus/icons-vue'

import { useUserStore } from '@/stores'

const route = useRoute()
const userStore = useUserStore()

// Tab 配置：path 与路由表保持一致；roles 控制不同角色能看到哪些入口
// R6 整改：原「库存」更名「冰箱」并换用冰箱图标
const tabs = [
  { path: '/recipes', label: '菜谱', icon: Dish, roles: ['family', 'admin'] },
  { path: '/plan', label: '计划', icon: Calendar, roles: ['family'] },
  { path: '/shopping', label: '采购', icon: ShoppingCart, roles: ['family'] },
  { path: '/pantry', label: '冰箱', icon: Refrigerator, roles: ['family'] },
  { path: '/settings', label: '我的', icon: User, roles: ['family'] },
]

// 按当前角色过滤（admin 只保留菜谱入口；家庭用户 5 个）
const visibleTabs = computed(() => tabs.filter((tab) => tab.roles.includes(userStore.role)))

/**
 * 判断 Tab 是否处于激活态：
 * - /recipes/10180 这类详情页也要让「菜谱」高亮，所以用 startsWith 前缀匹配
 */
function isActive(tab) {
  // 文图页仍属于菜谱入口，保持原来的前缀匹配。
  if (tab.path === '/recipes')
    return route.path === '/recipes' || route.path.startsWith('/recipes/')
  // 当前计划与一周计划共享主 Tab。
  if (tab.path === '/plan') return route.path === '/plan' || route.path.startsWith('/plan/')
  return route.path === tab.path
}
</script>

<template>
  <!-- 底部导航：固定定位，仅手机显示（display 由样式媒体查询控制） -->
  <nav class="bottom-tab" aria-label="移动端底部导航">
    <!-- 循环的是当前角色可以看到的入口；激活态跟随当前路由。 -->
    <router-link
      v-for="tab in visibleTabs"
      :key="tab.path"
      :to="tab.path"
      class="bottom-tab__item"
      :class="{ 'is-active': isActive(tab) }"
      :aria-current="isActive(tab) ? 'page' : undefined"
    >
      <el-icon class="bottom-tab__icon"><component :is="tab.icon" /></el-icon>
      <span class="bottom-tab__label">{{ tab.label }}</span>
    </router-link>
  </nav>
</template>

<style scoped lang="scss">
// 底部导航容器：默认隐藏（桌面/平板），手机断点下显示
.bottom-tab {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 30;
  display: none;
  padding-bottom: env(safe-area-inset-bottom);
  background-color: $bg-white;
  border-top: 1px solid $border-color-light;
  // 底部导航不参与滚动，避免手机浏览器工具栏收起时抖动
  min-height: $bottom-tab-height;
}

// 单个 Tab：纵向图标 + 文字，均分 5 列
.bottom-tab__item {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: $bottom-tab-height;
  color: $text-secondary;
  transition: color 0.15s;
  // 去掉移动端点击时的蓝色高亮块
  -webkit-tap-highlight-color: transparent;

  &.is-active {
    color: $color-primary;
    font-weight: 600;
  }

  // 触摸/鼠标按下反馈只改变底色，不让固定导航移动。
  &:active {
    background-color: rgba($color-primary, 0.06);
  }
}

// Tab 图标
.bottom-tab__icon {
  width: 44px;
  height: 26px;
  font-size: 20px;
  border-radius: $radius-sm;
}

// 当前入口图标有浅绿承托，和桌面导航相同。
.is-active .bottom-tab__icon {
  background-color: rgba($color-primary, 0.1);
}

// Tab 文字：小号，避免 5 列在 375px 屏挤出换行
.bottom-tab__label {
  font-size: $font-size-xs;
  line-height: 1.1;
}

// 手机断点：显示底部导航（桌面/平板保持隐藏）
@media (max-width: $bp-mobile) {
  .bottom-tab {
    display: flex;
  }
}
</style>
