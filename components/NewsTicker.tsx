'use client'
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'

export default function NewsTicker() {
  const [news, setNews] = useState('Рынок открыт. Ожидайте сводок...')

  useEffect(() => {
    // Подписываемся на новые события в реальном времени
    const channel = supabase.channel('news-channel')
      .on('postgres_changes', { 
        event: 'INSERT', 
        schema: 'public', 
        table: 'game_events' 
      }, 
      (payload) => {
        setNews(payload.new.message)
      })
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [])

  return (
    <div className="w-full bg-[#f0b90b] text-black py-1 overflow-hidden whitespace-nowrap border-b border-black/10">
      <div className="animate-marquee font-black uppercase text-[10px] tracking-tighter inline-block">
        +++ СРОЧНО: {news} +++ СРОЧНО: {news} +++ СРОЧНО: {news} +++ СРОЧНО: {news}
      </div>
      
      <style jsx>{`
        @keyframes marquee {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        .animate-marquee {
          animation: marquee 20s linear infinite;
          padding-left: 100%;
        }
      `}</style>
    </div>
  )
}