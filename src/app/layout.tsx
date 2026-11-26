import type { Metadata } from "next";
import { DM_Sans } from "next/font/google";
import { DemoBanner } from "./demo-banner";
import "./globals.css";

const bosque = DM_Sans({ subsets: ["latin"], variable: "--font-bosque" });

export const metadata: Metadata = {
  title: { default: "PosadaOS", template: "%s · PosadaOS" },
  description: "Gestión hotelera para propietarios y recepción.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={bosque.variable}>
      <body className="min-h-screen font-sans antialiased">
        <a href="#contenido" className="skip-link">
          Saltar al contenido
        </a>
        <DemoBanner />
        {children}
      </body>
    </html>
  );
}
