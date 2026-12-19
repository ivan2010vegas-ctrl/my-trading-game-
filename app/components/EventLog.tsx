'use client'
// E-11: журнал событий.
//   • `'use client'`: компонент использует события браузера/локаль и монтируется в клиентском дереве;
//   • ключ списка — id события (раньше id мог повторяться при вставке + realtime-дубле);
//   • время с локалью игрока (раньше — без локали, «3:04:05 PM» по-английски);
//   • входящий список дедуплицируется по id и сортируется по времени.
import { useMemo } from 'react'

interface EventLogProps {
  events: any[]
  onClose?: () => void
}

export default function EventLog({ events, onClose }: EventLogProps) {
  // Дедупликация по id + сортировка от новых к старым: одно событие может прийти
  // и из ответа на вставку, и из realtime. Без этого React ругался на дубли ключей.
  const list = useMemo(() => {
    const byId = new Map<string, any>()
    for (const e of events || []) {
      if (!e) continue
      const key = String(e.id ?? `${e.created_at}:${e.title}:${e.message}`)
      if (!byId.has(key)) byId.set(key, e)
    }
    return [...byId.values()].sort(
      (a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime(),
    )
  }, [events])

  const getIcon = (type: string) => {
    switch (type) {
      case 'success': return '✅'
      case 'warning': return '⚠️'
      case 'danger': return '💥'
      case 'info': default: return 'ℹ️'
    }
  }

  return (
    <div className="fixed bottom-4 left-4 w-80 bg-[#12161c] border border-zinc-800 rounded-2xl shadow-2xl z-[200] max-h-96 overflow-hidden flex flex-col">
      <div className="flex justify-between items-center p-4 border-b border-zinc-800">
        <h3 className="font-black text-yellow-500">📋 ИСТОРИЯ</h3>
        {onClose && (
          <button onClick={onClose} className="text-zinc-500 hover:text-white">✕</button>
        )}
      </div>
      <div className="overflow-y-auto flex-1 p-2 space-y-2">
        {list.length === 0 ? (
          <p className="text-zinc-600 text-sm text-center py-4">Пока событий нет</p>
        ) : (
          list.map((e) => (
            <div key={String(e.id)} className="bg-zinc-900/50 rounded-xl p-3 text-sm border-l-4 border-l-transparent hover:border-l-yellow-500 transition-all">
              <div className="flex items-start gap-2">
                <span className="text-lg">{getIcon(e.type)}</span>
                <div className="flex-1">
                  <p className="font-bold text-white">{e.title}</p>
                  <p className="text-xs text-zinc-400">{e.message}</p>
                  <p className="text-[9px] text-zinc-600 mt-1">
                    {e.created_at
                      ? new Date(e.created_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
                      : '—'}
                  </p>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
