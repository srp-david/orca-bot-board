// The panel's styles: colours from Orca's variables only, and nothing moves when motion is off
// (docs/design.md 14).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ORCA_VARIABLES, checkCssColors, checkCssVariables, cssRules, listFiles, readRepoFile } from './guards.ts'

const cssRulesOf = (css: string) => checkCssColors('src/panel/x.css', css).map((v) => v.rule)
const valueRules = (value: string) => cssRulesOf(`a { color: ${value}; }`)

test('catches hex colours of every length', () => {
  for (const hex of ['#fff', '#FFF8', '#a1b2c3', '#a1b2c3d4']) assert.deepEqual(valueRules(hex), ['hex color'], hex)
})

test('catches colour functions, in any letter case', () => {
  for (const value of [
    'rgb(0 0 0)', 'rgba(0, 0, 0, .5)', 'RGB(1,2,3)', 'hsl(0 0% 0%)', 'hsla(0, 0%, 0%, 1)', 'hwb(0 0% 0%)',
    'lab(0 0 0)', 'lch(0 0 0)', 'oklab(0 0 0)', 'oklch(0 0 0)', 'color(srgb 0 0 0)',
  ]) {
    assert.deepEqual(valueRules(value), ['color function'], value)
  }
})

test('catches named colours, in any letter case and wherever a value has one', () => {
  for (const name of ['red', 'Black', 'WHITE', 'rebeccapurple', 'lightgoldenrodyellow', 'grey']) {
    assert.deepEqual(valueRules(name), ['named color'], name)
  }
  assert.deepEqual(valueRules('color-mix(in srgb, var(--orca-border) 50%, white)'), ['named color'])
  assert.deepEqual(cssRulesOf('a { border: 1px solid red }'), ['named color'], 'the last declaration needs no semicolon')
  assert.deepEqual(cssRulesOf('a { --mine: tomato; }'), ['named color'])
  assert.deepEqual(valueRules('var(--orca-ring, navy)'), ['named color'])
})

test('lets Orca variables, color-mix with transparent, and the colour keywords through', () => {
  for (const value of [
    'var(--orca-foreground)', 'color-mix(in srgb, var(--orca-border) 40%, transparent)', 'transparent', 'currentColor', 'inherit',
  ]) {
    assert.deepEqual(valueRules(value), [], value)
  }
})

test('does not take selectors, names, comments, strings or longer words for colours', () => {
  assert.deepEqual(cssRulesOf('#fade, #add:hover, .red { margin: 0; }'), [])
  assert.deepEqual(cssRulesOf('/* red #fff rgb(0 0 0) */ a { margin: 0; }'), [])
  assert.deepEqual(cssRulesOf('a { grid-area: red-box; width: var(--red); font-family: "Red Hat", sans-serif; }'), [])
  assert.deepEqual(cssRulesOf('a { content: "a;b{c}"; white-space: nowrap; }'), [])
})

test('a comment opener in a string or in a bare url hides nothing after it, nor does a quote in a comment', () => {
  for (const before of [
    'a::before { content: "/*"; }', "a::before { content: '/*'; }", String.raw`a { content: "\"/*"; }`, `a { content: "'/*"; }`,
    'a { background: url(x/*y.png); }', String.raw`.a\"b { content: "/*"; }`, `/* it's */ a { content: '/*'; }`, 'a { content: "/*\n; }',
  ]) {
    assert.deepEqual(cssRulesOf(`${before} b { color: #fff; } /* end */`), ['hex color'], before)
  }
  assert.deepEqual(cssRulesOf('a::before { content: "/* red */"; } /* "#fff" */'), [])
})

test('reports each line, inside nested rules and media queries too', () => {
  const css = 'a {\n  color: var(--orca-foreground);\n  &:hover { color: red; }\n}\n@media (width > 10px) {\n  b { color: #fff; }\n}\n'
  assert.deepEqual(checkCssColors('src/panel/x.css', css), [
    { file: 'src/panel/x.css', line: 3, rule: 'named color' },
    { file: 'src/panel/x.css', line: 6, rule: 'hex color' },
  ])
})

test('in HTML it reads style elements and style attributes only', () => {
  const html = '<p id="red">red #fff</p>\n<style media="all">\n  a { color: red; }\n</style>\n<p style="color: #fff">x</p>\n'
  assert.deepEqual(checkCssColors('src/panel/x.html', html), [
    { file: 'src/panel/x.html', line: 3, rule: 'named color' },
    { file: 'src/panel/x.html', line: 5, rule: 'hex color' },
  ])
})

const STYLE_BODY = 'b { color: #fff; }\nb { border-color: var(--brand); }\n'

/** The body starts right behind `before`, as a string left open ends at a line break. */
function assertBodyChecked(before: string, after = '</style>\n<p>red</p>\n') {
  const html = `${before}${STYLE_BODY}${after}`
  assert.deepEqual(checkCssColors('src/panel/x.html', html), [{ file: 'src/panel/x.html', line: 1, rule: 'hex color' }], html)
  assert.deepEqual(
    checkCssVariables('src/panel/x.html', html),
    [{ file: 'src/panel/x.html', line: 2, rule: 'unknown variable: --brand' }],
    html,
  )
}

test('a > in a quoted attribute does not end the style tag', () => {
  for (const tag of [
    '<style>', '<STYLE\tmedia=all >', '<style media="(width > 300px)">', "<style media='(width > 300px)'>",
    `<style media = "(300px < width) and (width > 1px)" title='a > "b'>`, `<style title="it's >" media="(width>1px)">`,
    '<style data-x=a"b data-y>', '<style data-x=a="b>', '<style data-x= >',
  ]) {
    assertBodyChecked(tag)
  }
  assertBodyChecked('<p title="<b>">red #fff</p><style-guide>color: red;</style-guide><style media="(width > 300px)">')
})

test('each style element is read on its own: what one leaves open hides nothing in the next', () => {
  for (const open of [
    '/* never closed', 'a { content: "x', "a { content: 'x", 'a { background: url(x', '@media (width > 1px) { a {', 'a { margin: 0; } \\',
  ]) {
    for (const end of ['</style>', '</style >', '</style x>']) {
      assertBodyChecked(`<style>${open}${end}<style media="(width > 300px)">`)
    }
  }
  assertBodyChecked('<style>a { margin: 0; }</style><p style="margin: 0 /* never closed"></p><style>')
})

test('a style element that is never closed is read to the end', () => {
  assertBodyChecked('<style>', '')
})

test('the lines of several style elements and attributes are those of the document', () => {
  const html = [
    '<p>', '<style media="(width > 300px)">', '  a { color: #fff; }', '</style>', '<p style="color: red">', '<style>/* open</style>',
    '<style', '  media="(width > 1px)"', '>b { color: var(--brand); } /* red', '*/ c { color: tan; }</style>', '',
  ].join('\n')
  assert.deepEqual(checkCssColors('src/panel/x.html', html).map((v) => [v.line, v.rule]), [
    [3, 'hex color'], [5, 'named color'], [10, 'named color'],
  ])
  assert.deepEqual(checkCssVariables('src/panel/x.html', html).map((v) => [v.line, v.rule]), [[9, 'unknown variable: --brand']])
})

const styleFiles = listFiles('src/panel').filter((f) => /\.(css|html)$/.test(f))

test('no colour is written in the panel styles', () => {
  assert.ok(styleFiles.includes('src/panel/panel.css'), 'scans panel.css')
  assert.ok(styleFiles.includes('src/panel/index.html'), 'scans index.html')
  assert.deepEqual(styleFiles.flatMap((f) => checkCssColors(f, readRepoFile(f))), [])
})

const css = readRepoFile('src/panel/panel.css')

const unknownIn = (css: string, file = 'src/panel/x.css') => checkCssVariables(file, css).map((v) => v.rule)

test('catches every variable that is not one Orca gives a frame', () => {
  assert.deepEqual(unknownIn('a { color: var(--brand); }'), ['unknown variable: --brand'])
  for (const [css, name] of [
    ['a { color: var(--orca-brand); }', '--orca-brand'],
    ['a { color: VAR( --brand ); }', '--brand'],
    ['a { color: var(/* x */ --brand, var(--orca-border)); }', '--brand'],
    ['a { color: color-mix(in srgb, var(--brand) 40%, transparent); }', '--brand'],
    ['a { color: var(--orca-ring, var(--brand)); }', '--brand'],
    ['a { color: var(--orca-Border); }', '--orca-Border'],
    ['a { --orca-brand: 1px; }', '--orca-brand'],
    ['a::before { content: "/*"; } b { color: var(--brand); } /* end */', '--brand'],
  ]) {
    assert.deepEqual(unknownIn(css), [`unknown variable: ${name}`], css)
  }
})

test('lets every variable Orca gives a frame through, and what only looks like one', () => {
  assert.equal(ORCA_VARIABLES.size, 22)
  for (const name of ORCA_VARIABLES) assert.deepEqual(unknownIn(`a { margin: var(--orca-${name}); }`), [], name)
  assert.deepEqual(unknownIn('/* var(--brand) */ .a--orca-b { content: "var(--brand)"; }'), [])
})

test('in HTML it reads the variables of styles only, each with its line', () => {
  const html = '<p>var(--brand)</p>\n<style>\n  a { color: var(--brand); }\n</style>\n'
  assert.deepEqual(checkCssVariables('src/panel/x.html', html), [
    { file: 'src/panel/x.html', line: 3, rule: 'unknown variable: --brand' },
  ])
})

test('the panel styles use only variables Orca gives a frame', () => {
  assert.match(css, /var\(--orca-/)
  assert.deepEqual(styleFiles.flatMap((f) => checkCssVariables(f, readRepoFile(f))), [])
})

test('index.html loads panel.css and has no style of its own', () => {
  const html = readRepoFile('src/panel/index.html')
  assert.match(html, /<link rel="stylesheet" href="\.\/panel\.css" \/>/)
  assert.doesNotMatch(html, /<style|style=/)
})

const EVERYTHING = ['*', '*::before', '*::after']

const selectorsOf = (selector: string) => selector.split(',').map((s) => s.trim()).sort()

const turnsMotionOff = (declarations: string) =>
  /(^|;)\s*transition:\s*none\s*!important/.test(declarations) && /(^|;)\s*animation:\s*none\s*!important/.test(declarations)

test('prefers-reduced-motion turns every transition and animation off', () => {
  const off = cssRules(css).filter((r) => r.media === '(prefers-reduced-motion: reduce)' && turnsMotionOff(r.declarations))
  assert.deepEqual(off.map((r) => selectorsOf(r.selector)), [[...EVERYTHING].sort()])
})

test('animations: off turns every transition and animation off', () => {
  const off = cssRules(css).filter((r) => r.media === null && turnsMotionOff(r.declarations))
  const expected = EVERYTHING.map((s) => `html[data-animations="off"] ${s}`).sort()
  assert.deepEqual(off.map((r) => selectorsOf(r.selector)), [expected])
})

test('no other rule can win over them, and nothing moves forever', () => {
  const important = cssRules(css).filter((r) => /!important/.test(r.declarations) && !turnsMotionOff(r.declarations))
  assert.deepEqual(important.filter((r) => /(^|;)\s*(transition|animation)/.test(r.declarations)), [])
  assert.doesNotMatch(css, /\binfinite\b/)
})
