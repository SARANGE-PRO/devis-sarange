'use client';

import { ArrowLeft } from 'lucide-react';

import { euro, formatDate } from '@/components/partner/partner-fetch';
import { partnerRequestToStatementEntry } from '@/lib/partner/partner-request.mjs';
import { buildPartnerCommissionStatement } from '@/lib/partner/partner-statement.mjs';

const monthLabel = (key) => {
  const [year, month] = key.split('-').map(Number);
  const label = new Date(year, month - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  return label.charAt(0).toUpperCase() + label.slice(1);
};

function Figure({ label, value, tone = 'text-slate-900' }) {
  return (
    <div className="rounded-xl bg-white p-3 shadow-sm">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`text-lg font-black ${tone}`}>{value}</p>
    </div>
  );
}

/**
 * « Mes commissions » : devis signés par mois, commission, payée ou à payer ;
 * les devis complémentaires SARANGE signés y figurent aussi.
 */
export default function PartnerCommissions({ quotes, requests = [], onClose }) {
  const { months, totals } = buildPartnerCommissionStatement([
    ...quotes,
    ...requests.map(partnerRequestToStatementEntry),
  ]);

  return (
    <div className="space-y-4">
      <button type="button" onClick={onClose}
        className="inline-flex h-10 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600">
        <ArrowLeft size={16} /> Mes devis
      </button>
      <div>
        <h1 className="text-xl font-black text-slate-900">Mes commissions</h1>
        <p className="text-sm text-slate-500">Vos devis signés, par mois de signature. SARANGE indique ici chaque commission réglée.</p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Figure label="Devis signés" value={totals.signedCount} />
        <Figure label="Commissions" value={euro(totals.commission)} />
        <Figure label="Déjà payées" value={euro(totals.paid)} tone="text-emerald-700" />
        <Figure label="À payer" value={euro(totals.due)} tone="text-amber-700" />
      </div>

      {months.length === 0 ? (
        <p className="rounded-2xl bg-white p-6 text-center text-sm text-slate-500 shadow-sm">Aucun devis signé pour l&apos;instant.</p>
      ) : null}

      {months.map((month) => (
        <section key={month.month} className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 p-4">
            <h2 className="font-bold text-slate-900">{monthLabel(month.month)}</h2>
            <p className="text-sm text-slate-600">
              {euro(month.commission)}
              {month.due ? <span className="font-semibold text-amber-700"> · {euro(month.due)} à payer</span> : <span className="font-semibold text-emerald-700"> · tout est payé</span>}
            </p>
          </header>
          <ul className="divide-y divide-slate-100">
            {month.quotes.map((quote) => (
              <li key={quote.quoteId} className="flex items-center justify-between gap-3 p-4 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-slate-900">{quote.clientName || 'Client'}</p>
                  <p className="text-xs text-slate-500">
                    {quote.complementary ? `Devis complémentaire SARANGE${quote.product ? ` (${quote.product})` : ''} · ` : ''}
                    {quote.quoteNumber} · signé le {formatDate(quote.signedAt)} · {euro(quote.totalHt)} HT
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-bold text-slate-900">{euro(quote.partnerAmount)}</p>
                  <p className={`text-xs font-semibold ${quote.commissionPaidAt ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {quote.commissionPaidAt ? `Payée le ${formatDate(quote.commissionPaidAt)}` : 'À payer'}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
