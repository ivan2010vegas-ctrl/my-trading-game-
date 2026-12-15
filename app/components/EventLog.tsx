import { useState, useEffect } from 'react'

interface EventLogProps {
  events: any[]
  onClose?: () => void
}

export default function EventLog({ events, onClose }: EventLogProps) {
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
        {events.length === 0 ? (
          <p className="text-zinc-600 text-sm text-center py-4">Пока событий нет</p>
        ) : (
          events.map((e) => (
            <div key={e.id} className="bg-zinc-900/50 rounded-xl p-3 text-sm border-l-4 border-l-transparent hover:border-l-yellow-500 transition-all">
              <div className="flex items-start gap-2">
                <span className="text-lg">{getIcon(e.type)}</span>
                <div className="flex-1">
                  <p className="font-bold text-white">{e.title}</p>
                  <p className="text-xs text-zinc-400">{e.message}</p>
                  <p className="text-[9px] text-zinc-600 mt-1">
                    {new Date(e.created_at).toLocaleTimeString()}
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