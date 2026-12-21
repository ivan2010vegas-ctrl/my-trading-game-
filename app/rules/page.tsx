'use client'
// ПРАВИЛА, ПОЛИТИКА И ОБРАТНАЯ СВЯЗЬ (E-27, E-29)
//
// Только то, что нужно для игры: как победить, первые три шага, экономика,
// война. Политика и почта — коротко в конце, без «воды».
import Link from 'next/link'
import { useState } from 'react'

const CONTACT = 'ivan.2010vegas@gmail.com'

export default function RulesPage() {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(CONTACT)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* clipboard может быть недоступен */ }
  }

  const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section className="bg-[#12161c] border border-zinc-800 rounded-3xl p-5 sm:p-6">
      <h2 className="text-base sm:text-lg font-black text-yellow-500 mb-3">{title}</h2>
      <div className="space-y-2 text-sm text-zinc-300 leading-relaxed">{children}</div>
    </section>
  )

  const Row = ({ n, t, children }: { n: string; t: string; children: React.ReactNode }) => (
    <div className="flex gap-3">
      <span className="shrink-0 w-6 h-6 rounded-full bg-yellow-500 text-black font-black text-xs flex items-center justify-center">{n}</span>
      <p><b className="text-white">{t}</b> — {children}</p>
    </div>
  )

  return (
    <main className="min-h-screen text-white" style={{ background: 'radial-gradient(ellipse at 30% 0%, #1a0a2e 0%, #0b0e11 45%, #0a1628 100%)' }}>
      <header className="sticky top-0 z-50 border-b border-white/5 bg-black/40 backdrop-blur-sm px-4 py-3">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <h1 className="text-xl font-black italic"><span className="text-yellow-500">NEXUS</span> <span className="text-zinc-400 text-sm font-normal not-italic">правила</span></h1>
          <div className="flex gap-2">
            <Link href="/lobby" className="text-[10px] font-black uppercase px-3 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-white transition-all">🎮 Лобби</Link>
            <Link href="/map" className="text-[10px] font-black uppercase px-3 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-yellow-400 transition-all">🗺️ К игре</Link>
          </div>
        </div>
      </header>

      <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-4 pb-16">

        <Card title="🏆 Как победить">
          <p><b className="text-white">Один из двух способов:</b></p>
          <p>1. <b className="text-white">Уничтожить всех</b> — захватить земли всех соперников, чтобы земли остались только у вас.</p>
          <p>2. <b className="text-white">Взять казной</b> — когда время матча истечёт, побеждает тот, у кого больше <b>деньги + накопленный налог</b>.</p>
          <p className="text-zinc-500">Время матча выбирает хост: обычно 30 минут, можно до 3 часов.</p>
        </Card>

        <Card title="🚀 Первые три шага">
          <Row n="1" t="Основать государство">клик по свободной соте → «Создать гос.», стоит 500 $.</Row>
          <Row n="2" t="Построить казарму">клик по своей соте → «Построить». Казарма даёт солдат, а здания поднимают стабильность гекса.</Row>
          <Row n="3" t="Расширяться">с солдатом и деньгами клик по свободной соте рядом (радиус 2) → «Расширить». Каждый следующий гекс дороже: 500 $, 625 $, 750 $…</Row>
        </Card>

        <Card title="💰 Экономика — коротко">
          <p>Раз в минуту приходят ресурсы и налог. <b className="text-white">Стабильность</b> гекса — множитель добычи: 25 % → ×0.5, 50 % → ×1, 100 % → ×1.5; её поднимают здания.</p>
          <p>Налог лежит в резерве — заберите его кнопкой «Собрать налоги», иначе он не в казне. Армия каждый тик стоит денег.</p>
        </Card>

        <Card title="⚔️ Война — коротко">
          <p><b className="text-white">Захват гекса:</b> 800 $ и 3 солдата, радиус 2.</p>
          <p><b className="text-white">Танк:</b> завод танков, стреляет по соседнему гексу, ломает укрепления.</p>
          <p><b className="text-white">Ракета:</b> установка + ракета + 2 катюши, бьёт по площади; ПВО может перехватить.</p>
        </Card>

        <Card title="🤖 Боты">
          <p>Хост добавляет ботов в лобби кнопкой «🤖 + Бот». Они играют по тем же правилам и ходят раз в минуту.</p>
          <p>Хочешь попробовать один — на главном экране есть <b className="text-white">«⚡ Быстрая игра с ботами»</b>: комната на 15 минут, два бота, сразу карта.</p>
        </Card>

        <Card title="🔒 Данные и политика">
          <p className="text-zinc-400">
            Аккаунт анонимный (без почты и пароля), в браузере хранятся только id комнаты и игрока.
            Игровые данные (ник, цвет, ресурсы, сообщения чата комнаты) — в базе Supabase. Почту, телефон
            и геолокацию не собираем, третьим лицам не передаём. Удалить профиль — напишите на почту.
          </p>
        </Card>

        <Card title="✉️ Обратная связь">
          <p>Баг, вопрос или идея — напишите. Приложите код комнаты и что случилось.</p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <a href={`mailto:${CONTACT}?subject=${encodeURIComponent('NEXUS — обратная связь')}`}
              className="px-4 py-3 rounded-2xl bg-yellow-500 hover:bg-yellow-400 text-black font-black text-sm">
              ✉️ Написать на {CONTACT}
            </a>
            <button onClick={copy}
              className="px-4 py-3 rounded-2xl border border-zinc-700 text-zinc-300 hover:text-white hover:border-zinc-500 font-bold text-sm">
              {copied ? '✅ Скопировано' : '📋 Скопировать'}
            </button>
          </div>
        </Card>
      </div>
    </main>
  )
}
