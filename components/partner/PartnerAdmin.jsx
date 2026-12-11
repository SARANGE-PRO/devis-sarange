'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Camera, Download, Loader2, LogOut, RefreshCw, ShieldCheck } from 'lucide-react';

import FirebaseAuthCard from '@/components/FirebaseAuthCard';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import PartnerPhotos from '@/components/partner/PartnerPhotos';
import { describeQuoteContent, euro, formatDate, getPartnerStatus, partnerFetch, percent } from '@/components/partner/partner-fetch';
import { PARTNER_FOLLOW_UP_STEPS } from '@/lib/partner/partner-follow-up.mjs';
import { PARTNER_REQUEST_STATUSES, getPartnerRequestStatus } from '@/lib/partner/partner-request.mjs';

/**
 * Espace d'administration des partenaires (lien à part, administrateurs
 * seulement) : répartition de chaque dossier, relevés mensuels, hypothèses
 * datées du modèle, prix des teintes hors standard. Toutes les données
 * viennent de /api/partner/admin, qui revérifie le rôle à chaque appel.
 */

const HYPOTHESIS_FIELDS = [
  { key: 'partnerRateSupply', label: 'Part partenaire, fourniture seule', unit: '%' },
  { key: 'partnerRateWithPose', label: 'Part partenaire, avec pose', unit: '%' },
  { key: 'savRate', label: 'Provision SAV (du CA HT)', unit: '%' },
  { key: 'minContributionRate', label: 'Seuil marge contributive SARANGE', unit: '%' },
  { key: 'minFullMarginRate', label: 'Seuil marge complète SARANGE', unit: '%' },
  { key: 'workshopHourlyCost', label: 'Coût atelier', unit: '€ / h' },
  { key: 'workshopHoursPerUnit', label: 'Temps atelier par volet', unit: 'h' },
  { key: 'packagingPerUnit', label: 'Emballage par volet (sans pose)', unit: '€' },
  { key: 'poseCostPerUnit', label: 'Coût de pose par volet', unit: '€' },
  { key: 'fixedCostPerUnit', label: 'Frais fixes par volet', unit: '€' },
];

const toPercentInput = (rate) => String(Math.round(Number(rate || 0) * 10000) / 100);
const fromPercentInput = (value) => Number(String(value).replace(',', '.')) / 100;
const num = (value) => Number(String(value).replace(',', '.'));

const monthKey = (iso) => (iso ? iso.slice(0, 7) : '');
const monthLabel = (key) => {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
};

const csvNumber = (value) => (Number(value) || 0).toFixed(2).replace('.', ',');
const csvText = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
const downloadCsv = (filename, rows) => {
  const content = `﻿${rows.map((row) => row.join(';')).join('\r\n')}`;
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

const inputClass =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0F172A] focus:outline-none';

function Amount({ label, value, rate, tone = '' }) {
  return (
    <div className={`rounded-lg bg-slate-50 px-3 py-2 ${tone}`}>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="font-bold text-slate-900">
        {euro(value)}
        {rate !== undefined ? <span className="ml-1 text-xs font-semibold text-slate-500">{percent(rate * 100)}</span> : null}
      </p>
    </div>
  );
}

function SpecialColorForm({ color, onSave, busy }) {
  const [value, setValue] = useState(color.specialPublicTtc ? String(color.specialPublicTtc) : '');
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
      <p className="font-semibold text-amber-900">
        Teinte hors standard{color.colorName ? ` « ${color.colorName} »` : ''} · {color.room || 'volet'} {color.widthMm} × {color.heightMm} mm
        {color.quantity > 1 ? ` × ${color.quantity}` : ''} (grille {color.gridWidth} × {color.gridHeight})
      </p>
      <p className="text-xs text-amber-800">
        {color.pending ? 'Prix en attente : le partenaire ne peut pas envoyer ce devis.' : 'Prix validé.'}
      </p>
      <div className="mt-2 flex gap-2">
        <input className={inputClass} type="number" inputMode="decimal" step="0.01" placeholder="Prix public TTC par volet"
          value={value} onChange={(event) => setValue(event.target.value)} />
        <button type="button" disabled={busy} onClick={() => onSave(value)}
          className="shrink-0 rounded-lg bg-[#0F172A] px-3 text-sm font-semibold text-white disabled:opacity-40">
          {busy ? <Loader2 size={14} className="animate-spin" /> : 'Valider'}
        </button>
      </div>
    </div>
  );
}

function DossierCard({ user, dossier, busyKey, onSpecialPrice, onTogglePaid, onFollowUp }) {
  const [showPhotos, setShowPhotos] = useState(false);
  const status = getPartnerStatus(dossier.status);
  const internal = dossier.internal;
  const sarange = internal?.sarange;
  const ok = sarange?.thresholdsMet === true;
  // Sans volet solaire, la marge n'est pas calculable (coûts des autres
  // produits non branchés) : voyant gris.
  const hasSolar = (dossier.voletCount || 0) > 0;
  const products = internal?.products || null;
  return (
    <li className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-bold text-slate-900">{dossier.clientName || 'Client sans nom'}</p>
          <p className="text-xs text-slate-500">
            {[dossier.quoteNumber, dossier.clientCity, dossier.partnerName, describeQuoteContent(dossier),
              dossier.withPose ? 'avec pose' : 'fourniture seule', dossier.modelVersion ? `modèle ${dossier.modelVersion}` : '']
              .filter(Boolean)
              .join(' · ')}
          </p>
          {dossier.variants ? (
            <p className="text-xs text-indigo-800">
              {dossier.status === 'signed' ? `Variante signée : ${dossier.variantName} · ` : ''}
              Variantes : {dossier.variants.map((variant) => `${variant.name} ${euro(variant.totals?.ht)} HT (partenaire ${euro(variant.partnerAmount)})`).join(' · ')}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <span className={`h-3 w-3 rounded-full ${!hasSolar ? 'bg-slate-300' : ok ? 'bg-emerald-500' : 'bg-red-500'}`}
            title={!hasSolar ? 'Marge non calculée : coûts des fenêtres et autres volets pas encore branchés' : ok ? 'Seuils de marge tenus (volets solaires)' : 'Seuils de marge non tenus (volets solaires)'} />
          <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${status.className}`}>{status.label}</span>
        </div>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        {dossier.signedAt ? `Signé le ${formatDate(dossier.signedAt)}` : dossier.sentAt ? `Envoyé le ${formatDate(dossier.sentAt)}` : `Modifié le ${formatDate(dossier.updatedAt)}`}
        {dossier.totals?.discountPercent ? ` · remise ${percent(dossier.totals.discountPercent)}` : ''}
        {dossier.partner?.forced ? ' · remise forcée (prise sur la part partenaire)' : ''}
      </p>

      {dossier.totals && internal ? (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Amount label="Prix client HT" value={dossier.totals.ht} />
          <Amount label="Prix client TTC" value={dossier.totals.ttc} />
          <Amount label={dossier.partnerName || 'Partenaire'} value={dossier.partner?.amount}
            rate={dossier.totals.ht ? (dossier.partner?.amount || 0) / dossier.totals.ht : 0} />
          {(internal.shares || []).map((share) => (
            <Amount key={share.id} label={share.label} value={share.amount} rate={share.rate} />
          ))}
          <Amount label="Provision SAV" value={internal.sav} />
          {hasSolar ? (
            <>
              <Amount label={products ? 'Coûts volets solaires' : 'Coûts (matière, atelier, pose…)'} value={internal.costs?.total} />
              <Amount label={products ? 'Marge contributive (solaires)' : 'Marge contributive SARANGE'} value={sarange?.contribution}
                rate={sarange?.contributionRate} tone={ok ? 'ring-1 ring-emerald-200' : 'ring-1 ring-red-200'} />
              <Amount label={products ? 'Marge complète (solaires)' : 'Marge complète SARANGE'} value={sarange?.fullMargin}
                rate={sarange?.fullMarginRate} tone={ok ? 'ring-1 ring-emerald-200' : 'ring-1 ring-red-200'} />
            </>
          ) : null}
        </div>
      ) : null}
      {products ? (
        <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600">
          <p className="flex items-center gap-2 font-semibold text-slate-700">
            <span className="h-2.5 w-2.5 rounded-full bg-slate-300" title="Coûts de revient pas encore branchés" />
            Fenêtres, portes et autres volets (prix du bureau −20 %)
          </p>
          <p className="mt-1">
            {[
              `prix client ${euro(products.soldHt)} HT${products.discountHt ? ` (remise ${euro(products.discountHt)})` : ''}`,
              `partenaire ${euro(products.partnerAmount)}`,
              ...(products.shares || []).map((share) => `${share.label} ${euro(share.amount)}`),
              `SAV ${euro(products.sav)}`,
              `reste SARANGE avant coûts ${euro(products.sarangeBeforeCosts)}`,
            ].join(' · ')}
          </p>
        </div>
      ) : null}

      {dossier.specialColors?.length ? (
        <div className="mt-3 space-y-2">
          {dossier.specialColors.map((color) => (
            <SpecialColorForm key={color.voletId} color={color} busy={busyKey === `${dossier.quoteId}:${color.voletId}`}
              onSave={(value) => onSpecialPrice(dossier, color, value)} />
          ))}
        </div>
      ) : null}

      {dossier.note ? <p className="mt-3 rounded-lg bg-slate-50 p-2 text-sm text-slate-700">Note du partenaire : {dossier.note}</p> : null}
      {dossier.siteNotes?.length ? (
        <ul className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2 text-sm text-slate-700">
          {dossier.siteNotes.map((entry) => (
            <li key={entry.voletId}><strong>{entry.room || 'Volet'}</strong> : {entry.note}</li>
          ))}
        </ul>
      ) : null}

      {dossier.photoCount ? (
        <div className="mt-3">
          {showPhotos ? (
            <PartnerPhotos user={user} quoteId={dossier.quoteId} readOnly title="Photos du chantier" />
          ) : (
            <button type="button" onClick={() => setShowPhotos(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-600">
              <Camera size={14} /> Voir les {dossier.photoCount} photo{dossier.photoCount > 1 ? 's' : ''} du chantier
            </button>
          )}
        </div>
      ) : null}

      {dossier.status === 'signed' ? (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 rounded-lg border border-slate-100 p-2 text-sm text-slate-700">
          <span className="w-full text-xs font-semibold uppercase tracking-wide text-slate-500">Suivi (visible par le partenaire)</span>
          {PARTNER_FOLLOW_UP_STEPS.map((step) => (
            <label key={step.id} className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4" checked={Boolean(dossier.followUp?.[step.id])}
                disabled={busyKey === `follow:${dossier.quoteId}`}
                onChange={(event) => onFollowUp(dossier, step.id, event.target.checked)} />
              {step.label}{dossier.followUp?.[step.id] ? ` (${formatDate(dossier.followUp[step.id])})` : ''}
            </label>
          ))}
        </div>
      ) : null}

      {dossier.status === 'signed' ? (
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="h-4 w-4" checked={Boolean(dossier.commissionPaidAt)} disabled={busyKey === `paid:${dossier.quoteId}`}
            onChange={(event) => onTogglePaid(dossier, event.target.checked)} />
          Commission partenaire payée{dossier.commissionPaidAt ? ` le ${formatDate(dossier.commissionPaidAt)}` : ''}
        </label>
      ) : null}
    </li>
  );
}

/** Demande de devis complémentaire : chiffrée au bureau puis rattachée par son numéro. */
function RequestAdminCard({ user, request, busy, onSave }) {
  const [form, setForm] = useState(() => ({
    status: request.status === 'signed' ? 'quoted' : request.status,
    linkQuoteNumber: request.linkedQuoteNumber || '',
    rate: toPercentInput(request.commission?.rate),
    baseHt: request.commissionBaseOverridden ? String(request.commission?.baseHt ?? '') : '',
    adminNote: request.adminNote || '',
  }));
  const [open, setOpen] = useState(request.status === 'new');
  const status = getPartnerRequestStatus(request.status);
  const client = request.client || {};

  const save = () => {
    const changes = {
      adminNote: form.adminNote,
      commissionRate: fromPercentInput(form.rate),
      commissionBaseHt: form.baseHt.trim() === '' ? null : num(form.baseHt),
    };
    if (request.status !== 'signed') changes.status = form.status;
    if (form.linkQuoteNumber.trim() !== (request.linkedQuoteNumber || '')) changes.linkQuoteNumber = form.linkQuoteNumber.trim();
    onSave(request, changes);
  };

  return (
    <li className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full flex-wrap items-start justify-between gap-2 p-4 text-left">
        <div className="min-w-0">
          <p className="font-bold text-slate-900">{request.clientName || 'Client'} · {request.product}</p>
          <p className="text-xs text-slate-500">
            {request.partnerName} · demandé le {formatDate(request.createdAt)}
            {request.linkedQuoteNumber ? ` · devis ${request.linkedQuoteNumber}` : ''}
            {request.photoCount ? ` · ${request.photoCount} photo${request.photoCount > 1 ? 's' : ''}` : ''}
          </p>
        </div>
        <div className="text-right">
          <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${status.className}`}>{status.label}</span>
          <p className="mt-1 text-xs text-slate-600">
            {euro(request.commission?.baseHt)} HT · partenaire {euro(request.commission?.amount)} ({percent((request.commission?.rate || 0) * 100)})
          </p>
        </div>
      </button>
      {open ? (
        <div className="space-y-4 border-t border-slate-100 p-4 text-sm">
          <div className="grid gap-1 text-slate-700 sm:grid-cols-2">
            <p>{[client.telephone, client.email].filter(Boolean).join(' · ')}</p>
            <p>{[client.adresse, client.ville].filter(Boolean).join(', ')}</p>
            <p>{request.withPose ? 'Avec pose' : 'Fourniture seule'}</p>
          </div>
          <p className="whitespace-pre-line rounded-xl bg-slate-50 p-3 text-slate-800">{request.description}</p>
          <PartnerPhotos user={user} kind="request" quoteId={request.requestId} readOnly title="Photos du partenaire" />
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-xs font-semibold text-slate-600">Devis du bureau rattaché (numéro, vide = aucun)</span>
              <input className={inputClass} value={form.linkQuoteNumber} placeholder="ex. D-2026-…"
                onChange={(event) => setForm({ ...form, linkQuoteNumber: event.target.value })} />
            </label>
            <label className="space-y-1">
              <span className="text-xs font-semibold text-slate-600">Statut</span>
              <select className={inputClass} value={form.status} disabled={request.status === 'signed'}
                onChange={(event) => setForm({ ...form, status: event.target.value })}>
                {Object.entries(PARTNER_REQUEST_STATUSES).filter(([id]) => id !== 'signed').map(([id, entry]) => (
                  <option key={id} value={id}>{entry.label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs font-semibold text-slate-600">Commission partenaire (%)</span>
              <input className={inputClass} inputMode="decimal" value={form.rate} onChange={(event) => setForm({ ...form, rate: event.target.value })} />
            </label>
            <label className="space-y-1">
              <span className="text-xs font-semibold text-slate-600">Base HT de la commission (vide = HT du devis)</span>
              <input className={inputClass} inputMode="decimal" value={form.baseHt} onChange={(event) => setForm({ ...form, baseHt: event.target.value })} />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-slate-600">Note interne (jamais montrée au partenaire)</span>
            <textarea className={`${inputClass} min-h-20`} value={form.adminNote} maxLength={1000}
              onChange={(event) => setForm({ ...form, adminNote: event.target.value })} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={save} disabled={busy}
              className="inline-flex items-center gap-1 rounded-lg bg-[#0F172A] px-3 py-2 font-semibold text-white disabled:opacity-50">
              {busy ? <Loader2 size={14} className="animate-spin" /> : null} Enregistrer
            </button>
            {request.status === 'signed' ? (
              <label className="inline-flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={Boolean(request.commissionPaidAt)} disabled={busy}
                  onChange={(event) => onSave(request, { commissionPaid: event.target.checked })} />
                Commission payée{request.commissionPaidAt ? ` le ${formatDate(request.commissionPaidAt)}` : ''}
              </label>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

function Statements({ dossiers, requests = [] }) {
  const signed = dossiers.filter((dossier) => dossier.status === 'signed' && dossier.signedAt);
  const signedRequests = requests.filter((request) => request.status === 'signed' && request.signedAt);
  const months = [...new Set([...signed, ...signedRequests].map((entry) => monthKey(entry.signedAt)))].sort().reverse();
  const [month, setMonth] = useState(months[0] || '');
  const selected = signed.filter((dossier) => monthKey(dossier.signedAt) === month);
  const selectedRequests = signedRequests.filter((request) => monthKey(request.signedAt) === month);
  const requestTotals = {
    ht: selectedRequests.reduce((total, request) => total + (Number(request.commission?.baseHt) || 0), 0),
    partner: selectedRequests.reduce((total, request) => total + (Number(request.commission?.amount) || 0), 0),
  };
  const shareLabels = [...new Map(selected.flatMap((d) => d.internal?.shares || []).map((s) => [s.id, s.label])).entries()];
  const sum = (pick) => selected.reduce((total, dossier) => total + (Number(pick(dossier)) || 0), 0);
  const totals = {
    ht: sum((d) => d.totals?.ht),
    ttc: sum((d) => d.totals?.ttc),
    partner: sum((d) => d.partner?.amount),
    sav: sum((d) => d.internal?.sav),
    costs: sum((d) => d.internal?.costs?.total),
    contribution: sum((d) => d.internal?.sarange?.contribution),
    fullMargin: sum((d) => d.internal?.sarange?.fullMargin),
    paid: sum((d) => (d.commissionPaidAt ? d.partner?.amount : 0)),
  };
  const shareTotal = (id) => sum((d) => (d.internal?.shares || []).find((share) => share.id === id)?.amount);

  if (!months.length) {
    return <p className="rounded-2xl bg-white p-6 text-sm text-slate-500 shadow-sm">Aucun devis signé pour l&apos;instant.</p>;
  }

  const exportFull = () =>
    downloadCsv(`partenaire-releve-complet-${month}.csv`, [
      ['Signé le', 'Devis', 'Client', 'Partenaire', 'Pose', 'CA HT', 'CA TTC', 'Part partenaire', ...shareLabels.map(([, label]) => label),
        'SAV', 'Coûts', 'Marge contributive', 'Marge complète', 'Seuils tenus', 'Commission payée'].map(csvText),
      ...selected.map((d) => [
        csvText(formatDate(d.signedAt)), csvText(d.quoteNumber), csvText(d.clientName), csvText(d.partnerName), csvText(d.withPose ? 'oui' : 'non'),
        csvNumber(d.totals?.ht), csvNumber(d.totals?.ttc), csvNumber(d.partner?.amount),
        ...shareLabels.map(([id]) => csvNumber((d.internal?.shares || []).find((share) => share.id === id)?.amount)),
        csvNumber(d.internal?.sav), csvNumber(d.internal?.costs?.total), csvNumber(d.internal?.sarange?.contribution),
        csvNumber(d.internal?.sarange?.fullMargin), csvText(d.internal?.sarange?.thresholdsMet ? 'oui' : 'non'),
        csvText(d.commissionPaidAt ? formatDate(d.commissionPaidAt) : ''),
      ]),
    ]);

  // Relevé à transmettre au partenaire : SES informations seulement.
  const exportPartner = () =>
    downloadCsv(`releve-commissions-${month}.csv`, [
      ['Signé le', 'Devis', 'Client', 'Pose', 'Montant HT', 'Votre commission', 'Payée le'].map(csvText),
      ...selected.map((d) => [
        csvText(formatDate(d.signedAt)), csvText(d.quoteNumber), csvText(d.clientName), csvText(d.withPose ? 'oui' : 'non'),
        csvNumber(d.totals?.ht), csvNumber(d.partner?.amount), csvText(d.commissionPaidAt ? formatDate(d.commissionPaidAt) : ''),
      ]),
      ...selectedRequests.map((r) => [
        csvText(formatDate(r.signedAt)), csvText(r.linkedQuoteNumber), csvText(r.clientName), csvText(`complémentaire : ${r.product}`),
        csvNumber(r.commission?.baseHt), csvNumber(r.commission?.amount), csvText(r.commissionPaidAt ? formatDate(r.commissionPaidAt) : ''),
      ]),
      [csvText('Total'), '', '', '', csvNumber(totals.ht + requestTotals.ht), csvNumber(totals.partner + requestTotals.partner), ''],
    ]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select className={`${inputClass} w-auto`} value={month} onChange={(event) => setMonth(event.target.value)}>
          {months.map((key) => <option key={key} value={key}>{monthLabel(key)}</option>)}
        </select>
        <button type="button" onClick={exportFull} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold">
          <Download size={14} /> Relevé complet (interne)
        </button>
        <button type="button" onClick={exportPartner} className="inline-flex items-center gap-1 rounded-lg bg-[#0F172A] px-3 py-2 text-sm font-semibold text-white">
          <Download size={14} /> Relevé à envoyer au partenaire
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Amount label={`${selected.length} devis signé${selected.length > 1 ? 's' : ''} · CA HT`} value={totals.ht} />
        <Amount label="CA TTC" value={totals.ttc} />
        <Amount label="Commissions partenaire" value={totals.partner} />
        <Amount label="dont payées" value={totals.paid} />
        {shareLabels.map(([id, label]) => <Amount key={id} label={label} value={shareTotal(id)} />)}
        <Amount label="Provision SAV" value={totals.sav} />
        <Amount label="Coûts" value={totals.costs} />
        <Amount label="Marge contributive SARANGE" value={totals.contribution} rate={totals.ht ? totals.contribution / totals.ht : 0} />
        <Amount label="Marge complète SARANGE" value={totals.fullMargin} rate={totals.ht ? totals.fullMargin / totals.ht : 0} />
      </div>
      <ul className="divide-y divide-slate-100 rounded-2xl bg-white shadow-sm">
        {selected.map((d) => (
          <li key={d.quoteId} className="flex flex-wrap justify-between gap-2 p-3 text-sm">
            <span>{formatDate(d.signedAt)} · {d.quoteNumber} · {d.clientName}</span>
            <span className="font-semibold">{euro(d.totals?.ht)} HT · partenaire {euro(d.partner?.amount)}{d.commissionPaidAt ? ' (payée)' : ''}</span>
          </li>
        ))}
      </ul>
      {selectedRequests.length ? (
        <div className="space-y-2">
          <p className="text-sm font-bold text-slate-800">
            Devis complémentaires SARANGE · {euro(requestTotals.ht)} HT · commissions {euro(requestTotals.partner)}
          </p>
          <ul className="divide-y divide-slate-100 rounded-2xl bg-white shadow-sm">
            {selectedRequests.map((r) => (
              <li key={r.requestId} className="flex flex-wrap justify-between gap-2 p-3 text-sm">
                <span>{formatDate(r.signedAt)} · {r.linkedQuoteNumber} · {r.clientName} · {r.product}</span>
                <span className="font-semibold">{euro(r.commission?.baseHt)} HT · partenaire {euro(r.commission?.amount)}{r.commissionPaidAt ? ' (payée)' : ''}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function Hypotheses({ model, onPublish, busy }) {
  const active = model?.active;
  const [form, setForm] = useState(() => ({
    effectiveFrom: model?.today || '',
    hypotheses: Object.fromEntries(
      HYPOTHESIS_FIELDS.map(({ key, unit }) => [key, unit === '%' ? toPercentInput(active?.hypotheses?.[key]) : String(active?.hypotheses?.[key] ?? '')])
    ),
    shares: Object.fromEntries((active?.internalShares || []).map((share) => [share.id, toPercentInput(share.rate)])),
  }));
  if (!active) return <p className="rounded-2xl bg-white p-6 text-sm text-slate-500 shadow-sm">Aucun modèle publié.</p>;

  const submit = () => {
    const hypotheses = Object.fromEntries(
      HYPOTHESIS_FIELDS.map(({ key, unit }) => [key, unit === '%' ? fromPercentInput(form.hypotheses[key]) : num(form.hypotheses[key])])
    );
    const internalShares = (active.internalShares || []).map((share) => ({ id: share.id, rate: fromPercentInput(form.shares[share.id]) }));
    onPublish({ effectiveFrom: form.effectiveFrom, hypotheses, internalShares });
  };

  return (
    <div className="space-y-4">
      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <p className="text-sm text-slate-600">
          En vigueur : version <strong>{active.version}</strong>, depuis le {active.effectiveFrom || '—'}
          {active.publishedBy ? ` (publiée par ${active.publishedBy})` : ''}. Les devis déjà enregistrés gardent leur calcul ; une nouvelle
          version s&apos;applique aux calculs faits à partir de sa date d&apos;effet.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {HYPOTHESIS_FIELDS.map(({ key, label, unit }) => (
            <label key={key} className="text-sm text-slate-700">
              {label} ({unit})
              <input className={inputClass} type="number" inputMode="decimal" step="0.01" value={form.hypotheses[key]}
                onChange={(event) => setForm((current) => ({ ...current, hypotheses: { ...current.hypotheses, [key]: event.target.value } }))} />
            </label>
          ))}
          {(active.internalShares || []).map((share) => (
            <label key={share.id} className="text-sm text-slate-700">
              {share.label} (% du CA HT éligible)
              <input className={inputClass} type="number" inputMode="decimal" step="0.01" value={form.shares[share.id]}
                onChange={(event) => setForm((current) => ({ ...current, shares: { ...current.shares, [share.id]: event.target.value } }))} />
            </label>
          ))}
          <label className="text-sm text-slate-700">
            Date d&apos;effet
            <input className={inputClass} type="date" value={form.effectiveFrom}
              onChange={(event) => setForm((current) => ({ ...current, effectiveFrom: event.target.value }))} />
          </label>
        </div>
        <p className="mt-3 text-xs text-slate-500">Les coûts matière par taille et les coûts des accessoires restent ceux du dernier classeur publié.</p>
        <button type="button" onClick={submit} disabled={busy}
          className="mt-3 inline-flex items-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">
          {busy ? <Loader2 size={14} className="animate-spin" /> : null} Publier une nouvelle version
        </button>
      </section>
      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="mb-2 text-sm font-bold text-slate-900">Versions</h3>
        <ul className="divide-y divide-slate-100 text-sm">
          {(model.versions || []).map((version) => (
            <li key={version.version} className="flex flex-wrap justify-between gap-2 py-2">
              <span>
                <strong>{version.version}</strong> · effet le {version.effectiveFrom || '—'}
                {version.source ? <span className="text-slate-500"> · {version.source}</span> : null}
              </span>
              <span className={version.active ? 'font-bold text-emerald-700' : version.scheduled ? 'font-semibold text-sky-700' : 'text-slate-400'}>
                {version.active ? 'en vigueur' : version.scheduled ? 'programmée' : 'remplacée'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default function PartnerAdmin() {
  const { user, initializing, isConfigured, access, signOut } = useFirebaseAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [tab, setTab] = useState('dossiers');
  const [filter, setFilter] = useState('all');
  const [busyKey, setBusyKey] = useState('');
  const isAdmin = Boolean(user) && access?.isAdmin === true;

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      setData(await partnerFetch(user, '/api/partner/admin'));
      setError('');
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);

  const post = async (key, body, successMessage) => {
    setBusyKey(key);
    setMessage('');
    setError('');
    try {
      const result = await partnerFetch(user, '/api/partner/admin', { method: 'POST', body });
      setMessage(typeof successMessage === 'function' ? successMessage(result) : successMessage);
      await load();
    } catch (actionError) {
      setError(actionError.message);
    } finally {
      setBusyKey('');
    }
  };

  const dossiers = useMemo(() => data?.dossiers || [], [data]);
  const shown = dossiers.filter((dossier) =>
    filter === 'all'
      ? true
      : filter === 'signed'
        ? dossier.status === 'signed'
        : filter === 'colors'
          ? dossier.specialColors?.some((color) => color.pending)
          : ['sent', 'viewed'].includes(dossier.status)
  );
  const pendingColors = dossiers.filter((dossier) => dossier.specialColors?.some((color) => color.pending)).length;
  const requests = useMemo(() => data?.requests || [], [data]);
  const newRequests = requests.filter((request) => request.status === 'new').length;

  if (initializing) return null;

  let content;
  if (isConfigured && !user) {
    content = (
      <div className="mx-auto mt-10 max-w-xl">
        <FirebaseAuthCard title="Administration partenaires" subtitle="Réservé aux administrateurs de SARANGE." />
      </div>
    );
  } else if (!isAdmin) {
    content = <p className="mx-auto mt-10 max-w-xl rounded-2xl bg-white p-6 text-slate-700 shadow-sm">Réservé aux administrateurs de SARANGE.</p>;
  } else {
    content = (
      <div className="mx-auto max-w-5xl space-y-4 p-4 md:p-6">
        <div className="flex flex-wrap items-center gap-2">
          {[['dossiers', 'Dossiers'], ['demandes', `Demandes${newRequests ? ` (${newRequests} nouvelle${newRequests > 1 ? 's' : ''})` : ''}`],
            ['releves', 'Relevés mensuels'], ['hypotheses', 'Hypothèses']].map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)}
              className={`rounded-lg px-3 py-2 text-sm font-semibold ${tab === id ? 'bg-[#0F172A] text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>
              {label}
            </button>
          ))}
          <button type="button" onClick={() => void load()} className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white" title="Actualiser">
            {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
          </button>
        </div>
        {error ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
        {message ? <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p> : null}

        {!data ? null : tab === 'dossiers' ? (
          <>
            <div className="flex flex-wrap gap-2 text-sm">
              {[['all', 'Tous'], ['pending', 'En attente de signature'], ['signed', 'Signés'], ['colors', `Teintes à chiffrer (${pendingColors})`]].map(([id, label]) => (
                <button key={id} type="button" onClick={() => setFilter(id)}
                  className={`rounded-full px-3 py-1 font-semibold ${filter === id ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200'}`}>
                  {label}
                </button>
              ))}
            </div>
            {shown.length === 0 ? <p className="rounded-2xl bg-white p-6 text-sm text-slate-500 shadow-sm">Aucun dossier.</p> : null}
            <ul className="space-y-3">
              {shown.map((dossier) => (
                <DossierCard key={dossier.quoteId} user={user} dossier={dossier} busyKey={busyKey}
                  onFollowUp={(target, step, done) =>
                    void post(`follow:${target.quoteId}`, { action: 'follow-up', quoteId: target.quoteId, step, done },
                      done ? 'Étape de suivi enregistrée : le partenaire la voit.' : 'Étape de suivi retirée.')}
                  onSpecialPrice={(target, color, value) =>
                    void post(`${target.quoteId}:${color.voletId}`,
                      { action: 'special-price', quoteId: target.quoteId, voletId: color.voletId, publicTtc: num(value) || 0 },
                      (result) => `Prix enregistré : devis ${result.quoteNumber} recalculé${result.canSend ? ', le partenaire peut l’envoyer' : ''}.`)}
                  onTogglePaid={(target, paid) =>
                    void post(`paid:${target.quoteId}`, { action: 'commission-paid', quoteId: target.quoteId, paid },
                      paid ? 'Commission marquée payée.' : 'Commission marquée non payée.')}
                />
              ))}
            </ul>
          </>
        ) : tab === 'demandes' ? (
          requests.length ? (
            <ul className="space-y-3">
              {requests.map((request) => (
                <RequestAdminCard key={`${request.requestId}:${request.updatedAt || ''}`} user={user} request={request}
                  busy={busyKey === `request:${request.requestId}`}
                  onSave={(target, changes) =>
                    void post(`request:${target.requestId}`, { action: 'request-update', requestId: target.requestId, changes }, 'Demande enregistrée.')}
                />
              ))}
            </ul>
          ) : (
            <p className="rounded-2xl bg-white p-6 text-sm text-slate-500 shadow-sm">Aucune demande de devis complémentaire.</p>
          )
        ) : tab === 'releves' ? (
          <Statements dossiers={dossiers} requests={requests} />
        ) : (
          <Hypotheses key={data.model?.active?.version || 'none'} model={data.model} busy={busyKey === 'hypotheses'}
            onPublish={(body) => {
              if (!window.confirm(`Publier ces hypothèses avec effet le ${body.effectiveFrom} ?`)) return;
              void post('hypotheses', { action: 'publish-hypotheses', ...body }, `Nouvelle version publiée (effet le ${body.effectiveFrom}).`);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0F172A] text-emerald-300"><ShieldCheck size={18} /></span>
          <div>
            <p className="text-sm font-black tracking-wide text-slate-900">SARANGE</p>
            <p className="text-xs text-slate-500">Partenaires · gains et relevés (confidentiel)</p>
          </div>
        </div>
        {user ? (
          <button type="button" onClick={() => void signOut()} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600">
            <LogOut size={14} /> Déconnexion
          </button>
        ) : null}
      </header>
      {content}
    </div>
  );
}
