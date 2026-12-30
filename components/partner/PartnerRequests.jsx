'use client';

import { useState } from 'react';
import { ArrowLeft, Loader2, Plus, RefreshCw, Send } from 'lucide-react';

import { OfficeQuoteOptions, OfficeQuotePdfButton } from '@/components/partner/PartnerOfficeQuotes';
import PartnerPhotos from '@/components/partner/PartnerPhotos';
import { euro, formatDate, partnerFetch } from '@/components/partner/partner-fetch';
import {
  PARTNER_OFFICE_QUOTE_STATUSES,
  PARTNER_REQUEST_DEFAULT_RATE,
  getPartnerRequestIssues,
  getPartnerRequestStatus,
  sanitizePartnerRequestInput,
} from '@/lib/partner/partner-request.mjs';

/**
 * Demandes de devis complémentaire : ce que l'espace partenaire ne chiffre
 * pas (aluminium, teinte exceptionnelle, autre produit). SARANGE fait le devis
 * au bureau ; une fois signé, la commission apparaît dans « Mes commissions ».
 */

const fieldClass =
  'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 focus:border-[#0F172A] focus:outline-none';

const EMPTY_FORM = {
  client: { prenom: '', nom: '', telephone: '', email: '', adresse: '', ville: '' },
  product: '',
  description: '',
  withPose: true,
};

const PRODUCT_SUGGESTIONS = [
  'Fenêtres aluminium',
  'Baie coulissante aluminium',
  'Porte d’entrée aluminium',
  'Menuiseries PVC teinte exceptionnelle',
  'Volets battants',
  'Store / pergola',
];

function Field({ label, children }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-semibold text-slate-600">{label}</span>
      {children}
    </label>
  );
}

function RequestForm({ user, onCreated, onCancel }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const setClient = (key, value) => setForm((current) => ({ ...current, client: { ...current.client, [key]: value } }));

  const submit = async () => {
    const request = sanitizePartnerRequestInput(form);
    const issues = getPartnerRequestIssues(request);
    if (issues.length) {
      setError(issues[0]);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { requestId } = await partnerFetch(user, '/api/partner/requests', { method: 'POST', body: { request } });
      onCreated(requestId);
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="font-bold text-slate-900">Nouvelle demande de devis à SARANGE</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Prénom du client"><input className={fieldClass} value={form.client.prenom} onChange={(e) => setClient('prenom', e.target.value)} /></Field>
        <Field label="Nom du client"><input className={fieldClass} value={form.client.nom} onChange={(e) => setClient('nom', e.target.value)} /></Field>
        <Field label="Téléphone"><input className={fieldClass} inputMode="tel" value={form.client.telephone} onChange={(e) => setClient('telephone', e.target.value)} /></Field>
        <Field label="E-mail"><input className={fieldClass} type="email" value={form.client.email} onChange={(e) => setClient('email', e.target.value)} /></Field>
        <Field label="Adresse du chantier"><input className={fieldClass} value={form.client.adresse} onChange={(e) => setClient('adresse', e.target.value)} /></Field>
        <Field label="Ville"><input className={fieldClass} value={form.client.ville} onChange={(e) => setClient('ville', e.target.value)} /></Field>
      </div>
      <Field label="Produit souhaité">
        <input className={fieldClass} list="partner-request-products" value={form.product}
          placeholder="ex. baie coulissante aluminium" onChange={(e) => setForm({ ...form, product: e.target.value })} />
        <datalist id="partner-request-products">
          {PRODUCT_SUGGESTIONS.map((label) => <option key={label} value={label} />)}
        </datalist>
      </Field>
      <Field label="Détail : quantités, cotes, teinte, ouverture, remarques">
        <textarea className={`${fieldClass} min-h-32`} value={form.description} maxLength={3000}
          onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </Field>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" className="h-5 w-5" checked={form.withPose} onChange={(e) => setForm({ ...form, withPose: e.target.checked })} />
        Avec pose par SARANGE
      </label>
      <p className="text-xs text-slate-500">
        Vous pourrez ajouter des photos juste après l&apos;envoi. Votre commission sur ce devis :{' '}
        {Math.round(PARTNER_REQUEST_DEFAULT_RATE * 100)} % du montant HT signé, sauf accord différent avec SARANGE.
      </p>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void submit()} disabled={busy}
          className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0F172A] px-4 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Envoyer la demande à SARANGE
        </button>
        <button type="button" onClick={onCancel} className="h-11 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-600">
          Annuler
        </button>
      </div>
    </section>
  );
}

function RequestCard({ user, request, open, onToggle }) {
  // Devis parti chez le client : son avancement réel plutôt que celui de la demande.
  const status =
    (request.status === 'quoted' && PARTNER_OFFICE_QUOTE_STATUSES[request.officeQuote?.status]) || getPartnerRequestStatus(request.status);
  return (
    <li className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <button type="button" onClick={onToggle} className="flex w-full items-start justify-between gap-3 p-4 text-left">
        <div className="min-w-0">
          <p className="truncate font-semibold text-slate-900">{request.clientName || 'Client'}</p>
          <p className="truncate text-sm text-slate-600">{request.product}</p>
          <p className="text-xs text-slate-500">
            Demandé le {formatDate(request.createdAt)}
            {request.linkedQuoteNumber ? ` · devis ${request.linkedQuoteNumber}` : ''}
            {request.photoCount ? ` · ${request.photoCount} photo${request.photoCount > 1 ? 's' : ''}` : ''}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${status.className}`}>{status.label}</span>
          {request.status === 'signed' ? (
            <p className="mt-1 text-sm font-bold text-emerald-700">{euro(request.commission?.amount)}</p>
          ) : null}
        </div>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-slate-100 p-4 text-sm">
          {request.officeQuote ? (
            <div className="space-y-3 rounded-xl bg-orange-50/60 p-3">
              <p className="font-bold text-slate-900">Devis SARANGE {request.officeQuote.quoteNumber}</p>
              <OfficeQuoteOptions quote={request.officeQuote} />
              <OfficeQuotePdfButton user={user} request={request} />
            </div>
          ) : null}
          <p className="whitespace-pre-line text-slate-700">{request.description}</p>
          <p className="text-slate-500">{request.withPose ? 'Avec pose' : 'Fourniture seule'}</p>
          {request.status === 'signed' ? (
            <p className="text-slate-700">
              Signé le {formatDate(request.signedAt)} · {euro(request.commission?.baseHt)} HT · votre commission{' '}
              {euro(request.commission?.amount)}
              {request.commissionPaidAt ? ` (payée le ${formatDate(request.commissionPaidAt)})` : ' (à payer)'}
            </p>
          ) : null}
          <PartnerPhotos user={user} kind="request" quoteId={request.requestId} readOnly={request.status === 'cancelled'} />
        </div>
      ) : null}
    </li>
  );
}

export default function PartnerRequests({ user, initialOpenId = '', requests, loading, error, onRefresh, onClose }) {
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState(initialOpenId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onClose}
          className="inline-flex h-10 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600">
          <ArrowLeft size={16} /> Mes devis
        </button>
        <button type="button" onClick={onRefresh} title="Actualiser"
          className="ml-auto inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600">
          {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
        </button>
      </div>
      <div>
        <h1 className="text-xl font-black text-slate-900">Demandes à SARANGE</h1>
        <p className="text-sm text-slate-500">
          Pour ce que vous ne chiffrez pas ici : aluminium, teintes exceptionnelles, autres produits. SARANGE prépare le
          devis et vous tient informé.
        </p>
      </div>
      {creating ? (
        <RequestForm user={user} onCancel={() => setCreating(false)}
          onCreated={(requestId) => { setCreating(false); setOpenId(requestId); onRefresh(); }} />
      ) : (
        <button type="button" onClick={() => setCreating(true)}
          className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0F172A] px-4 text-sm font-semibold text-white">
          <Plus size={16} /> Nouvelle demande
        </button>
      )}
      {error ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      {!loading && !requests.length && !creating ? (
        <p className="rounded-2xl bg-white p-6 text-center text-sm text-slate-500 shadow-sm">Aucune demande pour l&apos;instant.</p>
      ) : null}
      <ul className="space-y-3">
        {requests.map((request) => (
          <RequestCard key={request.requestId} user={user} request={request} open={openId === request.requestId}
            onToggle={() => setOpenId(openId === request.requestId ? '' : request.requestId)} />
        ))}
      </ul>
    </div>
  );
}
