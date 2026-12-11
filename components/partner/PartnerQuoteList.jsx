'use client';

import { useState } from 'react';
import { BellRing, FileText, Loader2, Plus, RefreshCw, Search, X } from 'lucide-react';

import { euro, formatDate, getPartnerStatus, partnerFetch } from '@/components/partner/partner-fetch';
import { describePartnerFollowUp } from '@/lib/partner/partner-follow-up.mjs';
import {
  PARTNER_REMINDER_LEVELS,
  matchesPartnerQuoteSearch,
  nextPartnerReminderLevel,
} from '@/lib/partner/partner-profile.mjs';

const REMINDABLE = new Set(['sent', 'viewed', 'expired']);

/** Relance d'un devis envoyé : choix du niveau (le suivant est proposé), puis envoi. */
function ReminderPanel({ user, quote, onDone, onCancel }) {
  const [level, setLevel] = useState(() => nextPartnerReminderLevel(quote.reminderCount));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async () => {
    setBusy(true);
    setError('');
    try {
      await partnerFetch(user, '/api/partner/quotes', {
        method: 'POST',
        body: { action: 'remind', quoteId: quote.quoteId, level },
      });
      onDone(`Relance envoyée à ${quote.clientEmail || quote.clientName}.`);
    } catch (sendError) {
      setError(sendError.message);
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm">
      <p className="font-semibold text-sky-900">
        Relancer {quote.clientName || 'le client'} par e-mail
        {quote.reminderCount ? ` (déjà ${quote.reminderCount} relance${quote.reminderCount > 1 ? 's' : ''})` : ''}
      </p>
      {PARTNER_REMINDER_LEVELS.map((option) => (
        <label key={option.level} className="flex items-start gap-2 text-slate-700">
          <input type="radio" className="mt-1 h-4 w-4" checked={level === option.level} onChange={() => setLevel(option.level)} />
          <span><strong>{option.label}</strong> · {option.hint}</span>
        </label>
      ))}
      {error ? <p className="text-red-700">{error}</p> : null}
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className="h-10 flex-1 rounded-xl border border-slate-200 bg-white font-semibold text-slate-600">
          Annuler
        </button>
        <button type="button" onClick={() => void send()} disabled={busy}
          className="inline-flex h-10 flex-[2] items-center justify-center gap-2 rounded-xl bg-sky-700 font-bold text-white disabled:opacity-40">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <BellRing size={16} />} Envoyer la relance
        </button>
      </div>
    </div>
  );
}

/**
 * Les devis du partenaire : client, montant, statut de signature et ce qu'il
 * gagne sur chacun. Recherche, relance des devis envoyés ; un devis s'ouvre
 * pour être modifié, envoyé, signé ou supprimé.
 */
export default function PartnerQuoteList({ user, quotes, loading, error, onOpen, onNew, onRefresh, showPartnerName }) {
  const [search, setSearch] = useState('');
  const [remindId, setRemindId] = useState('');
  const [notice, setNotice] = useState('');

  const signed = quotes.filter((quote) => quote.status === 'signed');
  const signedGain = signed.reduce((sum, quote) => sum + (Number(quote.partnerAmount) || 0), 0);
  const pending = quotes.filter((quote) => ['sent', 'viewed'].includes(quote.status));
  const shown = quotes.filter((quote) => matchesPartnerQuoteSearch(quote, search));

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

      {quotes.length > 0 ? (
        <label className="relative block">
          <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
            placeholder="Rechercher : client, n° de devis, ville, e-mail, téléphone"
            className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-10 text-base text-slate-900 focus:border-[#0F172A] focus:outline-none" />
          {search ? (
            <button type="button" onClick={() => setSearch('')} title="Effacer"
              className="absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400">
              <X size={16} />
            </button>
          ) : null}
        </label>
      ) : null}

      {error ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      {notice ? <p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{notice}</p> : null}

      {!loading && !error && quotes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-500">
          <FileText className="mx-auto mb-2 text-slate-300" size={32} />
          Aucun devis pour l&apos;instant. Créez le premier avec « Nouveau devis ».
        </div>
      ) : null}
      {quotes.length > 0 && shown.length === 0 ? (
        <p className="rounded-2xl bg-white p-6 text-center text-sm text-slate-500 shadow-sm">Aucun devis ne correspond à « {search} ».</p>
      ) : null}

      <ul className="space-y-2">
        {shown.map((quote) => {
          const status = getPartnerStatus(quote.status);
          const canRemind = REMINDABLE.has(quote.status) && Boolean(quote.clientEmail);
          return (
            <li key={quote.quoteId} className="rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:border-slate-300">
              <button type="button" onClick={() => onOpen(quote.quoteId)} className="w-full p-4 text-left">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-bold text-slate-900">{quote.clientName || 'Client sans nom'}</p>
                    <p className="truncate text-xs text-slate-500">
                      {[quote.quoteNumber, quote.clientCity, `${quote.voletCount} volet${quote.voletCount > 1 ? 's' : ''}`, quote.withPose ? 'avec pose' : 'fourniture seule',
                        quote.variantCount > 1 ? (quote.status === 'signed' && quote.variantName ? `variante signée : ${quote.variantName}` : `${quote.variantCount} variantes`) : '']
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
                    {quote.lastReminderAt && quote.status !== 'signed' ? (
                      <span className="block text-xs">Relancé le {formatDate(quote.lastReminderAt)}</span>
                    ) : null}
                    {quote.status === 'signed' && describePartnerFollowUp(quote.followUp).current ? (
                      <span className="block text-xs font-semibold text-emerald-700">
                        {describePartnerFollowUp(quote.followUp).current.label} · {formatDate(describePartnerFollowUp(quote.followUp).current.doneAt)}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-slate-900">{euro(quote.totalTtc)} TTC</p>
                    <p className="text-xs font-semibold text-emerald-700">Votre gain : {euro(quote.partnerAmount)}</p>
                  </div>
                </div>
              </button>
              {canRemind ? (
                <div className="border-t border-slate-100 px-4 pb-3 pt-2">
                  {remindId === quote.quoteId ? (
                    <ReminderPanel user={user} quote={quote} onCancel={() => setRemindId('')}
                      onDone={(message) => {
                        setRemindId('');
                        setNotice(message);
                        onRefresh();
                      }} />
                  ) : (
                    <button type="button" onClick={() => { setRemindId(quote.quoteId); setNotice(''); }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 text-sm font-semibold text-sky-800">
                      <BellRing size={15} /> Relancer
                    </button>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
