// ECharts 共用核心与画布渲染器。各图表在自己的异步组件中注册所需类型。
import * as echarts from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use(CanvasRenderer)

export { echarts }
