'use client'

interface Props {
  createModal: any
  myGP: any
  onCreate: () => void
  onClose: () => void
}

export function CreateModal({ createModal, myGP, onCreate, onClose }: Props) {
  if (!createModal || !myGP) return null
  return (
    <div className="fixed inset-0 bg-black/80 nexus-backdrop flex items-center justify-center z-[200]">
      <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4 shadow-2xl nexus-fade-up">
        <h2 className="text-xl font-black text-yellow-500 mb-2 uppercase text-center">Основать государство</h2>
        <p className="text-zinc-500 text-xs text-center mb-6">Гекс ({createModal.col}, {createModal.row})</p>

        {/* Превью игрока */}
        <div className="flex items-center gap-4 bg-black/30 border border-zinc-700 rounded-2xl p-4 mb-6">
          <div className="w-12 h-12 rounded-xl border-2 border-white/20 flex-shrink-0"
            style={{ backgroundColor: myGP.color }}/>
          <div>
            <p className="font-black text-white">{myGP.name}</p>
            <p className="text-xs text-zinc-500">Правитель</p>
          </div>
        </div>

        {/* Стоимость */}
        <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-xl p-3 mb-6">
          <p className="text-[10px] font-black text-yellow-400 uppercase mb-1">Стоимость основания</p>
          <p className="text-yellow-300 font-bold text-sm">💰 500$</p>
        </div>

        <div className="flex gap-3">
          <button onClick={onClose}
            className="flex-1 bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm hover:bg-zinc-700 transition-all">
            Отмена
          </button>
          <button onClick={onCreate}
            className="flex-1 bg-yellow-500 text-black py-3 rounded-xl font-black text-sm hover:bg-yellow-400 transition-all">
            🏰 Основать
          </button>
        </div>
      </div>
    </div>
  )
}