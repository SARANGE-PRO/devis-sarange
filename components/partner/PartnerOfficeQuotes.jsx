'use client';

import { useState } from 'react';
import { ChevronRight, FileText, Loader2 } from 'lucide-react';

import { euro, formatDate } from '@/components/partner/partner-fetch';
import { PARTNER_OFFICE_QUOTE_STATUSES } from '@/lib/partner/partner-request.mjs';

/**
 * Devis faits par SARANGE à la demande du partenaire : en tête de son accueil,
 * avec l'avancement, le prix de chaque variante, sa commission et le PDF reçu
 * par le client (lecture seule).
 */

const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;

/** Le PDF est privé : chargé avec le jeton du compte, puis ouvert en blob. */
export function OfficeQuotePdfButton({ user, request }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const open = async () => {
    // Onglet ouvert dès le clic : après un appel réseau, le navigateur le bloque.
    const tab = isStandalone() ? null : window.open('', '_blank');
    setBusy(true);
    setError('');
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/partner/requests?documentOf=${encodeURIComponent(request.requestId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data?.error || 'Ouverture du devis impossible.');
      }
      const url = URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: 'application/pdf' }));
      if (tab && !tab.closed) {
        tab.location.href = url;
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = `${request.officeQuote?.quoteNumber || 'devis'}.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    } catch (openError) {
      tab?.close();
      setError(openError.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-56 flex-1">
      <button type="button" onClick={() => void open()} disabled={busy}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0F172A] px-4 text-sm font-bold text-white disabled:opacity-50">
        {busy ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />}
        {request.officeQuote?.status === 'signed' ? 'Voir le devis signé (PDF)' : 'Voir le devis (PDF)'}
      </button>
      {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}
    </div>
  );
}

const describeDate = (quote) => {
  if (quote.status === 'signed' && quote.signedAt) return `Signé le ${formatDate(quote.signedAt)}`;
  if (quote.status === 'viewed' && quote.viewedAt) return `Consulté le ${formatDate(quote.viewedAt)}`;
  return quote.sentAt ? `Envoyé le ${formatDate(quote.sentAt)}` : '';
};

/** Prix de chaque variante et commission correspondante. */
export function OfficeQuoteOptions({ quote }) {
  const signed = quote.status === 'signed';
  return (
    <>
      {quote.options.length > 1 ? (
        <p className="text-xs text-slate-500">Le client choisit une variante en signant : votre commission dépend de son choix.</p>
      ) : null}
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
        {quote.options.map((option, index) => (
          <li key={option.id || index} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
            <span className="min-w-0 font-medium text-slate-700">{option.name || 'Montant du devis'}</span>
            <span className="shrink-0 text-right">
              <span className="block font-bold text-slate-900">{euro(option.totalTtc)} TTC</span>
              <span className="block text-xs font-semibold text-emerald-700">
                {signed ? 'Votre commission' : 'Commission si signé'} : {euro(option.commission)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

export default function PartnerOfficeQuotes({ user, requests, onOpen }) {
  if (!requests.length) return null;
  return (
    <section className="mb-6 space-y-3">
      <div>
        <h2 className="text-xl font-black text-slate-900">Devis préparés par SARANGE</h2>
        <p className="text-sm text-slate-500">Faits à votre demande et envoyés à votre client.</p>
      </div>
      <ul className="space-y-3">
        {requests.map((request) => {
          const quote = request.officeQuote;
          const status = PARTNER_OFFICE_QUOTE_STATUSES[quote.status];
          return (
            <li key={request.requestId} className="space-y-3 rounded-2xl border-2 border-orange-300 bg-orange-50/60 p-4 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-bold text-slate-900">{request.clientName || 'Client'}</p>
                  <p className="truncate text-sm text-slate-600">{request.product}</p>
                  <p className="text-xs text-slate-500">{[quote.quoteNumber, describeDate(quote)].filter(Boolean).join(' · ')}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${status.className}`}>{status.label}</span>
              </div>
              <OfficeQuoteOptions quote={quote} />
              <div className="flex flex-wrap items-start gap-2">
                <OfficeQuotePdfButton user={user} request={request} />
                <button type="button" onClick={() => onOpen(request.requestId)}
                  className="inline-flex h-11 items-center gap-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700">
                  Ma demande <ChevronRight size={16} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
