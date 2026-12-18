'use client'

import { useEffect, useRef, useState } from 'react'

export type ToastKind = 'error' | 'warning' | 'success' | 'info'

interface ToastItem {
  id: number
  message: string
  kind: ToastKind
  count: number
  duration: number
}

export interface ConfirmOptions {
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

export interface PromptOptions {
  title?: string
  message: string
  placeholder?: string
  defaultValue?: string
  confirmText?: string
  cancelText?: string
}

type DialogState =
  | {
      mode: 'confirm'
      options: ConfirmOptions
      resolve: (ok: boolean) => void
    }
  | {
      mode: 'prompt'
      options: PromptOptions
      resolve: (val: string | null) => void
    }

type ToastListener = (item: { message: string; kind: ToastKind; duration?: number }) => void
type DialogListener = (dialog: DialogState) => void

let toastListener: ToastListener | null = null
let dialogListener: DialogListener | null = null
let nextToastId = 1

/** Убирает дублирующий эмодзи-маркер в начале строки, т.к. иконка уже рисуется в плашке тоста */
function cleanLeadingMarker(raw: string): string {
  return raw.replace(/^(?:❌|⚠️?|✅)\s*/u, '').trim()
}

function inferKind(raw: string): ToastKind {
  const t = raw.trim()
  if (/^⚠️?/u.test(t)) return 'warning'
  if (/^(?:✅|🎉)/u.test(t)) return 'success'
  return 'error'
}

export function notify(message: string, kind?: ToastKind, duration?: number): void {
  const resolvedKind = kind ?? inferKind(message)
  const cleaned = cleanLeadingMarker(message) || message
  if (toastListener) {
    toastListener({ message: cleaned, kind: resolvedKind, duration })
  } else if (typeof window !== 'undefined') {
    // Резервный вывод в консоль, если хост ещё не смонтирован
    console.warn(`[NEXUS ${resolvedKind}]`, cleaned)
  }
}

export const toast = {
  error: (message: string, duration?: number) => notify(message, 'error', duration),
  warning: (message: string, duration?: number) => notify(message, 'warning', duration),
  success: (message: string, duration?: number) => notify(message, 'success', duration),
  info: (message: string, duration?: number) => notify(message, 'info', duration),
}

export function confirmDialog(opts: string | ConfirmOptions): Promise<boolean> {
  const options: ConfirmOptions = typeof opts === 'string' ? { message: opts } : opts
  return new Promise<boolean>((resolve) => {
    if (!dialogListener) {
      resolve(false)
      return
    }
    dialogListener({ mode: 'confirm', options, resolve })
  })
}

export function promptDialog(opts: string | PromptOptions): Promise<string | null> {
  const options: PromptOptions = typeof opts === 'string' ? { message: opts } : opts
  return new Promise<string | null>((resolve) => {
    if (!dialogListener) {
      resolve(null)
      return
    }
    dialogListener({ mode: 'prompt', options, resolve })
  })
}

const KIND_STYLE: Record<ToastKind, { icon: string; border: string; badge: string; text: string }> = {
  error: {
    icon: '✕',
    border: 'border-red-500/50 bg-[#191114]/95 shadow-red-950/40',
    badge: 'bg-red-500/20 text-red-400 border border-red-500/40',
    text: 'text-red-100',
  },
  warning: {
    icon: '!',
    border: 'border-amber-500/50 bg-[#191610]/95 shadow-amber-950/40',
    badge: 'bg-amber-500/20 text-amber-300 border border-amber-500/40',
    text: 'text-amber-100',
  },
  success: {
    icon: '✓',
    border: 'border-emerald-500/50 bg-[#101915]/95 shadow-emerald-950/40',
    badge: 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40',
    text: 'text-emerald-100',
  },
  info: {
    icon: 'i',
    border: 'border-sky-500/50 bg-[#10161d]/95 shadow-sky-950/40',
    badge: 'bg-sky-500/20 text-sky-300 border border-sky-500/40',
    text: 'text-sky-100',
  },
}

export default function NotificationHost() {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [dialogQueue, setDialogQueue] = useState<DialogState[]>([])
  const [promptVal, setPromptVal] = useState('')
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map())
  const inputRef = useRef<HTMLInputElement>(null)

  const dismissToast = (id: number) => {
    const t = timersRef.current.get(id)
    if (t) {
      clearTimeout(t)
      timersRef.current.delete(id)
    }
    setToasts((prev) => prev.filter((item) => item.id !== id))
  }

  const scheduleDismiss = (id: number, duration: number) => {
    const prev = timersRef.current.get(id)
    if (prev) clearTimeout(prev)
    const timer = setTimeout(() => {
      timersRef.current.delete(id)
      setToasts((list) => list.filter((item) => item.id !== id))
    }, duration)
    timersRef.current.set(id, timer)
  }

  useEffect(() => {
    toastListener = ({ message, kind, duration }) => {
      const ttl = duration ?? (message.length > 75 ? 5500 : kind === 'success' ? 2800 : 4000)
      setToasts((prev) => {
        const existing = prev.find((t) => t.message === message && t.kind === kind)
        if (existing) {
          scheduleDismiss(existing.id, ttl)
          return prev.map((t) => (t.id === existing.id ? { ...t, count: t.count + 1 } : t))
        }
        const id = nextToastId++
        scheduleDismiss(id, ttl)
        return [...prev.slice(-4), { id, message, kind, count: 1, duration: ttl }]
      })
    }

    dialogListener = (dlg) => {
      setDialogQueue((prev) => [...prev, dlg])
    }

    return () => {
      toastListener = null
      dialogListener = null
      timersRef.current.forEach(clearTimeout)
      timersRef.current.clear()
    }
  }, [])

  const activeDialog = dialogQueue[0] ?? null

  useEffect(() => {
    if (!activeDialog) return
    if (activeDialog.mode === 'prompt') {
      setPromptVal(activeDialog.options.defaultValue ?? '')
      setTimeout(() => inputRef.current?.focus(), 20)
    }
  }, [activeDialog])

  const closeActiveDialog = (confirmed: boolean) => {
    if (!activeDialog) return
    if (activeDialog.mode === 'confirm') {
      activeDialog.resolve(confirmed)
    } else {
      activeDialog.resolve(confirmed ? promptVal : null)
    }
    setDialogQueue((prev) => prev.slice(1))
  }

  useEffect(() => {
    if (!activeDialog) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeActiveDialog(false)
      } else if (e.key === 'Enter' && activeDialog.mode === 'confirm') {
        e.preventDefault()
        closeActiveDialog(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDialog, promptVal])

  return (
    <>
      {/* ── Стек неблокирующих тостов ── */}
      <div
        aria-live="polite"
        className="fixed top-4 right-4 z-[9999] flex flex-col gap-2.5 w-[min(380px,calc(100vw-2rem))] pointer-events-none"
      >
        {toasts.map((t) => {
          const st = KIND_STYLE[t.kind]
          return (
            <div
              key={t.id}
              role="status"
              className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-2xl border backdrop-blur-md shadow-2xl nexus-slide-in ${st.border}`}
            >
              <span
                className={`w-6 h-6 rounded-lg flex items-center justify-center text-xs font-black flex-shrink-0 mt-0.5 ${st.badge}`}
              >
                {st.icon}
              </span>
              <div className={`flex-1 min-w-0 text-xs font-semibold leading-relaxed break-words ${st.text}`}>
                {t.message}
                {t.count > 1 && (
                  <span className="ml-2 inline-block px-1.5 py-0.5 text-[10px] font-black rounded-md bg-white/10 text-white">
                    ×{t.count}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                aria-label="Закрыть уведомление"
                className="text-zinc-500 hover:text-white text-sm leading-none px-1 transition-colors flex-shrink-0"
              >
                ✕
              </button>
            </div>
          )
        })}
      </div>

      {/* ── Модальное окно подтверждения / ввода (вместо confirm/prompt) ── */}
      {activeDialog && (
        <div
          className="fixed inset-0 z-[10000] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 nexus-backdrop"
          onClick={() => closeActiveDialog(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm bg-[#12161c] border border-zinc-700/80 rounded-3xl p-6 shadow-2xl nexus-fade-up"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-black text-white mb-2">
              {activeDialog.options.title ||
                (activeDialog.mode === 'confirm' ? 'Подтвердите действие' : 'Введите значение')}
            </h3>
            <p className="text-sm text-zinc-300 leading-relaxed mb-5">{activeDialog.options.message}</p>

            {activeDialog.mode === 'prompt' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  closeActiveDialog(true)
                }}
              >
                <input
                  ref={inputRef}
                  type="text"
                  value={promptVal}
                  onChange={(e) => setPromptVal(e.target.value)}
                  placeholder={activeDialog.options.placeholder}
                  className="w-full mb-5 px-3.5 py-2.5 rounded-xl bg-zinc-900 border border-zinc-700 text-sm text-white focus:outline-none focus:border-yellow-500"
                />
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => closeActiveDialog(false)}
                    className="flex-1 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 text-xs font-bold transition-all"
                  >
                    {activeDialog.options.cancelText || 'Отмена'}
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-2.5 rounded-xl bg-yellow-500 hover:bg-yellow-400 text-black text-xs font-black transition-all"
                  >
                    {activeDialog.options.confirmText || 'ОК'}
                  </button>
                </div>
              </form>
            )}

            {activeDialog.mode === 'confirm' && (
              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => closeActiveDialog(false)}
                  className="flex-1 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 text-xs font-bold transition-all"
                >
                  {activeDialog.options.cancelText || 'Отмена'}
                </button>
                <button
                  type="button"
                  onClick={() => closeActiveDialog(true)}
                  className={`flex-1 py-2.5 rounded-xl text-xs font-black transition-all ${
                    activeDialog.options.danger !== false
                      ? 'bg-red-600 hover:bg-red-500 text-white'
                      : 'bg-yellow-500 hover:bg-yellow-400 text-black'
                  }`}
                >
                  {activeDialog.options.confirmText || 'Подтвердить'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
