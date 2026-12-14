<script>
import { GaugeChart } from 'echarts/charts'

import { echarts } from '@/utils/echarts'

// 菜谱详情需要显示热量时才加载仪表盘代码。
echarts.use(GaugeChart)
</script>

<script setup>
import { computed, ref } from 'vue'

import { useChart } from '@/composables/useChart'

const props = defineProps({
  // 缺失值由父组件处理；这里仅为有来源的正数创建图表容器。
  kcal: { type: Number, required: true },
})

// 三档只用来读图，不表达建议摄入量或健康等级。
const firstCutoff = 300
const secondCutoff = 600
const chartRef = ref(null)
// 区间文字和仪表使用同一组分界值，避免仅凭色带判断。
const rangeLabel = computed(() => {
  if (props.kcal < firstCutoff) return `低于 ${firstCutoff} kcal`
  if (props.kcal < secondCutoff) return `${firstCutoff} 至不足 ${secondCutoff} kcal`
  return `${secondCutoff} kcal 及以上`
})

// 保持两个分界的实际数值；菜谱热量超出默认上限时扩展刻度，不截断读数。
const option = computed(() => {
  const max = Math.max(1000, Math.ceil(props.kcal / 100) * 100)
  return {
    animation: false,
    series: [
      {
        type: 'gauge',
        min: 0,
        max,
        startAngle: 180,
        endAngle: 0,
        center: ['50%', '88%'],
        radius: '92%',
        axisLine: {
          lineStyle: {
            width: 11,
            color: [
              [firstCutoff / max, '#c5dfd3'],
              [secondCutoff / max, '#82b99e'],
              [1, '#418767'],
            ],
          },
        },
        pointer: { length: '72%', width: 4, itemStyle: { color: '#243d32' } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        detail: { show: false },
        data: [{ value: props.kcal }],
      },
    ],
  }
})

// 抽屉关闭时父组件卸载本组件，useChart 会销毁画布并停止观察尺寸。
useChart(chartRef, option)
</script>

<template>
  <!-- 数值和区间由 HTML 给出，不依赖读屏解析画布，也不靠颜色区分等级。 -->
  <div class="calories-gauge">
    <div ref="chartRef" class="calories-gauge__chart" aria-hidden="true" />
    <div class="calories-gauge__value">
      <strong>{{ kcal }} <small>kcal</small></strong>
      <span>区间：{{ rangeLabel }}</span>
    </div>
  </div>
</template>

<style scoped lang="scss">
// 紧凑的图与读数并排，食材清单仍有足够空间。
.calories-gauge {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm $spacing-md;
  align-items: center;
}

// 固定画布尺寸，避免首次加载或读数变化引起布局跳动。
.calories-gauge__chart {
  width: 112px;
  height: 68px;
}

// 实际读数和区间分行，窄屏可自然换行。
.calories-gauge__value {
  display: grid;
  gap: $spacing-xs;
  color: $text-regular;
  font-size: $font-size-sm;
}

// 数量比单位和区间更醒目，仍保留正文的对比度。
.calories-gauge__value strong {
  color: $text-primary;
  font-size: $font-size-lg;
  font-variant-numeric: tabular-nums;
}

// 读数单位沿用正文大小，不与数字争层级。
.calories-gauge__value small {
  font-size: $font-size-sm;
  font-weight: 400;
}
</style>
