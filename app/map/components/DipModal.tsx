'use client'

interface Props {
  dipModal: any
  territories: any[]
  onDiplo: (type: 'alliance' | 'trade_war') => void
  onClose: () => void
}

export function DipModal({ dipModal, territories, onDiplo, onClose }: Props) {
  if (!dipModal) return null
  return (
    <div className="fixed inset-0 bg-black/80 nexus-backdrop flex items-center justify-center z-[200]">
      <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4 shadow-2xl nexus-fade-up-95 nexus-fade-up">
        <h2 className="text-xl font-black text-white mb-4">🌐 Дипломатия</h2>
        <div className="flex items-center gap-3 mb-6">
          {dipModal.player && <div className="w-8 h-8 rounded-full border-2 border-white/20" style={{ backgroundColor: dipModal.player.color }} />}
          <div>
            <p className="font-black text-white">{dipModal.player?.name}</p>
            <p className="text-xs text-zinc-500">{territories.filter(t => t.owner_id === dipModal.player?.id).length} территорий</p>
          </div>
        </div>
        <div className="space-y-3 mb-6">
          <button onClick={() => onDiplo('alliance')}
            className="w-full bg-blue-900/30 hover:bg-blue-800/50 border border-blue-500/40 text-blue-400 py-4 rounded-2xl font-bold transition-all flex items-center justify-center gap-2">
            🤝 Предложить союз
          </button>
          <button onClick={() => onDiplo('trade_war')}
            className="w-full bg-red-900/30 hover:bg-red-800/50 border border-red-500/40 text-red-400 py-4 rounded-2xl font-bold transition-all flex items-center justify-center gap-2">
            ⚔️ Объявить торговую войну
          </button>
        </div>
        <button onClick={onClose} className="w-full bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm">Отмена</button>
      </div>
    </div>
  )
}