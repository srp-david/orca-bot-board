// Lives outside panel/ on purpose: the panel imports it as ../shared/outside.ts.
type Mark = { from: string; typed: boolean }

export const OUTSIDE: Mark = { from: 'shared/outside.ts', typed: true }
