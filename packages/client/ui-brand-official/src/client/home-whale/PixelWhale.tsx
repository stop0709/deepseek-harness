/** Home frame layer: the Qijunban emblem badge below the Conversation content, played by clicks on blank home space. */
import { useRef, type MouseEvent, type ReactNode } from 'react'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { HeroFrameOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: the `useTheme` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import css from './PixelWhale.module.css'

/** Interactive descendants whose clicks belong to the control, not to blank home space. */
const CONTROLS = 'button, a, input, textarea, select, label, [contenteditable], [role="button"], [role="dialog"], [role="menu"], [role="listbox"], [data-composer-card]'

/** Frame owner state, the theme standard prop, and the wrapped content. */
export type PixelWhaleProps = HeroFrameOwnerProps & Pick<GlobalStandardProps, 'useTheme'> & { children: ReactNode }

/**
 * Classify a click that bubbled to the frame. React bubbles portaled overlays through their React parent, so a
 * target outside the frame's DOM subtree is excluded. A click that ends a text selection made inside the frame is
 * not a blank click; a selection elsewhere in the document does not block playback.
 * @param event - the click observed on the frame.
 * @returns whether a primary click landed on blank home space.
 */
function isBlankClick(event: MouseEvent<HTMLDivElement>): boolean {
  const target = event.target as Element
  const frame = event.currentTarget
  const selection = window.getSelection()
  return event.button === 0
    && frame.contains(target)
    && target.closest(CONTROLS) === null
    && !(selection !== null && !selection.isCollapsed && frame.contains(selection.anchorNode))
}

/**
 * Wrap the Conversation scroll body; while the home is shown, paint the emblem badge below the Conversation content.
 * A click on blank home space replays the badge pop; the emblem inherits `currentColor`, so a theme switch repaints it.
 * @param props - the home state, the theme hook, and the wrapped scroll body.
 * @returns a layout-neutral frame around the children.
 */
export function PixelWhale({ hero, useTheme, children }: PixelWhaleProps) {
  const badgeRef = useRef<HTMLDivElement | null>(null)
  // A new `active` object marks a theme switch or a token override layer change.
  useTheme(theme => theme.active)

  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    const badge = badgeRef.current
    if (badge === null || !isBlankClick(event)) return
    // Restart the pop animation: drop the class, force reflow, re-add.
    badge.classList.remove(css.playing ?? '')
    void badge.offsetWidth
    badge.classList.add(css.playing ?? '')
  }

  return (
    <div className={css.layer} onClick={onClick}>
      {hero && (
        <div ref={badgeRef} className={css.badge} data-home-whale="" aria-hidden="true">
          <span className={css.emblem} />
        </div>
      )}
      {children}
    </div>
  )
}
