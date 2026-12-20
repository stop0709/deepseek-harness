/**
 * Regenerate the Windows application icons with the Qijunban emblem.
 *
 * Source artwork: `04-品牌与Logo/qijunban-logo.png` (white emblem, transparent
 * background, 160×160). Outputs:
 *   - `resources/icon-windows.png`  — taskbar / window icon (electron-builder source)
 *   - `resources/icon-windows.svg`  — tray vector source (white tile + dark emblem)
 *   - `resources/tray-windows.ico`  — tray icon, rendered by `pnpm run render:tray-icon`
 *
 * The emblem is a white silhouette, so on the white tile it is recolored dark
 * (near-black) to stay visible; the tile chrome (rounded rect + gradients) is
 * kept from the original icon.
 *
 * Run: node scripts/render-brand-icons.mjs   (from apps/desktop, with Node24 on PATH)
 */

import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPTS_DIR = fileURLToPath(new URL('.', import.meta.url))
const APP_DESKTOP = resolve(SCRIPTS_DIR, '..')
const REPO = resolve(APP_DESKTOP, '..', '..')
const SHARP_PATH = resolve(REPO, 'node_modules/.pnpm/sharp@0.35.5_@types+node@22.20.1/node_modules/sharp/dist/index.cjs')
const sharp = (await import(pathToFileURL(SHARP_PATH).href)).default

const LOGO_SRC = resolve(REPO, '..', '齐军办备份-2026-12-20/04-品牌与Logo/qijunban-logo.png')
const ICON_PNG_OUT = resolve(APP_DESKTOP, 'resources/icon-windows.png')
const ICON_SVG_OUT = resolve(APP_DESKTOP, 'resources/icon-windows.svg')

// Tile geometry from the original icon-windows.svg (viewBox 0 0 1024 1024).
const TILE_X = 40
const TILE_Y = 32
const TILE_SIZE = 1024
const RADIUS = 192

// The emblem, centered in the tile, occupying ~62% of it.
const EMBLEM_SIZE = 640
const EMBLEM_X = TILE_X + (TILE_SIZE - EMBLEM_SIZE) / 2
const EMBLEM_Y = TILE_Y + (TILE_SIZE - EMBLEM_SIZE) / 2

async function main() {
  // 1. White emblem PNG -> dark emblem PNG (recolored silhouette, alpha kept).
  const { data, info } = await sharp(LOGO_SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 4) {
    out[i] = 0x1f // R
    out[i + 1] = 0x22 // G
    out[i + 2] = 0x28 // B  (near-black)
    out[i + 3] = data[i + 3] // alpha unchanged
  }
  const emblemPng = await sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer()

  // 2. icon-windows.png: 512×512 taskbar/window icon (white tile + dark emblem).
  //    sharp 0.35.5 does not accept SVG inputs in composite(), so the tile is
  //    rendered straight from SVG and the emblem is composited on top of it.
  const tilePng = await roundedTile()
  const full = await sharp(tilePng)
    .composite([{ input: emblemPng, left: EMBLEM_X, top: EMBLEM_Y }])
    .png()
    .toBuffer()
  const pngBuf = await sharp(full).resize(512, 512).png().toBuffer()
  await writeFile(ICON_PNG_OUT, pngBuf)
  console.info('brand icons: wrote', ICON_PNG_OUT)

  // 3. icon-windows.svg: vector source with the tray-glyph group (render:tray-icon consumes it).
  const svg = `<svg width="1024" height="1024" viewBox="0 0 1024 1024" fill="none" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
<g transform="translate(32 32) scale(0.9375) translate(-40 -32)">
  <rect rx="${RADIUS}" width="${TILE_SIZE}" height="${TILE_SIZE}" transform="translate(${TILE_X} ${TILE_Y})" fill="#FBFBFB"/>
  <g id="tray-glyph">
    <image x="${EMBLEM_X}" y="${EMBLEM_Y}" width="${EMBLEM_SIZE}" height="${EMBLEM_SIZE}" preserveAspectRatio="xMidYMid meet" xlink:href="data:image/png;base64,${emblemPng.toString('base64')}"/>
  </g>
</g>
</svg>
`
  await writeFile(ICON_SVG_OUT, svg)
  console.info('brand icons: wrote', ICON_SVG_OUT)
}

/** White rounded tile with a soft vertical gradient, matching the original chrome. */
async function roundedTile() {
  const svg = Buffer.from(`<svg width="${TILE_SIZE}" height="${TILE_SIZE}">
  <rect rx="${RADIUS}" width="${TILE_SIZE}" height="${TILE_SIZE}" fill="#FBFBFB"/>
  <rect rx="${RADIUS}" width="${TILE_SIZE}" height="${TILE_SIZE}" fill="url(#g)" fill-opacity="0.4"/>
  <rect rx="${RADIUS}" width="${TILE_SIZE}" height="${TILE_SIZE}" fill="url(#g)" fill-opacity="0.8"/>
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#D8DCE3"/>
    </linearGradient>
  </defs>
</svg>`)
  return sharp(svg).png().toBuffer()
}

main().catch((error) => { console.error(error); process.exit(1) })