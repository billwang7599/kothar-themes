// Checks every theme in themes/ the way Kothar does before it installs one, and that its text stays readable.
// node scripts/check.mjs [files...]  (no arguments: every file in themes/). Exits 1 on any problem.
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TOKENS = ['bg', 'panel', 'raised', 'hover', 'border', 'text', 'muted', 'faint', 'accent', 'on-accent', 'green', 'amber', 'red']
const FIELDS = ['id', 'name', 'version', 'author', 'description', 'dark', 'light']
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const MAX_BYTES = 64 * 1024
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

function onlyKeys(value, what, required, optional = []) {
  if (!isRecord(value)) throw new Error(`${what} must be an object`)
  const extra = Object.keys(value).find((k) => !required.includes(k) && !optional.includes(k))
  if (extra !== undefined) throw new Error(`${what} has an unknown field "${extra}"`)
  const missing = required.find((k) => !Object.hasOwn(value, k))
  if (missing !== undefined) throw new Error(`${what} is missing "${missing}"`)
}

function text(value, what, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new Error(`${what} must be text of 1 to ${max} characters`)
  }
}

// Every 3- and 4-digit colour is widened, so contrast maths reads one shape.
const wide = (hex) => (hex.length <= 5 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex)

// Colours that stay under a pair's minimum, and why: "<id> <scheme> <colour> on <surface>". Keep it short; one that no
// longer falls short has to come off.
const KNOWN = {
  'everforest dark muted on the hover fill': 'any lighter and it sits too close to its text',
  'solarized dark muted on the hover fill': 'any lighter and it sits too close to its text',
  'catppuccin light muted on the hover fill': 'muted only just reads on raised, and the hover fill has to be darker than that',
  'rose-pine light muted on the hover fill': 'a hover fill light enough hardly shows on a raised button',
  'tokyo-night light muted on the hover fill': 'a hover fill light enough only shows on a raised button as a much stronger blue',
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(wide(hex).slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// share of the top colour (0 to 1) over the under one.
function mix(top, share, under) {
  const channel = (hex, i) => parseInt(wide(hex).slice(i, i + 2), 16)
  const mixed = [1, 3, 5].map((i) => Math.round(channel(top, i) * share + channel(under, i) * (1 - share)))
  return `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function over(top, under) {
  const alpha = wide(top).slice(7)
  return mix(top, alpha ? parseInt(alpha, 16) / 255 : 1, under)
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

export function checkTheme(theme, file) {
  onlyKeys(theme, 'The theme', FIELDS, ['variants'])
  if (!ID.test(theme.id)) throw new Error('id must be lowercase letters, digits and dashes')
  if (basename(file) !== `${theme.id}.json`) throw new Error(`the file must be named ${theme.id}.json`)
  if (!VERSION.test(theme.version)) throw new Error('version must look like 1.2.3')
  text(theme.name, 'name', 40)
  text(theme.author, 'author', 60)
  text(theme.description, 'description', 200)
  if (theme.variants !== undefined) {
    onlyKeys(theme.variants, 'variants', ['dark', 'light'])
    text(theme.variants.dark, 'variants.dark', 30)
    text(theme.variants.light, 'variants.light', 30)
  }
  for (const scheme of ['dark', 'light']) {
    onlyKeys(theme[scheme], `The ${scheme} palette`, TOKENS)
    for (const token of TOKENS) {
      if (typeof theme[scheme][token] !== 'string' || !HEX.test(theme[scheme][token])) {
        throw new Error(`${scheme} ${token} must be a hex colour`)
      }
    }
    for (const { pair, ratio, least } of contrasts(theme[scheme], scheme)) {
      const known = Object.hasOwn(KNOWN, `${theme.id} ${scheme} ${pair}`)
      if (ratio < least && !known) throw new Error(`${scheme} ${pair} is ${ratio.toFixed(2)}:1; it needs ${least}:1`)
      if (ratio >= least && known) throw new Error(`${scheme} ${pair} is ${ratio.toFixed(2)}:1 now; take it off KNOWN in check.mjs`)
    }
  }
}

// What Kothar draws in the theme's colours: every colour text comes in, on the page, on the panel (the sidebar, a code
// block) and on a card (the composer, menus, dialogs); text and muted text on a card's row lit under the pointer and on
// the strongest hover fill there; muted text on a small tag; red, amber and green on the faint tint of
// itself behind an error, a warning or an added line, on the page and, for green, on the panel and on a card; green on a card's small tag
// ("Allowed automatically"); and a button's label. The mixes are Kothar's
// (packages/ui/src/styles.css).
const TEXT = ['text', 'muted', 'faint', 'accent', 'green', 'amber', 'red']
const TINTS = { dark: { red: 0.12, amber: 0.12, green: 0.1 }, light: { red: 0.12, amber: 0.08, green: 0.1 } }

function contrasts(palette, scheme) {
  const { bg, panel } = palette
  const card = scheme === 'dark' ? mix(palette.text, 0.04, over(panel, bg)) : mix('#ffffff', 0.55, bg)
  const lit = mix(palette.text, 0.07, card)
  // --hover: the theme's own in the light; on a lifted surface in the dark, 22 of 255 up from the card.
  const hover = scheme === 'light' ? over(palette.hover, card) : `#${[1, 3, 5].map((i) => Math.min(255, parseInt(card.slice(i, i + 2), 16) + 22).toString(16).padStart(2, '0')).join('')}`
  const surfaces = { 'the page': bg, 'the panel': over(panel, bg), 'a card': card }
  const on = (color, surface) => contrast(over(palette[color], surface), surface)
  return [
    ...TEXT.flatMap((color) => Object.entries(surfaces).map(([name, surface]) => ({ pair: `${color} on ${name}`, ratio: on(color, surface), least: 4.5 }))),
    ...['text', 'muted'].map((color) => ({ pair: `${color} on a lit card`, ratio: on(color, lit), least: 4.5 })),
    ...['text', 'muted'].map((color) => ({ pair: `${color} on the hover fill`, ratio: on(color, hover), least: 4.5 })),
    { pair: 'muted on a small tag', ratio: on('muted', over(palette.raised, bg)), least: 4.5 },
    ...Object.entries(TINTS[scheme]).map(([color, by]) => ({ pair: `${color} on its own tint`, ratio: on(color, mix(palette[color], by, bg)), least: 4.5 })),
    { pair: 'green on its own tint on the panel', ratio: on('green', mix(palette.green, 0.1, over(panel, bg))), least: 4.5 },
    { pair: 'green on its own tint on a card', ratio: on('green', mix(palette.green, 0.1, card)), least: 4.5 },
    { pair: 'green on a small tag on a card', ratio: on('green', lit), least: 4.5 },
    { pair: 'on-accent on the accent', ratio: on('on-accent', palette.accent), least: 3 },
  ]
}

const dir = fileURLToPath(new URL('../themes/', import.meta.url))
const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => join(dir, n))
let failed = 0
for (const file of files) {
  try {
    const bytes = readFileSync(file)
    if (bytes.length > MAX_BYTES) throw new Error(`it is over ${MAX_BYTES} bytes`)
    checkTheme(JSON.parse(bytes.toString('utf8')), file)
    console.log(`ok   ${basename(file)}`)
  } catch (error) {
    failed++
    console.error(`FAIL ${basename(file)}: ${error.message}`)
  }
}
if (failed) process.exit(1)
