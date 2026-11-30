// Korean strings, the reference table. Screen code never writes text directly: it calls t().
export const ko = {
  'panel.title': '봇 보드',
  'panel.notReady': '{name} 화면은 아직 준비 중입니다.',
}

export type MessageKey = keyof typeof ko
