'use client';

import { ExternalLink } from 'lucide-react';
import AppShell from '@/components/AppShell';
import { financesQuoteUrl } from '@/lib/finances-link.mjs';

// ============================================================================
// /compta : l'export vers Sage 50 est remplacé par SARANGE Finances, qui lit
// directement tous les devis (signés en ligne ou non) et en fait les bons de
// commande, factures d'acompte et factures. Plus rien à préparer ici : les
// lignes d'un devis sont figées à la signature, ou demandées par Finances.
// L'adresse reste (favoris du poste comptable) et renvoie vers Finances.
// ============================================================================

export default function ComptaPage() {
  return (
    <AppShell title="Compta" subtitle="La facturation se fait maintenant dans SARANGE Finances.">
      <div className="mx-auto max-w-6xl space-y-4 sm:space-y-6">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
          <h3 className="text-base font-bold text-slate-900">L&apos;export Sage est remplacé par SARANGE Finances</h3>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
            Tous les devis de cette application y sont repris automatiquement : bon de commande, factures d&apos;acompte, facture de solde et suivi des
            règlements se font là-bas, sans rien préparer ici.
          </p>
          <div className="mt-4 flex items-center gap-2">
            <a
              href={financesQuoteUrl()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-orange-500 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-orange-600"
            >
              <ExternalLink size={16} />
              Ouvrir SARANGE Finances
            </a>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
