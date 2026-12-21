'use client'
// ПРАВИЛА, ПОЛИТИКА И ОБРАТНАЯ СВЯЗЬ
//
// Одна страница, которая объясняет игру новичку (E-27), честно рассказывает,
// какие данные хранятся, и даёт адрес для писем: ivan.2010vegas@gmail.com
import Link from 'next/link'
import { useState } from 'react'

const CONTACT = 'ivan.2010vegas@gmail.com'

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-[#12161c] border border-zinc-800 rounded-3xl p-6 sm:p-8">
      <h2 className="text-lg sm:text-xl font-black text-yellow-500 mb-4">{title}</h2>
      <div className="space-y-3 text-sm text-zinc-300 leading-relaxed">{children}</div>
    </section>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="shrink-0 w-7 h-7 rounded-full bg-yellow-500 text-black font-black text-sm flex items-center justify-center">{n}</span>
      <div>
        <p className="font-black text-white">{title}</p>
        <p className="text-zinc-400">{children}</p>
      </div>
    </div>
  )
}

export default function RulesPage() {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(CONTACT)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* игнорируем */ }
  }

  return (
    <main className="min-h-screen text-white" style={{ background: 'radial-gradient(ellipse at 30% 0%, #1a0a2e 0%, #0b0e11 45%, #0a1628 100%)' }}>
      <header className="sticky top-0 z-50 border-b border-white/5 bg-black/40 backdrop-blur-sm px-4 py-3">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
          <h1 className="text-xl font-black italic"><span className="text-yellow-500">NEXUS</span> <span className="text-zinc-400 text-sm font-normal not-italic">правила</span></h1>
          <div className="flex gap-2">
            <Link href="/lobby" className="text-[10px] font-black uppercase px-3 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-white transition-all">🎮 Лобби</Link>
            <Link href="/map" className="text-[10px] font-black uppercase px-3 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-yellow-400 transition-all">🗺️ К игре</Link>
          </div>
        </div>
      </header>

      <div className="max-w-3xl mx-auto p-4 sm:p-6 space-y-4 sm:space-y-6 pb-16">
        <Section title="🎯 Цель игры">
          <p>
            Вы правите государством на гексагональной карте. Развиваете экономику, расширяете границы,
            строите армию и к концу матча должны иметь <b>самую большую казну</b> — деньги плюс накопленный налог.
          </p>
          <p className="text-zinc-400">
            Матч идёт столько, сколько задал хост при создании комнаты: обычно <b>30–60 минут</b>, можно до 3 часов.
            Когда время истекает, партия завершается сама и определяется победитель.
          </p>
        </Section>

        <Section title="🚀 Первые три шага">
          <Step n={1} title="Основать государство">
            Кликните по свободной соте → «Создать гос.» Это стоит <b>500 $</b>. Это ваша столица.
          </Step>
          <Step n={2} title="Построить казарму">
            На своей соте → «Построить» → «Казарма». Она даёт солдат (нужны для расширения),
            а первые здания ещё и поднимают стабильность гекса — от неё зависит добыча.
          </Step>
          <Step n={3} title="Расширяться и торговать">
            Когда есть солдат и деньги — клик по пустой соте рядом (радиус 2) → «Расширить».
            Каждый следующий гекс дороже: 500 $, 625 $, 750 $… Не забудьте собирать налоги.
          </Step>
        </Section>

        <Section title="⚙️ Экономика">
          <ul className="list-disc pl-5 space-y-1.5">
            <li>Раз в минуту сервер начисляет ресурсы с ваших гексов и зданий.</li>
            <li>Стабильность гекса — множитель добычи: 25 % → ×0.5, 50 % → ×1, 100 % → ×1.5.</li>
            <li>Налог копится в резерве, в казну попадает кнопкой «Собрать налоги».</li>
            <li>Содержание армии списывается каждый тик: большая армия требует денег.</li>
            <li>Форма правления меняет бонусы: монархия — деньги, республика — стабильность, олигархия — ресурсы.</li>
          </ul>
        </Section>

        <Section title="⚔️ Война">
          <ul className="list-disc pl-5 space-y-1.5">
            <li><b>Захват чужого гекса:</b> 800 $ и 3 солдата, только в радиусе 2 от своих земель.</li>
            <li><b>Танки:</b> нужен «Завод танков» (в военной промышленности). Танк стоит на гексе, стреляет по соседнему.</li>
            <li><b>Ракеты:</b> «Ракетная установка» + ракета + 2 катюши. Бьёт по площади, ПВО может перехватить.</li>
            <li>Укрепление на гексе защищает от ракет — его ломают танком.</li>
          </ul>
        </Section>

        <Section title="🤖 Боты">
          <p>
            Хост может добавить ботов кнопкой «🤖 + Бот» в лобби — они играют по тем же правилам и ценам,
            ходят раз в минуту: строят, расширяются, иногда захватывают. Боты не пишут в чат.
          </p>
        </Section>

        <Section title="🔒 Политика конфиденциальности">
          <p>Что игра хранит:</p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li><b>Аккаунт</b> — анонимный идентификатор Supabase Auth (без почты и пароля), хранится в вашем браузере.</li>
            <li><b>Игровые данные</b> — ник, цвет, форма правления, ресурсы, карта комнаты, сообщения чата комнаты.</li>
            <li><b>В браузере</b> — только идентификаторы вашей комнаты и игрока (localStorage), чтобы вернуться в своё государство.</li>
          </ul>
          <p className="text-zinc-400">
            Мы не собираем почту, телефон, геолокацию и не передаём данные третьим лицам, кроме самой Supabase
            (хостинг базы). Данные комнаты удаляются, когда комнату удаляют или когда вы выходите из лобби.
            Если хотите удалить свой игровой профиль — напишите на почту ниже.
          </p>
        </Section>

        <Section title="✉️ Обратная связь">
          <p>Нашли баг, что-то непонятно или есть идея — пишите. Укажите код комнаты и что произошло.</p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a href={`mailto:${CONTACT}?subject=${encodeURIComponent('NEXUS — обратная связь')}`}
              className="px-5 py-3 rounded-2xl bg-yellow-500 hover:bg-yellow-400 text-black font-black">
              ✉️ Написать на {CONTACT}
            </a>
            <button onClick={copy}
              className="px-4 py-3 rounded-2xl border border-zinc-700 text-zinc-300 hover:text-white hover:border-zinc-500 font-bold">
              {copied ? '✅ Скопировано' : '📋 Скопировать адрес'}
            </button>
          </div>
        </Section>

        <p className="text-center text-[10px] text-zinc-600">
          NEXUS — учебная геополитическая стратегия. Играйте с друзьями по коду комнаты.
        </p>
      </div>
    </main>
  )
}
