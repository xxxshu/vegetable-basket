<!--
  「我的」聚合账号、邀请码、家庭成员和偏好。加入家庭后重新加载当前页面，
  使菜谱缓存和计划、采购等页面从新家庭重新读取数据。
-->
<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowRight, DataAnalysis, SwitchButton } from '@element-plus/icons-vue'

import { getIngredients } from '@/api/dict'
import { getFamily, getFamilyMembers, joinFamily, updateFamily } from '@/api/family'
import { useLogout } from '@/composables/useLogout'
import { useUserStore } from '@/stores'
import { DEFAULT_PANTRY } from '@/utils/constants'

const router = useRouter()
const userStore = useUserStore()
// 退出登录流程与布局共用同一 composable（R7 提取，避免三处重复写确认/清路由逻辑）
const { logout } = useLogout()

/** 使用已有路由跳转到统计页，为手机保留统计入口。 */
function goStats() {
  router.push('/stats')
}

// 设置与成员数据分别加载，食材字典暂不可用时仍可查看家庭。
const loading = ref(true)
const settingsError = ref(false)
const saving = ref(false)
const membersLoading = ref(true)
const membersError = ref(false)

// 显示当前账号及从后端读到的实际成员，折叠面板初次进入默认展开。
const familyName = ref('我的家庭')
const members = ref([])
const memberPanels = ref(['members'])
const inviteCode = ref('')
const incomingCode = ref('')
const joining = ref(false)
const joinError = ref('')
const currentUser = computed(() => userStore.userInfo)
const currentMember = computed(() =>
  members.value.find((member) => member.id === currentUser.value?.id),
)
const isOwner = computed(
  () => currentMember.value?.isFamilyOwner ?? currentUser.value?.isFamilyOwner,
)
const roleLabel = computed(() => (isOwner.value ? '户主' : '成员'))
const canJoin = computed(
  () => members.value.length === 1 && members.value[0].id === currentUser.value?.id,
)

// 表单数据：weekBudgetYuan 是「元」展示值，提交时 ×100 转成分存后端
const form = reactive({
  weekBudgetYuan: 400,
  preferences: [],
  defaultPantry: [],
})

// 食材字典：忌口/常备调料下拉的原始数据（含品类与别名）
const ingredientList = ref([])

// 过滤脏食材名：数据源里偶有「2cm / 小料 / 香叶两片」等解析残渣，不能出现在设置下拉里
const INVALID_OPTION_RE = /\d|[a-zA-Z]|小料|适量|少许|若干|两片|一片|左右|厘米|cm/

/** 判断名称是否适合作为食材选项。接收名称并返回布尔值，只用于筛选字典。 */
function isCleanOptionName(name) {
  // 去掉字典首尾空格后才检查长度与残留的用量词。
  const text = String(name || '').trim()
  return Boolean(text) && text.length <= 8 && !INVALID_OPTION_RE.test(text)
}

/** 接收食材字典及是否包含别名，返回去重后的候选名称，不修改字典。 */
function toOptionNames(items, includeAliases = true) {
  // 名称与别名可能来自多个食材条目，统一以名称去重。
  const names = new Set()
  items.forEach((item) => {
    // 忽略混入用量或备注的名称，保留别名搜索能力。
    if (isCleanOptionName(item.name)) names.add(item.name)
    if (includeAliases) {
      ;(item.aliases || []).forEach((alias) => {
        // 别名和主名称使用同一过滤规则。
        if (isCleanOptionName(alias)) names.add(alias)
      })
    }
  })
  return [...names]
}

// 忌口下拉：所有合法食材名称（含别名，便于按「虾」这类别名选择）
const preferenceOptions = computed(() => [
  ...new Set([...toOptionNames(ingredientList.value), ...form.preferences, ...form.defaultPantry]),
])

// 常备调料下拉（用户验收意见）：只展示常用调料选项 + 当前已选值；
// 不再把食材字典全部丢进来（生成字典里会有「2cm / 小料 / 香叶两片」等脏数据）
const pantryOptions = computed(() => [...new Set([...DEFAULT_PANTRY, ...form.defaultPantry])])

const formRef = ref(null)

// 成员数由实际成员决定，周预算仍可在本阶段编辑。
const rules = {
  weekBudgetYuan: [{ required: true, message: '请填写周预算', trigger: 'change' }],
}

/**
 * 加载家庭设置与食材字典
 * 副作用：更新 loading / form / ingredientList
 */
async function loadSettings() {
  // 重试期间保留当前页面的成员面板，只刷新设置分组。
  loading.value = true
  settingsError.value = false
  try {
    const [family, ingredientListData] = await Promise.all([getFamily(), getIngredients()])
    familyName.value = family.name || '我的家庭'
    // 元展示：分 / 100（40000 分 → 400 元）
    form.weekBudgetYuan = family.weekBudgetFen / 100
    // 复制一份数组，避免直接改到接口返回对象
    form.preferences = [...family.preferences]
    form.defaultPantry = [...family.defaultPantry]
    ingredientList.value = ingredientListData
  } catch {
    // 获取失败时隐藏旧表单，避免将本地初始值保存到家庭。
    settingsError.value = true
  } finally {
    loading.value = false
  }
}

/** 查询当前家庭成员和自己的邀请码，用于成员列表和加入入口。 */
async function loadMembers() {
  // 加载与重试时暂停加入和复制操作。
  membersLoading.value = true
  membersError.value = false
  try {
    const family = await getFamilyMembers()
    members.value = family.members
    inviteCode.value = family.inviteCode
  } catch {
    // 请求层提示具体错误，页面给出重试入口。
    membersError.value = true
  } finally {
    membersLoading.value = false
  }
}

/** 进入「我的」时并行查询成员和设置，两块各自显示加载状态。 */
onMounted(() => {
  // 加入成功会重载当前页，从历史条目读取一次提示标记并立即清除。
  const { joinedFamilyId, ...routeState } = window.history.state || {}
  if (joinedFamilyId) {
    window.history.replaceState(routeState, '')
    if (joinedFamilyId === currentUser.value?.familyId) ElMessage.success('已加入新家庭')
  }

  // 两块数据各自加载，单处故障不会阻挡另一块。
  loadMembers()
  loadSettings()
})

/** 把当前账号的邀请码复制到剪贴板，无法复制时保留可选择的原文。 */
async function copyInviteCode() {
  try {
    // 浏览器剪贴板可能无法使用，复制失败时仍可在页面上选中代码。
    await navigator.clipboard.writeText(inviteCode.value)
    ElMessage.success('邀请码已复制')
  } catch {
    ElMessage.error('无法自动复制，请选中邀请码后手动复制')
  }
}

/** 校验邀请码并确认旧家庭清理，加入成功后更新会话并重新加载「我的」。 */
async function handleJoin() {
  // 页面人数用于控制入口，正式加入时后端会再次核对。
  if (!canJoin.value || joining.value || saving.value) return
  const code = incomingCode.value.trim().toUpperCase()
  if (!code) {
    joinError.value = '请输入邀请码'
    return
  }
  if (code === inviteCode.value) {
    joinError.value = '这是你自己的邀请码，请输入其他家庭的邀请码'
    return
  }
  if (!/^[0-9A-F]{10}$/.test(code)) {
    joinError.value = '请输入 10 位邀请码（数字或 A–F）'
    return
  }

  // 从打开确认框开始锁定加入按钮，避免重复打开或同时保存旧设置。
  const sessionToken = userStore.token
  const originalFamilyId = currentUser.value?.familyId
  joining.value = true
  joinError.value = ''
  try {
    // 确认框明确列出会被清理的数据，取消时不调用接口。
    const confirmed = await ElMessageBox.confirm(
      '加入后，原家庭的计划、采购、核算、冰箱、支出和饮食偏好会永久删除。你将使用新家庭的数据。',
      '确认加入家庭？',
      {
        type: 'warning',
        confirmButtonType: 'danger',
        confirmButtonText: '确认加入',
        cancelButtonText: '取消',
        autofocus: false,
      },
    )
      .then(() => true)
      .catch(() => false)
    if (!confirmed || sessionToken !== userStore.token) return

    const user = await joinFamily(code).catch(async (error) => {
      if (sessionToken !== userStore.token) throw error

      // 响应丢失时事务仍可能已提交。先查实际归属，成功切换就走同一条刷新路径。
      const latestUser = await userStore.fetchUserInfo().catch(() => null)
      if (latestUser?.familyId && latestUser.familyId !== originalFamilyId) return latestUser
      throw error
    })
    // 请求迟到时不能覆盖已切换的账号。
    if (sessionToken !== userStore.token) return

    // 刷新前先保存新的家庭身份，重载时清空所有旧组件与菜谱 keep-alive 缓存。
    userStore.setUser(user)
    userStore.$persist()
    window.history.replaceState({ ...window.history.state, joinedFamilyId: user.familyId }, '')
    window.location.reload()
  } catch (error) {
    // 请求层会将业务码错误转换为 Error，输入旁也保留后端返回的具体原因。
    if (sessionToken !== userStore.token) return
    joinError.value =
      error?.response?.data?.message ||
      (!error?.isAxiosError && error?.message) ||
      '加入失败，请检查网络后重试'
  } finally {
    joining.value = false
  }
}

/**
 * 保存设置
 * 副作用：调 PUT /family 成功后提示；预算/偏好立即被统计页与后续采购生成读取
 */
async function handleSave() {
  // 只在当前家庭设置读成功且没有加入请求时保存。
  if (settingsError.value || loading.value || joining.value || saving.value) return

  // 校验期间占用保存状态，避免校验完成前开始切换家庭。
  saving.value = true
  try {
    const valid = await formRef.value?.validate().catch(() => false)
    if (!valid) return

    // 只提交可编辑的预算与偏好，成员人数由后端实时统计。
    await updateFamily({
      // 元 → 分：四舍五入成整数分，避免 0.1 元这类小数误差
      weekBudgetFen: Math.round(Number(form.weekBudgetYuan || 0) * 100),
      preferences: form.preferences,
      defaultPantry: form.defaultPantry,
    })
    ElMessage.success('家庭设置已保存')
  } catch {
    // 失败提示由请求层统一弹出
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="settings-page">
    <!-- 页头保留原来的保存入口，保存范围仅限本页下方的设置表单。 -->
    <header class="page-heading">
      <h1 class="page-title">我的</h1>
      <!-- 数据尚未加载时禁用保存，避免提交本地默认值。 -->
      <div class="page-actions">
        <el-button
          type="primary"
          :disabled="loading || settingsError || joining"
          :loading="saving"
          @click="handleSave"
        >
          保存设置
        </el-button>
      </div>
    </header>

    <!-- 家庭分组集中显示当前账号、成员和加入操作。 -->
    <section aria-labelledby="family-heading" class="settings__family">
      <!-- 继任后打开本页即可看到真实家庭身份。 -->
      <header class="settings__family-heading">
        <div>
          <h2 id="family-heading">{{ familyName }}</h2>
          <p v-if="currentUser" class="settings__account">
            {{ currentUser.nickname || currentUser.username }} · {{ roleLabel }}
          </p>
        </div>
        <span v-if="!membersLoading && !membersError" class="settings__count">
          {{ members.length }} / 8 人
        </span>
      </header>

      <!-- 成员接口先加载后显示邀请码，失败时可单独重试。 -->
      <el-skeleton v-if="membersLoading" animated :rows="3" />
      <div v-else-if="membersError" class="settings__status" role="status">
        <p>暂时无法加载邀请码和成员。</p>
        <el-button @click="loadMembers">重试</el-button>
      </div>

      <!-- 成员面板默认展开，邀请操作位于列表上方。 -->
      <template v-else>
        <div class="settings__invites">
          <!-- 邀请码可选中，无法自动复制时仍可手动复制。 -->
          <div class="settings__invite">
            <h3>我的邀请码</h3>
            <div class="settings__invite-action">
              <code class="settings__code">{{ inviteCode }}</code>
              <el-button :disabled="joining || !inviteCode" @click="copyInviteCode">
                复制邀请码
              </el-button>
            </div>
            <p class="settings__help">发给家人即可邀请他们加入当前家庭。</p>
          </div>

          <!-- 独居时才开放加入入口，提交时由服务端重新校验实际人数。 -->
          <div class="settings__invite">
            <h3>加入其他家庭</h3>
            <form v-if="canJoin" @submit.prevent="handleJoin">
              <div class="settings__invite-action">
                <el-input
                  v-model="incomingCode"
                  aria-label="其他家庭的邀请码"
                  :aria-describedby="joinError ? 'join-error' : undefined"
                  :aria-invalid="Boolean(joinError)"
                  :disabled="joining"
                  placeholder="输入邀请码"
                  autocapitalize="characters"
                  autocomplete="off"
                  spellcheck="false"
                  @input="joinError = ''"
                />
                <el-button native-type="submit" :disabled="saving || joining" :loading="joining">
                  加入家庭
                </el-button>
              </div>
              <p v-if="joinError" id="join-error" class="settings__join-error" role="alert">
                {{ joinError }}
              </p>
            </form>
            <p v-else class="settings__help">当前家庭有其他成员，无法加入其他家庭。</p>
          </div>
        </div>

        <!-- 成员列表使用实际账号数据，同时标出谁是户主和当前账号。 -->
        <el-collapse v-model="memberPanels" class="settings__members">
          <el-collapse-item title="家庭成员" name="members">
            <ul class="settings__member-list">
              <li v-for="member in members" :key="member.id" class="settings__member">
                <div class="settings__member-name">
                  <strong>{{ member.nickname || member.username }}</strong>
                  <span v-if="member.nickname && member.nickname !== member.username">
                    {{ member.username }}
                  </span>
                </div>
                <span class="settings__member-role">
                  {{ member.isFamilyOwner ? '户主' : '成员' }}
                  <template v-if="member.id === currentUser?.id"> · 我</template>
                </span>
              </li>
            </ul>
          </el-collapse-item>
        </el-collapse>
      </template>
    </section>

    <!-- 设置数据独立重试，加入进行中禁用即将离开的家庭的设置表单。 -->
    <section aria-labelledby="preferences-heading" class="settings__preferences">
      <h2 id="preferences-heading">家庭设置</h2>
      <el-skeleton v-if="loading" animated :rows="5" />
      <div v-else-if="settingsError" class="settings__status" role="status">
        <p>暂时无法加载家庭设置。</p>
        <el-button @click="loadSettings">重试</el-button>
      </div>
      <el-form
        v-else
        ref="formRef"
        :model="form"
        :rules="rules"
        :disabled="joining"
        label-width="110px"
        class="settings__form"
      >
        <!-- 基础设置：周预算（元） -->
        <el-form-item label="周预算" prop="weekBudgetYuan">
          <el-input-number
            v-model="form.weekBudgetYuan"
            :min="0"
            :max="100000"
            :precision="2"
            :step="10"
          />
          <span class="settings__unit">元 / 周</span>
          <span class="settings__hint">显示在统计页支出趋势的预算线上</span>
        </el-form-item>

        <!-- 忌口：多选 + 可输入别名（例如输入「虾」，聚合时会按别名归一到基围虾） -->
        <el-form-item label="忌口食材" prop="preferences">
          <el-select
            v-model="form.preferences"
            multiple
            filterable
            allow-create
            default-first-option
            collapse-tags
            collapse-tags-tooltip
            placeholder="选择或输入忌口食材（如：虾）"
            class="settings__select"
          >
            <el-option v-for="name in preferenceOptions" :key="name" :label="name" :value="name" />
          </el-select>
          <p class="settings__help">
            生成采购清单时会过滤掉忌口食材；支持输入别名（如「虾」= 基围虾，聚合时自动归一）
          </p>
        </el-form-item>

        <!-- 常备调料：默认已带 DEFAULT_PANTRY，不写进采购清单 -->
        <el-form-item label="常备调料" prop="defaultPantry">
          <el-select
            v-model="form.defaultPantry"
            multiple
            filterable
            allow-create
            default-first-option
            collapse-tags
            collapse-tags-tooltip
            placeholder="默认不写进采购清单的调料"
            class="settings__select"
          >
            <el-option v-for="name in pantryOptions" :key="name" :label="name" :value="name" />
          </el-select>
          <p class="settings__help">
            默认已包含油 / 盐 / 糖 /
            生抽等；下拉只展示常用调料，其他调料可直接输入。这些调料不会出现在采购清单里。
          </p>
        </el-form-item>

        <!-- 生效时机提醒：已确认的采购清单锁定，不会因为改设置自动变化 -->
        <el-alert
          type="info"
          :closable="false"
          show-icon
          title="修改忌口 / 常备调料后，已确认的采购清单不会自动变化；重新生成采购清单后生效。"
        />
      </el-form>
    </section>

    <!-- 手机统计入口沿用原路径，退出登录在设置页和布局间共用原有流程。 -->
    <div class="settings__quick">
      <button
        type="button"
        class="settings__quick-item settings__quick-item--mobile"
        @click="goStats"
      >
        <el-icon class="settings__quick-icon"><DataAnalysis /></el-icon>
        <span class="settings__quick-label">数据统计</span>
        <el-icon class="settings__quick-arrow"><ArrowRight /></el-icon>
      </button>
      <button type="button" class="settings__quick-item" :disabled="joining" @click="logout">
        <el-icon class="settings__quick-icon"><SwitchButton /></el-icon>
        <span class="settings__quick-label">退出登录</span>
        <el-icon class="settings__quick-arrow"><ArrowRight /></el-icon>
      </button>
    </div>
  </section>
</template>

<style scoped lang="scss">
// 家庭、偏好和退出入口沿用原页面的内容宽度与白色任务分组。
.settings__family,
.settings__preferences,
.settings__quick {
  max-width: 880px;
}

// 两个业务分组之间保留间距，比组内操作之间的距离更明显。
.settings__family,
.settings__preferences {
  margin-bottom: $spacing-md;
  padding: $spacing-lg;
  background-color: $bg-white;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
}

// 分组标题遵循原项目子标题大小，不与页面标题竞争。
.settings__family h2,
.settings__preferences h2 {
  font-size: $font-size-md;
  line-height: 1.4;
}

// 家庭名称和实际成员总数各占一端，长名称可换行。
.settings__family-heading {
  display: flex;
  gap: $spacing-sm;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: $spacing-md;
  overflow-wrap: anywhere;
}

// 账号和家庭身份是家庭标题的辅助信息。
.settings__account,
.settings__count {
  color: $text-regular;
  font-size: $font-size-sm;
}

// 成员总数在长名称右侧保持完整。
.settings__count {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

// 邀请和加入是同组的两个操作，桌面左右对齐。
.settings__invites {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: $spacing-lg;
  margin-bottom: $spacing-md;
}

// 邀请操作标题紧邻控件，便于区分自己的码与输入位置。
.settings__invite h3 {
  margin-bottom: $spacing-sm;
  font-size: $font-size-base;
}

// 文本或输入和对应操作同排，输入允许收缩给按钮腾空间。
.settings__invite-action {
  display: flex;
  gap: $spacing-sm;
  align-items: center;
}

// 按钮保持完整文案，邀请码和输入承担剩余宽度。
.settings__invite-action .el-button {
  flex-shrink: 0;
}

// 邀请码与输入框保持相近的视觉权重，并支持鼠标或触摸选中。
.settings__code {
  display: block;
  min-width: 0;
  padding: 6px $spacing-sm;
  border-radius: $radius-sm;
  color: $text-primary;
  background: $bg-page;
  font-size: $font-size-sm;
  line-height: 20px;
  overflow-wrap: anywhere;
  user-select: all;
}

// 长用户名称允许换行，户主/成员身份标记始终可读。
.settings__member {
  display: flex;
  gap: $spacing-sm;
  justify-content: space-between;
  padding: $spacing-sm 0;
}

// 用分隔线标明成员行边界，避免把每个成员包成独立卡片。
.settings__member + .settings__member {
  border-top: 1px solid $border-color-light;
}

// 列表使用原生语义，去掉默认标记以贴合家庭分组。
.settings__member-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

// 账号副名和昵称并排，空间不足时副名自然折行。
.settings__member-name {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  column-gap: $spacing-sm;
  overflow-wrap: anywhere;
}

// 角色和副名弱化显示，主名单先被扫到。
.settings__member-name span,
.settings__member-role {
  color: $text-secondary;
}

// 角色是一段短标签，不随昵称宽度折行。
.settings__member-role {
  flex-shrink: 0;
}

// 成员面板使用已有折叠组件，主题线色与家庭面板边界一致。
.settings__members {
  --el-collapse-border-color: #{$border-color-light};
  --el-collapse-header-font-size: #{$font-size-base};
}

// 折叠标题在操作和名单之间承担分组作用。
.settings__members :deep(.el-collapse-item__header) {
  font-weight: 600;
}

// 列表行已自带间距，去掉组件库默认的底部留白。
.settings__members :deep(.el-collapse-item__content) {
  padding-bottom: 0;
}

// 家庭设置标题与第一项之间留出常规表单间距。
.settings__preferences h2 {
  margin-bottom: $spacing-md;
}

// 加入错误贴着输入展示，便于在更正邀请码时回看。
.settings__join-error {
  margin-top: $spacing-xs;
  color: $color-danger;
  font-size: $font-size-xs;
  line-height: 1.5;
}

// 加载失败后的重试靠近对应解释，窄屏时允许按钮换行。
.settings__status {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm;
  align-items: center;
}

// 多选下拉：占满一行宽度
.settings__select {
  width: 100%;
}

// 单位：跟在输入框右侧
.settings__unit {
  margin-left: $spacing-sm;
  font-size: $font-size-base;
  color: $text-regular;
}

// 字段说明：小字弱化，跟在控件右侧
.settings__hint {
  margin-left: $spacing-md;
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 字段帮助文案：单独占一行
.settings__help {
  width: 100%;
  margin-top: $spacing-xs;
  font-size: $font-size-xs;
  line-height: 1.5;
  color: $text-secondary;
}

// 「我的」底部保留账号操作，手机额外提供统计页入口。
.settings__quick {
  display: grid;
  gap: $spacing-sm;
}

// 整行可点的入口复用原「我的」布局，图标、文案和箭头对齐。
.settings__quick-item {
  display: flex;
  gap: $spacing-sm;
  align-items: center;
  width: 100%;
  min-height: 44px;
  padding: $spacing-sm $spacing-md;
  font-size: $font-size-base;
  color: $text-primary;
  text-align: left;
  background-color: $bg-white;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
}

// 桌面隐藏手机专用入口，设置页的退出入口仍可用。
.settings__quick-item.settings__quick-item--mobile {
  display: none;
}

// 鼠标和键盘都能识别当前操作目标。
.settings__quick-item:hover,
.settings__quick-item:focus-visible {
  border-color: $color-primary;
}

// 调用后端期间暂停退出操作，避免会话切换与加入同时修改状态。
.settings__quick-item:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

// 图标沿用项目的 Element Plus 图标集与主题色。
.settings__quick-icon {
  font-size: $font-size-lg;
  color: $color-primary;
}

// 入口文案推开末尾箭头，整行都留作点击区域。
.settings__quick-label {
  flex: 1;
}

// 箭头只提供导航提示，正文保持主要层级。
.settings__quick-arrow {
  color: $text-secondary;
}

// 手机端并排的两组邀请操作改为单列，保持触摸高度。
@media (max-width: $bp-mobile) {
  // 设置分组与全局移动端横向间距匹配。
  .settings__family,
  .settings__preferences {
    padding: $spacing-md;
  }

  // 两类邀请码不在手机上争抢输入空间。
  .settings__invites {
    grid-template-columns: minmax(0, 1fr);
    gap: $spacing-md;
  }

  // 复制与加入都属于主要手持操作，保持至少 44px 触摸高度。
  .settings__invite-action :deep(.el-input__wrapper),
  .settings__invite-action .el-button {
    min-height: 44px;
  }

  // 手机统计入口沿用原 我的 页路径。
  .settings__quick-item.settings__quick-item--mobile {
    display: flex;
  }

  // 表单移动端化：Element Plus 默认 label 固定宽，这里改成上下结构（label 在上、控件占满整行）
  .settings__form :deep(.el-form-item) {
    display: block;
  }

  .settings__form :deep(.el-form-item__label) {
    width: auto !important;
    height: auto;
    margin-bottom: $spacing-xs;
    line-height: 1.4;
    justify-content: flex-start;
  }

  .settings__form :deep(.el-form-item__content) {
    margin-left: 0 !important;
  }

  // 数字输入框：手机上占满整行
  .settings__form :deep(.el-input-number) {
    width: 100%;
  }

  // 字段说明：放到控件下方，不再与控件挤同一行
  .settings__hint {
    display: block;
    width: 100%;
    margin-top: $spacing-xs;
    margin-left: 0;
  }
}
</style>
