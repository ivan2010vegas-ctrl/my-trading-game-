'use client'
import { RESOURCE_TYPES, RESOURCE_ICONS } from '../constants'

interface Props {
  resourceModal: any
  getR: (col: number, row: number) => any
  onAddResource: (rt: string) => void
  onDeleteResource: () => void
  onClose: () => void
}

export function ResourceModal({ resourceModal, getR, onAddResource, onDeleteResource, onClose }: Props) {
  if (!resourceModal) return null
  return (
    <div className="fixed inset-0 bg-black/80 nexus-backdrop flex items-center justify-center z-[200]">
      <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4 shadow-2xl nexus-fade-up-95 nexus-fade-up">
        <h2 className="text-lg font-black text-white mb-2">🛢️ Ресурс (Админ)</h2>
        <p className="text-zinc-500 text-sm mb-6">Гекс ({resourceModal.col}, {resourceModal.row})</p>
        <div className="grid grid-cols-2 gap-3 mb-4">
          {RESOURCE_TYPES.map(rt => (
            <button key={rt} onClick={() => onAddResource(rt)}
              className="bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 hover:border-yellow-500 p-4 rounded-2xl font-bold text-sm text-white transition-all flex items-center gap-2">
              {RESOURCE_ICONS[rt]} {rt === 'bricks' ? 'Бетон' : rt === 'steel' ? 'Сталь' : 'Энергия'}
            </button>
          ))}
          <button onClick={onDeleteResource}
            className="bg-red-900/30 hover:bg-red-700/40 border border-red-700 p-4 rounded-2xl font-bold text-sm text-red-400 transition-all col-span-2">
            🗑 Удалить ресурс
          </button>
        </div>
        <button onClick={onClose} className="w-full bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm">Отмена</button>
      </div>
    </div>
  )
}