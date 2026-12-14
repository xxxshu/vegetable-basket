<!--
  「我的」聚合账号、邀请码、家庭成员和偏好。加入家庭后重新加载当前页面，
  使菜谱缓存和计划、采购等页面从新家庭重新读取数据。
-->
<script setup>
import { computed, onActivated, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { Dish, TakeawayBox } from '@element-plus/icons-vue'

import { getIngredients } from '@/api/dict'
import {
  clearFamilyActivities,
  getFamily,
  getFamilyActivities,
  getFamilyMembers,
  joinFamily,
  updateFamily,
} from '@/api/family'
import { useUserStore } from '@/stores'
import { DEFAULT_PANTRY } from '@/utils/constants'

const userStore = useUserStore()

// 设置与成员独立读取；字典暂不可用时仍可以查看家庭成员。
const loading = ref(true)
const settingsError = ref(false)
const saving = ref(false)
const saveFeedback = ref('')
const membersLoading = ref(true)
const membersError = ref(false)
const activities = ref([])
const activityLoading = ref(false)
const activitiesLoaded = ref(false)
const activityError = ref(false)
// 只在本页订阅窗口事件和定时检查，离开后释放。
let activityTimer = 0
const clearingActivities = ref(false)
const activityPanels = ref(['activities'])
const activityTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

// 保留接口顺序；仅把已知事件映射为要展示的动词、图标与北京时间。
const activityRows = computed(() =>
  activities.value.map((activity) => ({
    ...activity,
    action: activity.type === 'want_recipe' ? '想吃' : '入库了',
    icon: activity.type === 'want_recipe' ? Dish : TakeawayBox,
    timeLabel: activityTime.format(new Date(activity.createdAt)),
  })),
)

// 用实际成员确定当前身份与加入资格，不依赖旧的手填人数。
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

// 家庭偏好在编辑态与接口返回分开保存，食材字典提供下拉候选。
const form = reactive({ preferences: [], defaultPantry: [] })
const ingredientList = ref([])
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

/** 读取当前账号的可见动态。无参数和返回值，更新列表与加载反馈。 */
async function loadActivities() {
  // onActivated 和 onMounted 在缓存场景可能连续触发，不重复发请求。
  if (document.hidden || activityLoading.value || clearingActivities.value || joining.value) return
  const familyId = currentUser.value?.familyId
  const token = userStore.token
  if (!familyId) return
  activityLoading.value = true
  try {
    const rows = await getFamilyActivities()
    // 只有原会话仍在本家庭时，才更新页面列表。
    if (familyId === currentUser.value?.familyId && token === userStore.token) {
      activities.value = rows
      activityError.value = false
    }
  } catch {
    // 自动检查失败时保留已加载的动态，恢复后再更新。
    activityError.value = true
  } finally {
    activitiesLoaded.value = true
    activityLoading.value = false
  }
}

/** 清空当前账号的可见动态。无参数和返回值，确认成功后补查新到的消息。 */
async function handleClearActivities() {
  // 首次加载、加入家庭或上一次清空还未完成时，不提交第二次操作。
  if (
    clearingActivities.value ||
    activityLoading.value ||
    joining.value ||
    !activities.value.length
  )
    return
  const token = userStore.token
  const familyId = currentUser.value?.familyId
  clearingActivities.value = true
  try {
    // 确认窗口说明影响范围，避免误以为会删除其他成员的动态。
    const confirmed = await ElMessageBox.confirm(
      '清空当前账号已收到的动态？其他家庭成员仍能看到这些动态。',
      '清空家庭动态',
      { confirmButtonText: '清空', cancelButtonText: '取消', type: 'warning' },
    ).then(
      () => true,
      () => false,
    )
    if (!confirmed || token !== userStore.token || familyId !== currentUser.value?.familyId) return

    await clearFamilyActivities()
    // 清空途中如果切换账号，就由新页面读取新账号的动态。
    if (token !== userStore.token || familyId !== currentUser.value?.familyId) return
    activities.value = []
    activityError.value = false
    ElMessage.success('已清空你的家庭动态')
  } catch {
    // 失败时保留旧列表，请求层展示原因。
    return
  } finally {
    clearingActivities.value = false
  }
  // 上一次查询已经结束，清空后补读可能在提交之后到达的动态。
  await loadActivities()
}

/** 进入「我的」时并行查询成员、设置和动态，各自显示加载状态。 */
onMounted(() => {
  // 加入成功会重载当前页，从历史条目读取一次提示标记并立即清除。
  const { joinedFamilyId, ...routeState } = window.history.state || {}
  if (joinedFamilyId) {
    window.history.replaceState(routeState, '')
    if (joinedFamilyId === currentUser.value?.familyId) ElMessage.success('已加入新家庭')
  }

  // 各组独立加载，单处故障不会阻挡其他组。
  loadMembers()
  loadSettings()
  loadActivities()
  // 页面在前台时定时读取，切回标签页或窗口时不用等待下一次检查。
  activityTimer = window.setInterval(loadActivities, 4000)
  window.addEventListener('focus', loadActivities)
  document.addEventListener('visibilitychange', loadActivities)
})

// 缓存恢复时重新读取当前账号的动态。
onActivated(loadActivities)
/** 离开本页时清理定时器和事件，无参数和返回值。 */
onBeforeUnmount(() => {
  // 其他业务页面不需要后台读取动态。
  window.clearInterval(activityTimer)
  window.removeEventListener('focus', loadActivities)
  document.removeEventListener('visibilitychange', loadActivities)
})

/**
 * 兜底复制：navigator.clipboard 只在「安全上下文」可用（https 或 localhost）。
 * 本系统可能以 http://域名:端口 形式部署，此时 Clipboard API 不存在，
 * 必须退回到隐藏 textarea + execCommand('copy')，否则一律复制失败。
 */
function fallbackCopyText(text) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '0'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  // iOS Safari 只调 select() 可能选不中，补一个 setSelectionRange
  try {
    textarea.setSelectionRange(0, textarea.value.length)
  } catch {
    /* 个别环境不支持，忽略 */
  }
  const copied = document.execCommand('copy')
  document.body.removeChild(textarea)
  return copied
}

/** 把当前账号的邀请码复制到剪贴板，无法复制时保留可选择的原文。 */
async function copyInviteCode() {
  const code = inviteCode.value
  if (!code) return
  // 1) 安全上下文优先用 Clipboard API
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(code)
      ElMessage.success('邀请码已复制')
      return
    } catch {
      // 权限被拒（如 iframe / 用户拒绝），继续走兜底
    }
  }
  // 2) HTTP 部署时 navigator.clipboard 根本不存在，用 execCommand 兜底
  if (fallbackCopyText(code)) {
    ElMessage.success('邀请码已复制')
  } else {
    ElMessage.error('无法自动复制，请选中邀请码后手动复制')
  }
}

/** 校验邀请码并确认旧家庭清理，加入成功后更新会话并重新加载「我的」。 */
async function handleJoin() {
  // 页面人数用于控制入口，正式加入时后端会再次核对。
  if (!canJoin.value || joining.value || saving.value || clearingActivities.value) return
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
      '加入后，原家庭的计划、采购、冰箱和饮食偏好会永久删除。你将使用新家庭的数据。',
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
 * 选中即保存，只送改动的一组，不覆盖其他成员刚改的另一组。
 * @param {'preferences'|'defaultPantry'} field 本次修改的偏好组
 * @param {string[]} values 控件提交的完整新选项
 * @returns {Promise<void>} 先展示新值，成功以服务端为准，失败恢复旧值
 */
async function savePreference(field, values) {
  // 一个请求完成再允许下一次修改，避免两次保存的响应覆盖彼此。
  if (settingsError.value || loading.value || joining.value || saving.value) return
  // 保留上一次已确认的数组供失败恢复；新值单独复制。
  const previous = form[field]
  const token = userStore.token
  const familyId = currentUser.value?.familyId
  form[field] = [...values]
  saveFeedback.value = '正在保存…'
  saving.value = true
  try {
    // 接口只替换传入的一组，与其他成员修改另一个字段互不覆盖。
    const family = await updateFamily({ [field]: form[field] })
    if (token !== userStore.token || familyId !== currentUser.value?.familyId) return
    form[field] = [...family[field]]
    saveFeedback.value = '已保存到家庭设置'
  } catch {
    // 失败时恢复上一次加载或确认保存过的值，用户可以重新选择。
    if (token !== userStore.token || familyId !== currentUser.value?.familyId) return
    form[field] = previous
    saveFeedback.value = '保存未确认，已恢复此前的选项。'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="settings-page">
    <!-- 页头只显示页面名称，偏好在选择时自动保存。 -->
    <header class="page-heading">
      <h1 class="page-title">我的</h1>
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
                <el-button
                  native-type="submit"
                  :disabled="saving || joining || clearingActivities"
                  :loading="joining"
                >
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

    <!-- 家庭动态默认展开。清空放在内容区，避免干扰折叠标题的键盘操作。 -->
    <section aria-label="家庭动态" class="settings__activity">
      <el-collapse v-model="activityPanels" class="settings__activity-collapse">
        <el-collapse-item title="家庭动态" name="activities">
          <div class="settings__activity-actions">
            <el-button
              aria-label="清空我的家庭动态"
              size="small"
              :disabled="joining || activityLoading || !activityRows.length"
              :loading="clearingActivities"
              @click="handleClearActivities"
            >
              清空
            </el-button>
          </div>
          <!-- 后续检查不显示首屏骨架，网络异常时保留上次收到的动态。 -->
          <p v-if="activityError" class="settings__help" role="status">
            暂时无法更新家庭动态，恢复连接后会自动重试。
          </p>
          <el-skeleton v-if="!activitiesLoaded" animated :rows="2" />
          <p v-else-if="!activityRows.length && !activityError" class="settings__help">
            暂无家庭动态。
          </p>
          <ul v-else-if="activityRows.length" class="settings__activity-list">
            <li v-for="activity in activityRows" :key="activity.id" class="settings__activity-row">
              <el-icon aria-hidden="true"><component :is="activity.icon" /></el-icon>
              <p>
                <strong>{{ activity.actorName }}</strong> {{ activity.action }}
                <strong>{{ activity.objectName }}</strong>
              </p>
              <time :datetime="activity.createdAt">{{ activity.timeLabel }}</time>
            </li>
          </ul>
        </el-collapse-item>
      </el-collapse>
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
        :model="form"
        :disabled="joining || saving"
        label-width="110px"
        class="settings__form"
      >
        <!-- 忌口：多选 + 可输入别名（例如输入「虾」，推荐时会按别名归一到基围虾） -->
        <el-form-item label="忌口食材" prop="preferences">
          <el-select
            :model-value="form.preferences"
            @update:model-value="savePreference('preferences', $event)"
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
            命中忌口的菜谱排在末尾，智能配菜会避开。已安排菜谱的食材仍会出现在采购清单里。
          </p>
        </el-form-item>

        <!-- 常备调料：默认已带 DEFAULT_PANTRY，不写进采购清单 -->
        <el-form-item label="常备调料" prop="defaultPantry">
          <el-select
            :model-value="form.defaultPantry"
            @update:model-value="savePreference('defaultPantry', $event)"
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
        <!-- 反馈自动保存结果，读屏也能感知提交成功或失败。 -->
        <p class="settings__help settings__save-feedback" role="status">{{ saveFeedback }}</p>
      </el-form>
    </section>
  </section>
</template>

<style scoped lang="scss">
// 三张卡片铺满页面内容区，组间留白大于组内操作间距。
.settings__family,
.settings__activity,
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

// 外层已经有边框，动态面板标题与卡片内容共用左右边缘。
.settings__activity-collapse {
  border: 0;
}

// 清空是当前面板的操作，与事件列表共用右边界。
.settings__activity-actions {
  display: flex;
  justify-content: flex-end;
  margin-bottom: $spacing-sm;
}

// 一组列表共用分隔线、不叠加内卡边框。
.settings__activity-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

// 图标、事件、时间分栏，长名称在中间列换行而不挤到时间。
.settings__activity-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: baseline;
  gap: $spacing-sm;
  padding: $spacing-sm 0;
  border-top: 1px solid $border-color-light;
  color: $text-primary;
  font-size: $font-size-sm;
  overflow-wrap: anywhere;
}

// 图标辅助浏览，文案仍完整说明事件。
.settings__activity-row .el-icon {
  align-self: start;
  margin-top: 3px;
  color: $color-primary;
}

// 时间不受事件长短影响，保持可快速比较的等宽数字。
.settings__activity-row time {
  color: $text-secondary;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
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
.settings__members,
.settings__activity-collapse {
  --el-collapse-border-color: #{$border-color-light};
  --el-collapse-header-font-size: #{$font-size-base};
}

// 折叠标题在操作和名单之间承担分组作用。
.settings__members :deep(.el-collapse-item__header),
.settings__activity-collapse :deep(.el-collapse-item__header) {
  font-weight: 600;
}

// 列表行已自带间距，去掉组件库默认的底部留白。
.settings__members :deep(.el-collapse-item__content),
.settings__activity-collapse :deep(.el-collapse-item__content) {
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

// 字段帮助文案：单独占一行
.settings__help {
  width: 100%;
  margin-top: $spacing-xs;
  font-size: $font-size-xs;
  line-height: 1.5;
  color: $text-secondary;
}

// 保留一行状态空间，选择调料时下方内容不会因提示抖动。
.settings__save-feedback {
  min-height: 1.5em;
}

// 手机端并排的两组邀请操作改为单列，保持触摸高度。
@media (max-width: $bp-mobile) {
  // 设置分组与全局移动端横向间距匹配。
  .settings__family,
  .settings__activity,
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
}
</style>
