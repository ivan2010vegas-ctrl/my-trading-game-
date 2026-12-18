import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import GlobalProduction from "./components/GlobalProduction";
import MarketEngine from "./components/MarketEngine";
import AuthGate from "./components/AuthGate";
import NotificationHost from "./components/Notifications";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "NEXUS — геополитическая стратегия",
  description: "Карта государств, экономика, биржа и торговля",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {/* Производство ресурсов работает на любой странице */}
        <GlobalProduction />
        {/* Движение цен и запись истории — графики наполняются постоянно */}
        <MarketEngine />
        {/* Вход в аккаунт гарантирован до загрузки данных страницы */}
        <AuthGate>{children}</AuthGate>
        {/* Единая система тостов и модальных подтверждений вместо нативных alert/confirm */}
        <NotificationHost />
      </body>
    </html>
  );
}
