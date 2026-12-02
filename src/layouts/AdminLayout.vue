<!--
  管理端布局（S3）：左侧菜单栏 + 顶部面包屑/用户下拉 + 内容区。
  - 侧栏：logo + 由路由表生成的菜单，可折叠（折叠后只显示图标）
  - 顶部：折叠按钮 + 面包屑 + 用户下拉（退出登录）
  - 内容：<router-view /> 渲染当前页面
-->
<script setup>
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowDown, Expand, Fold, Food, SwitchButton } from '@element-plus/icons-vue'

import AppMenu from '@/components/AppMenu.vue'
import { useLogout } from '@/composables/useLogout'
import { useUserStore } from '@/stores'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
// 退出登录流程统一收在 composable 里（R7：家庭端下拉 / 管理端下拉 / 移动端设置页共用）
const { logout } = useLogout()

// 侧栏折叠状态：true 时只显示图标（常见后台交互）
const isCollapse = ref(false)

// 昵称：优先昵称，兜底用户名
const nickname = computed(
  () => userStore.userInfo?.nickname || userStore.userInfo?.username || '未登录',
)
// 文字头像：取昵称第一个字
const avatarText = computed(() => nickname.value.slice(0, 1))
// 当前角色文案
const roleText = computed(() => (userStore.role === 'admin' ? '管理员' : '家庭用户'))

// 面包屑：取当前路由匹配链上所有带 meta.title 的记录（布局路由本身没有 title，自动跳过）
const breadcrumbs = computed(() =>
  route.matched.filter((item) => item.meta?.title).map((item) => item.meta.title),
)

/**
 * 点击 Logo 回到管理首页，无参数和返回值。副作用：替换当前路由。
 */
function goHome() {
  // 管理端根路由负责跳转到默认的菜谱管理页。
  router.replace({ name: 'AdminRoot' })
}

/**
 * 下拉菜单命令分发：目前只有退出登录
 * @param {string} command el-dropdown-item 的 command 值
 */
function handleCommand(command) {
  // 视觉层只分发命令，退出行为保持共用逻辑。
  if (command === 'logout') logout()
}
</script>

<template>
  <!-- 管理端整体容器：左侧菜单 + 右侧内容 -->
  <el-container class="admin-layout">
    <!-- 左侧菜单栏：折叠宽度 64px，展开 220px -->
    <el-aside class="admin-layout__aside" :width="isCollapse ? '64px' : '220px'">
      <!-- 品牌区：图标 + 名称（折叠时只留图标） -->
      <button type="button" class="admin-layout__brand" aria-label="返回管理首页" @click="goHome">
        <el-icon class="admin-layout__logo"><Food /></el-icon>
        <span v-show="!isCollapse" class="admin-layout__brand-text">菜篮子 · 管理端</span>
      </button>

      <!-- 侧边菜单：由路由表生成，折叠时只显示图标（只看管理端路由子树） -->
      <AppMenu mode="vertical" :collapse="isCollapse" root-name="AdminRoot" />
    </el-aside>

    <!-- 右侧主体：顶部栏 + 内容区 -->
    <el-container class="admin-layout__body">
      <!-- 顶部栏：折叠按钮 + 面包屑 + 用户下拉 -->
      <el-header class="admin-layout__header" height="64px">
        <div class="admin-layout__header-left">
          <!-- 折叠按钮：图标随状态切换 -->
          <el-button
            text
            class="admin-layout__collapse"
            :aria-label="isCollapse ? '展开导航' : '收起导航'"
            @click="isCollapse = !isCollapse"
          >
            <el-icon>
              <Fold v-if="!isCollapse" />
              <Expand v-else />
            </el-icon>
          </el-button>

          <!-- 面包屑：首页与 Logo 共用管理端根路由，后续项显示当前路由标题。 -->
          <el-breadcrumb separator="/">
            <el-breadcrumb-item :to="{ name: 'AdminRoot' }">首页</el-breadcrumb-item>
            <el-breadcrumb-item v-for="title in breadcrumbs" :key="title">
              {{ title }}
            </el-breadcrumb-item>
          </el-breadcrumb>
        </div>

        <!-- 用户下拉：显示昵称与角色，可退出登录 -->
        <el-dropdown trigger="click" @command="handleCommand">
          <button type="button" class="admin-layout__user-trigger" aria-label="打开账号菜单">
            <el-avatar :size="28" class="admin-layout__avatar">{{ avatarText }}</el-avatar>
            <span class="admin-layout__nickname">{{ nickname }}</span>
            <el-icon><ArrowDown /></el-icon>
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item disabled>{{ roleText }}</el-dropdown-item>
              <el-dropdown-item command="logout" divided>
                <el-icon><SwitchButton /></el-icon>
                退出登录
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </el-header>

      <!-- 内容区：路由页面渲染在这里 -->
      <el-main class="admin-layout__main">
        <router-view />
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped lang="scss">
// 整体布局：横向排布，撑满视口
.admin-layout {
  min-height: 100vh;
}

// 管理端深绿导航与家庭端共享主色，侧栏保持可达
.admin-layout__aside {
  --el-menu-text-color: #dbe8da;
  --el-menu-active-color: #ffffff;
  --el-menu-hover-bg-color: #{rgba($bg-white, 0.08)};
  position: sticky;
  top: 0;
  flex-shrink: 0;
  height: 100vh;
  overflow: hidden;
  background-color: $color-primary-dark;
  transition: width 0.2s;
}

// 品牌区：高度与顶部栏一致，水平居中
.admin-layout__brand {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  height: 64px;
  padding: 0 $spacing-md;
  width: 100%;
  text-align: left;
  background: transparent;
  border: 0;
  overflow: hidden;
  cursor: pointer;
  user-select: none;
}

// 品牌图标：主色
.admin-layout__logo {
  flex-shrink: 0;
  font-size: 22px;
  color: $bg-white;
}

// 品牌名称：不换行，折叠时由 v-show 隐藏
.admin-layout__brand-text {
  font-size: $font-size-md;
  font-weight: 600;
  color: $bg-white;
  white-space: nowrap;
}

// 右侧主体：纵向排布
.admin-layout__body {
  min-width: 0;
}

// 顶部栏：白底 + 底边线，左右两端对齐
.admin-layout__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 $spacing-lg;
  background-color: $bg-white;
  border-bottom: 1px solid $border-color-light;
}

// 顶部栏左侧：折叠按钮 + 面包屑
.admin-layout__header-left {
  display: flex;
  align-items: center;
  gap: $spacing-md;
  min-width: 0;
}

// 折叠按钮：去掉默认内边距，图标更紧凑
.admin-layout__collapse {
  min-width: 44px;
  min-height: 44px;
  font-size: 18px;
}

// 用户下拉触发器：头像 + 昵称 + 箭头
.admin-layout__user-trigger {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  min-height: 44px;
  padding: 0 $spacing-xs;
  color: $text-regular;
  background: transparent;
  border: 0;
  cursor: pointer;
}

// 文字头像：主色浅底 + 主色文字
.admin-layout__avatar {
  color: $color-primary-dark;
  background-color: rgba($color-primary, 0.15);
}

// 昵称
.admin-layout__nickname {
  font-size: $font-size-base;
  color: $text-regular;
}

// 内容区限宽；表格在自己容器内滚动，不把整个页面撑宽
.admin-layout__main {
  width: 100%;
  max-width: calc(#{$content-max-width} + #{$spacing-xl * 2});
  margin: 0 auto;
  padding: $spacing-xl;
  overflow: visible;
  background-color: $bg-page;
}

// 侧边菜单：去掉 el-menu 默认右边框
:deep(.el-menu) {
  border-right: none;
}

// 菜单项边缘略收进，激活态比侧栏亮一级
:deep(.el-menu-item) {
  margin: $spacing-xs $spacing-sm;
  border-radius: $radius-sm;
}

// 当前管理模块用白字与浅色底共同标记。
:deep(.el-menu-item.is-active) {
  color: $bg-white;
  font-weight: 600;
  background-color: rgba($bg-white, 0.14);
}

// 小屏使用现有图标导航，保留所有管理入口；不增加一套菜单或设备检测。
@media (max-width: $bp-mobile) {
  .admin-layout__aside {
    width: 64px;
  }

  // 品牌只保留图标，标题和账号昵称收起以让出操作空间。
  .admin-layout__brand-text,
  .admin-layout__nickname,
  .admin-layout__collapse {
    display: none;
  }

  // 此断点固定窄侧栏，因此不受桌面折叠状态影响。
  :deep(.el-menu) {
    width: 64px;
  }

  // 图标仍有原菜单标题可读，视觉只保留图标。
  :deep(.el-menu-item) {
    justify-content: center;
    padding: 0 !important;
  }

  // 桌面未折叠时的 title 插槽文字在窄侧栏隐藏。
  :deep(.el-menu-item > span) {
    display: none;
  }

  // 图标水平居中，不额外占右边距。
  :deep(.el-menu-item .el-icon) {
    margin-right: 0;
  }

  // 页头与内容同时收窄，不让侧栏挤出横向滚动。
  .admin-layout__header {
    gap: $spacing-sm;
    padding: 0 $spacing-md;
  }

  // 正文保留手机端可读的边缘。
  .admin-layout__main {
    padding: $spacing-md;
  }
}
</style>
