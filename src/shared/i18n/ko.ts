// Korean strings, the reference table. Screen code never writes text directly: it calls t().
export const ko = {
  'panel.title': '봇 보드',
  'panel.notReady': '{name} 화면은 아직 준비 중입니다.',
  'status.idle': '봇 보드',
  'status.decisions': '결정 {count}',
  'status.tooltip': '결정 대기 {count}건',
  'status.tooltipCliFailing': '결정 대기 {count}건 · Orca CLI를 읽지 못함',
}

export type MessageKey = keyof typeof ko
