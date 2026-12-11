'use client';

import { FileText, Loader2, Plus, RefreshCw } from 'lucide-react';

import { euro, formatDate, getPartnerStatus } from '@/components/partner/partner-fetch';

/**
 * Les devis du partenaire : client, montant, statut de signature et ce qu'il
 * gagne sur chacun. Un devis s'ouvre pour être modifié, envoyé ou signé.
 */
export default function PartnerQuoteList({ quotes, loading, error, onOpen, onNew, onRefresh, showPartnerName }) {
  const signed = quotes.filter((quote) => quote.status === 'signed');
  const signedGain = signed.reduce((sum, quote) => sum + (Number(quote.partnerAmount) || 0), 0);
  const pending = quotes.filter((quote) => ['sent', 'viewed'].includes(quote.status));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-black text-slate-900">Mes devis</h1>
          <p className="text-sm text-slate-500">
            {signed.length} signé{signed.length > 1 ? 's' : ''} · {euro(signedGain)} gagnés · {pending.length} en attente de signature
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onRefresh} title="Actualiser"
            className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600">
            {loading ? <Loader2 size={18} className="animate-spin" /> : <RefreshCw size={18} />}
          </button>
          <button type="button" onClick={onNew}
            className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0F172A] px-4 text-sm font-bold text-white shadow-sm">
            <Plus size={18} /> Nouveau devis
          </button>
        </div>
      </div>

      {error ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}

      {!loading && !error && quotes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-500">
          <FileText className="mx-auto mb-2 text-slate-300" size={32} />
          Aucun devis pour l&apos;instant. Créez le premier avec « Nouveau devis ».
        </div>
      ) : null}

      <ul className="space-y-2">
        {quotes.map((quote) => {
          const status = getPartnerStatus(quote.status);
          return (
            <li key={quote.quoteId}>
              <button type="button" onClick={() => onOpen(quote.quoteId)} disabled={quote.status === 'deleted'}
                className="w-full rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-slate-300 disabled:opacity-60">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-bold text-slate-900">{quote.clientName || 'Client sans nom'}</p>
                    <p className="truncate text-xs text-slate-500">
                      {[quote.quoteNumber, quote.clientCity, `${quote.voletCount} volet${quote.voletCount > 1 ? 's' : ''}`, quote.withPose ? 'avec pose' : 'fourniture seule']
                        .filter(Boolean)
                        .join(' · ')}
                      {showPartnerName && quote.partnerName ? ` · ${quote.partnerName}` : ''}
                    </p>
                  </div>
                  <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${status.className}`}>{status.label}</span>
                </div>
                <div className="mt-3 flex items-end justify-between gap-3 text-sm">
                  <div className="text-slate-500">
                    {quote.signedAt
                      ? `Signé le ${formatDate(quote.signedAt)}`
                      : quote.sentAt
                        ? `Envoyé le ${formatDate(quote.sentAt)}`
                        : `Modifié le ${formatDate(quote.updatedAt)}`}
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-slate-900">{euro(quote.totalTtc)} TTC</p>
                    <p className="text-xs font-semibold text-emerald-700">Votre gain : {euro(quote.partnerAmount)}</p>
                  </div>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
