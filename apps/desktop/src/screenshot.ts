/**
 * Screen capture for the desktop product API, with drag-to-select region.
 *
 * The composer's "Screenshot" entry calls this over IPC. The primary display is
 * captured as PNG, then a full-screen transparent overlay shows that frame and
 * lets the user drag a rectangle. The selected region is cropped, written to the
 * clipboard (so it can be pasted straight into the composer as an image
 * attachment) and saved to the user's Pictures folder so it survives a restart.
 *
 * Robustness: some headless / GPU-disabled environments return a blank (black)
 * frame from desktopCapturer. In that case we skip the overlay entirely and save
 * the full-screen capture, so the user never gets stuck on a black overlay.
 * The overlay always has a visible cancel button, takes focus when shown, and
 * auto-dismisses after 60 seconds as a last-resort escape hatch.
 *
 * The handler is installed once from main.ts, next to the other product IPC.
 */

import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app, BrowserWindow, clipboard, desktopCapturer, ipcMain, nativeImage,
  screen, ClipboardItem, type IpcMainInvokeEvent,
} from 'electron'
import { assertDesktopSender, DESKTOP_IPC } from './ipc.ts'

/** Result of one capture, reported back to the renderer for a composer notice. */
export interface DesktopScreenshotResult {
  readonly path: string
  readonly bytes: number
  /** True when the user dismissed the selection overlay without a region. */
  readonly cancelled: boolean
  /** Base64 PNG data URL so the renderer can attach the capture to the composer. */
  readonly dataUrl?: string
}

interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Stamp used in the saved filename; safe for filenames and sortable. */
function fileStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/**
 * Sample a handful of points in a captured frame. Returns true when every
 * sample is essentially black — desktopCapturer in GPU-disabled environments
 * returns such a frame, and showing it would leave the user staring at a black
 * fullscreen overlay with nothing to select.
 */
function isBlankFrame(png: Buffer): boolean {
  const img = nativeImage.createFromBuffer(png)
  const { width, height } = img.getSize()
  if (width < 2 || height < 2) return true
  const bitmap = img.toBitmap()
  const samples: ReadonlyArray<readonly [number, number]> = [
    [0.1, 0.1], [0.5, 0.1], [0.9, 0.1],
    [0.1, 0.5], [0.5, 0.5], [0.9, 0.5],
    [0.1, 0.9], [0.5, 0.9], [0.9, 0.9],
  ]
  for (const [fx, fy] of samples) {
    const x = Math.min(width - 1, Math.floor(width * fx))
    const y = Math.min(height - 1, Math.floor(height * fy))
    const i = (y * width + x) * 4
    const r = bitmap[i] ?? 0, g = bitmap[i + 1] ?? 0, b = bitmap[i + 2] ?? 0
    if (r > 16 || g > 16 || b > 16) return false
  }
  return true
}

/**
 * The selection overlay document. Shows the frozen capture as a background and
 * tracks a drag rectangle; releasing the mouse reports `SRECT:x,y,w,h` through
 * document.title, Escape or the visible cancel button reports `SCANCEL`.
 * No preload or IPC channel needed. The background image is referenced by a
 * `file://` URL (not an inline data URL) so it reliably renders in sandboxed
 * Electron renderers.
 */
function selectionPage(imageFileUrl: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>DRAW</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#1a1a1a;cursor:crosshair;user-select:none}
  #bg{position:absolute;inset:0;width:100vw;height:100vh;pointer-events:none}
  #shade{position:absolute;inset:0;background:rgba(0,0,0,.45);pointer-events:none}
  #box{position:absolute;display:none;border:1px solid #4c8dff;background:rgba(76,141,255,.16);box-shadow:0 0 0 1px rgba(255,255,255,.5);pointer-events:none}
  #hint{position:absolute;left:50%;top:22px;transform:translateX(-50%);padding:8px 16px;border-radius:8px;
    background:rgba(0,0,0,.65);color:#fff;font:13px/1.4 system-ui,sans-serif;pointer-events:none}
  #size{position:absolute;display:none;padding:2px 6px;border-radius:4px;background:#4c8dff;color:#fff;
    font:12px system-ui,sans-serif;pointer-events:none}
  #cancel{position:absolute;right:20px;top:18px;z-index:10;padding:8px 18px;border:1px solid rgba(255,255,255,.7);
    border-radius:8px;background:rgba(0,0,0,.72);color:#fff;font:14px/1 system-ui,sans-serif;
    cursor:pointer;pointer-events:auto}
  #cancel:hover{background:#c0392b;border-color:#fff}
</style></head><body>
  <img id="bg" src="${imageFileUrl}">
  <div id="shade"></div><div id="box"></div><div id="size"></div>
  <div id="hint">拖动鼠标框选区域 · 松开即截取 · Esc 或右上角 ✕ 取消</div>
  <button id="cancel" type="button">✕ 取消 (Esc)</button>
<script>
(function(){
  var box=document.getElementById('box'), size=document.getElementById('size');
  var sx=0,sy=0,ex=0,ey=0,drawing=false;
  function cancel(){ document.title='SCANCEL'; }
  function update(){
    var x=Math.min(sx,ex),y=Math.min(sy,ey),w=Math.abs(ex-sx),h=Math.abs(ey-sy);
    box.style.left=x+'px';box.style.top=y+'px';box.style.width=w+'px';box.style.height=h+'px';
    size.style.display='block';size.style.left=(x+w+6)+'px';size.style.top=(y+h+6)+'px';
    size.textContent=Math.round(w)+' × '+Math.round(h);
  }
  document.addEventListener('mousedown',function(e){
    if(e.button!==0)return; drawing=true; sx=ex=e.clientX; sy=ey=e.clientY;
    box.style.display='block'; update();
  });
  document.addEventListener('mousemove',function(e){ if(!drawing)return; ex=e.clientX; ey=e.clientY; update(); });
  document.addEventListener('mouseup',function(e){
    if(!drawing)return; drawing=false; ex=e.clientX; ey=e.clientY;
    var x=Math.round(Math.min(sx,ex)),y=Math.round(Math.min(sy,ey));
    var w=Math.round(Math.abs(ex-sx)),h=Math.round(Math.abs(ey-sy));
    if(w<4||h<4){ cancel(); return; }
    document.title='SRECT:'+x+','+y+','+w+','+h;
  });
  document.addEventListener('keydown',function(e){ if(e.key==='Escape')cancel(); });
  document.getElementById('cancel').addEventListener('click',cancel);
})();
</script></body></html>`
}

/** The overlay currently on screen, if any; closed before a new capture. */
let activeOverlay: BrowserWindow | null = null

/**
 * Show the selection overlay and resolve with the dragged region, or null when
 * the user cancels. The overlay is a frameless, always-on-top window covering
 * the primary display; the page reports its result through document.title.
 * It is focused on show (so Escape reaches it), has a visible cancel button,
 * and auto-dismisses after 60 seconds as a last-resort escape hatch.
 */
function selectRegion(imageFileUrl: string): Promise<Rect | null> {
  // Close any leftover overlay from a previous capture so focus / screen state
  // is clean and the old window cannot trap the user.
  if (activeOverlay !== null && !activeOverlay.isDestroyed()) activeOverlay.close()
  activeOverlay = null

  const display = screen.getPrimaryDisplay()
  const bounds = display.bounds
  return new Promise<Rect | null>((resolve) => {
    const overlay = new BrowserWindow({
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      frame: false, transparent: false, alwaysOnTop: true, focusable: true,
      resizable: false, movable: false, skipTaskbar: true, show: false,
      backgroundColor: '#1a1a1a',
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false },
    })
    activeOverlay = overlay
    let settled = false
    const timer = setTimeout(() => { dbg('60s timeout'); finish(null) }, 60_000)
    const finish = (rect: Rect | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (activeOverlay === overlay) activeOverlay = null
      if (!overlay.isDestroyed()) overlay.close()
      cleanupTempFiles()
      resolve(rect)
    }
    const dbg = (msg: string): void => {
      try { appendFileSync(join(app.getPath('userData'), 'screenshot-debug.log'), `${new Date().toISOString()} ${msg}\n`) } catch { /* ignore */ }
    }
    overlay.on('page-title-updated', (_event, title) => {
      dbg(`title: ${title}`)
      if (title.startsWith('SRECT:')) {
        const parts = title.slice(6).split(',').map(Number)
        const [x, y, w, h] = parts
        if (parts.length === 4 && x !== undefined && y !== undefined && w !== undefined && h !== undefined
            && parts.every(n => Number.isFinite(n))) {
          finish({ x, y, width: w, height: h })
        }
      } else if (title === 'SCANCEL') {
        finish(null)
      }
    })
    overlay.on('closed', () => { dbg('overlay closed'); finish(null) })
    overlay.webContents.on('did-finish-load', () => dbg('did-finish-load'))
    overlay.webContents.on('did-fail-load', (_e, code, desc) => dbg(`did-fail-load code=${code} desc=${desc}`))
    // Load the overlay from a real file (loadFile) rather than a data: URL —
    // data: pages in sandboxed renderers can fail to render inline images,
    // leaving a black fullscreen layer.
    const tempDir = join(app.getPath('temp'), 'dsh-screenshot')
    mkdirSync(tempDir, { recursive: true })
    const htmlPath = join(tempDir, 'overlay.html')
    writeFileSync(htmlPath, selectionPage(imageFileUrl))
    const cleanupTempFiles = (): void => {
      try { unlinkSync(htmlPath) } catch { /* ignore */ }
      try { unlinkSync(join(tempDir, 'frame.png')) } catch { /* ignore */ }
    }
    overlay.loadFile(htmlPath)
      .then(() => dbg('loadFile resolved'))
      .catch((error: unknown) => dbg(`loadFile rejected: ${error instanceof Error ? error.message : String(error)}`))
    overlay.show()
    dbg(`shown id=${overlay.id}`)
    // Anchor the keyboard focus on the overlay so Escape actually reaches it.
    overlay.focus()
    overlay.webContents.focus()
  })
}

/**
 * Install the screenshot IPC handler. Only the product document (`dsh-app://app`)
 * may invoke it.
 */
export function installScreenshotIpc(): void {
  ipcMain.handle(DESKTOP_IPC.screenshot, async (event: IpcMainInvokeEvent): Promise<DesktopScreenshotResult> => {
    assertDesktopSender(event, ['app'])
    const display = screen.getPrimaryDisplay()
    const size = display.size
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: size.width, height: size.height },
    })
    const source = sources[0]
    if (source === undefined) throw new Error('screenshot: no screen capture source available')
    const fullPng = source.thumbnail.toPNG()
    if (fullPng.length === 0) throw new Error('screenshot: empty capture')
    try {
      appendFileSync(join(app.getPath('userData'), 'screenshot-debug.log'),
        `${new Date().toISOString()} capture name=${source.name} bytes=${fullPng.length} blank=${isBlankFrame(fullPng)}\n`)
    } catch { /* ignore */ }

    // GPU-disabled / headless environments can return a blank black frame.
    // Showing that as an overlay would trap the user on a black screen — save
    // the full capture directly instead.
    if (isBlankFrame(fullPng)) {
      const path = join(app.getPath('pictures'), `齐军办截图-${fileStamp(new Date())}.png`)
      await writeFile(path, fullPng)
      return { path, bytes: fullPng.length, cancelled: false, dataUrl: 'data:image/png;base64,' + fullPng.toString('base64') }
    }

    // Freeze the frame, let the user drag a region over it. Write the frame to
    // a temp file and reference it via file:// so the overlay renders reliably.
    const tempDir = join(app.getPath('temp'), 'dsh-screenshot')
    mkdirSync(tempDir, { recursive: true })
    const framePath = join(tempDir, 'frame.png')
    await writeFile(framePath, fullPng)
    const imageFileUrl = pathToFileURL(framePath).href
    const rect = await selectRegion(imageFileUrl)
    if (rect === null) return { path: '', bytes: 0, cancelled: true }

    const cropped = nativeImage.createFromBuffer(fullPng).crop(rect).toPNG()
    if (cropped.length === 0) return { path: '', bytes: 0, cancelled: true }

    // Electron 44 replaced clipboard.writeImage with the async ClipboardItem API.
    const bytes = new Uint8Array(cropped)
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })])
    const path = join(app.getPath('pictures'), `齐军办截图-${fileStamp(new Date())}.png`)
    await writeFile(path, cropped)
    return { path, bytes: cropped.length, cancelled: false, dataUrl: 'data:image/png;base64,' + cropped.toString('base64') }
  })
}
