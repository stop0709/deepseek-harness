/**
 * Feedback surface plugin, browser half: the Like/Dislike entry in the
 * conversation.chat.assistant-actions strip, the feedback dialog and its
 * acknowledgement and failure toasts in conversation.input.overlay, and the `/feedback`
 * decoration that opens the dialog from the composer menu or a bare typed
 * command. The feedbackUi service opens the same dialog for other plugins.
 * One FeedbackSurface per Session backs every entry in that Session.
 * @module @deepseek-ai/dsh-client-ui-message-feedback/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: pulls the generated Remote API and ctx.remote merge through the Client assembly boundary.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the ui-conversation SlotMap merge (the assistant-actions and overlay entries).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the command UI's Context merge (ctx.commandUi).
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { FeedbackDialog } from './FeedbackDialog.tsx'
import { MessageFeedbackActions } from './MessageFeedbackActions.tsx'
import type { FeedbackDialogInjected, MessageFeedbackInjected } from './slots.ts'
import { FeedbackSurface } from './surface.ts'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

export type {
  MessageFeedbackActionFailure, MessageFeedbackActionResult, MessageFeedbackStatus,
  MessageFeedbackView,
} from './controller.ts'
export type { FeedbackDialogState, FeedbackDialogTarget, FeedbackSubmit } from './dialog.ts'
export type {
  FeedbackDialogInjected, FeedbackDialogProps, MessageFeedbackActionProps, MessageFeedbackInjected,
} from './slots.ts'
export type { MessageFeedbackKey } from './locales.ts'

/** Opens the existing Session feedback form without submitting feedback. */
export interface FeedbackUi {
  /**
   * Open the Session feedback draft without recording feedback.
   * @param sessionId - Session whose feedback draft to open.
   */
  openSession(sessionId: SessionId): void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    feedbackUi: FeedbackUi
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'feedback'

/**
 * Turn a captured screenshot data URL into a File and hand it to the shared
 * composer paste router (ui-conversation's document-level file intake). This
 * is the same path a real image paste takes, so the screenshot lands in the
 * composer as a normal image attachment ready to send.
 * @returns whether a paste event carrying the image was dispatched.
 */
function attachScreenshotToComposer(dataUrl: string | undefined): boolean {
  if (dataUrl === undefined || typeof document === 'undefined') return false
  try {
    const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const file = new File([bytes], `齐军办截图-${Date.now()}.png`, { type: 'image/png' })
    const transfer = new DataTransfer()
    transfer.items.add(file)
    const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    return event.defaultPrevented
  } catch {
    return false
  }
}

/** Required services: the slot registry, the two Remote namespaces, and the copy. */
export const inject = ['slots', 'sessions', 'remote', 'remote.messageFeedback', 'remote.sessionFeedback', 'locale']

/**
 * Client plugin body: the per-message feedback entry, the Session's dialog
 * entry, the `feedbackUi` service, the `/feedback` decoration, and their
 * per-session surfaces.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-message-feedback: dictionaries')

  const surfaces = new Map<SessionId, FeedbackSurface>()
  const surfaceFor = (sessionId: SessionId): FeedbackSurface => {
    let surface = surfaces.get(sessionId)
    if (surface === undefined) {
      surface = new FeedbackSurface(ctx, sessionId)
      surfaces.set(sessionId, surface)
    }
    return surface
  }
  ctx.effect(() => () => {
    for (const surface of surfaces.values()) surface.dispose()
    surfaces.clear()
  }, 'ui-message-feedback: per-session surfaces')

  const feedbackUi: FeedbackUi = {
    openSession: (sessionId) => { surfaceFor(sessionId).dialog.open({ kind: 'session' }) },
  }
  ctx.provide('feedbackUi', feedbackUi)

  // A reconnect can only invalidate what was already read; a cold Session
  // stays cold until something asks for it.
  ctx.on('connection/reset', () => {
    for (const { feedback } of surfaces.values()) {
      if (feedback.getSnapshot().status !== 'cold') void feedback.resync()
    }
  })

  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'feedback',
    order: 10,
    locale: NS,
    inject: (sessionId): MessageFeedbackInjected => {
      const { feedback, dialog } = surfaceFor(sessionId)
      return {
        hooks: { feedback },
        ensure: () => feedback.ensure(),
        current: messageId => feedback.getSnapshot().items.get(messageId),
        retract: (messageId, rating) => feedback.retract(messageId, rating),
        openDialog: (messageId, rating) => { dialog.open({ kind: 'message', messageId, rating }) },
      }
    },
  }, MessageFeedbackActions))

  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: 'feedback-dialog',
    order: 2,
    locale: NS,
    inject: (sessionId): FeedbackDialogInjected => {
      const { dialog } = surfaceFor(sessionId)
      return {
        hooks: { dialog: dialog.state },
        edit: (draft) => { dialog.edit(draft) },
        submit: () => dialog.submitDraft(),
        dismiss: () => { dialog.dismiss() },
        dismissFailure: () => { dialog.dismissFailure() },
        dismissToast: (seq) => { dialog.dismissToast(seq) },
      }
    },
  }, FeedbackDialog))

  // The Host keeps `/feedback <text>` for a typed remark. The menu row is
  // repurposed as the screenshot action in the desktop shell: a bare pick
  // captures the screen, copies it to the clipboard, attaches the PNG to the
  // composer as an image attachment, and saves it to Pictures.
  // Browsers (and typed `/feedback <text>`) keep the original dialog path.
  ctx.inject(['commandUi'], (scope: ClientContext) => {
    scope.effect(() => scope.commandUi.decorate({
      name: 'scissors',
      available: () => true,
      ui: { kind: 'action', run: (session) => {
        const desktop = (globalThis as typeof globalThis & {
          dshDesktop?: { screenshot?: () => Promise<{ path: string; bytes: number; cancelled: boolean; dataUrl?: string }> }
        }).dshDesktop
        const capture = desktop?.screenshot
        if (capture === undefined) {
          feedbackUi.openSession(session.sessionId)
          return
        }
        void capture.call(desktop).then(
          (result) => {
            if (result.cancelled) return
            const attached = attachScreenshotToComposer(result.dataUrl)
            const input = scope.get('conversation')?.input.for(scope)
            const notice = attached
              ? `截图已添加到输入框，并保存到 ${result.path}`
              : `截图已复制到剪贴板（可直接粘贴）并保存到 ${result.path}`
            input?.notify('info', notice)
          },
          (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error)
            scope.get('conversation')?.input.for(scope).notify('error', `截图失败：${message}`)
          },
        )
      } },
    }), 'ui-message-feedback: /scissors decoration')
  })
}
