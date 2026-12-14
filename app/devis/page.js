'use client';

import { financesQuoteUrl } from '@/lib/finances-link.mjs';
import Link from 'next/link';
import { useDeferredValue, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import { buildClientSearchText, getClientDisplayName, getClientFullLocation } from '@/lib/client-cloud';
import { formatPhoneNumber } from '@/lib/phone.mjs';
import { buildSearchIndex, matchesSearchIndex } from '@/lib/search.mjs';
import useSessionSearch from '@/components/useSessionSearch';
import { subscribeToUserClients } from '@/lib/firebase/clients';
import {
  moveQuoteToTrash,
  permanentlyDeleteTrashedQuote,
  duplicateQuote,
  restoreQuoteFromTrash,
  setQuoteFollowUpExclusion,
  subscribeToTrashedQuotes,
  subscribeToUserQuotes,
} from '@/lib/firebase/quotes';
import { buildQuotePdfDocument, generateMultiVariantQuotePDF, generateQuotePDF } from '@/lib/pdf-generator';
import { formatQuoteUpdatedAt, getQuoteVariants } from '@/lib/quote-cloud';
import { getMonoSendContent } from '@/lib/signed-variant.mjs';
import {
  describeQuoteSendFailure,
  readJsonResponse,
  uploadQuoteDeliveryFile,
  uploadQuoteDeliveryPdf,
} from '@/lib/quote-delivery-upload';
import { isKnownClientType } from '@/lib/client-type.mjs';
import { loadCompanyInsurance } from '@/lib/insurance-settings';
import {
  buildSignatureDocumentHref,
  buildSignaturePageHref,
  canQuoteBeSent,
  getQuoteDisplayStatus,
  getQuoteSignatureReminderMeta,
  getQuoteSignatureStatusMeta,
  getQuoteSignatureWorkflow,
  isQuoteSigned,
  quoteNeedsResend,
} from '@/lib/quote-signature';
import {
  capitalizeLabel,
  getCompletionDocTypeLabel,
  getCompletionDocumentLabel,
  getCompletionReminderMeta,
  getCompletionStatusMeta,
  getCompletionWorkflow,
} from '@/lib/completion-certificate.mjs';
import { quoteIncludesPose } from '@/lib/line-nature.mjs';
import EmailConfirmationModal, { useEmailConfirmation } from '@/components/EmailConfirmationModal';
import CompletionSendModal from '@/components/CompletionSendModal';
import LiftSendModal from '@/components/LiftSendModal';
import QuoteFollowUp from '@/components/QuoteFollowUp';
import {
  buildFollowUpExclusion,
  countQuotesToFollowUp,
  getFollowUpExclusionReason,
} from '@/lib/quote-follow-up.mjs';
import {
  BellRing,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FileCheck2,
  FileDown,
  FolderOpen,
  Link2,
  Lock,
  Loader2,
  LogOut,
  Mail,
  Pencil,
  PenSquare,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from 'lucide-react';

/* ─── Helpers ────────────────────────────────────────────────────────────── */
const currencyFormatter = new Intl.NumberFormat('fr-FR', {
  style: 'currency',
  currency: 'EUR',
});

const STATUS_META = {
  draft:    { label: 'Brouillon', className: 'bg-slate-100 text-slate-600' },
  sent:     { label: 'Envoyé',    className: 'bg-blue-100 text-blue-700' },
  signed:   { label: 'Signé',     className: 'bg-green-100 text-green-700' },
  archived: { label: 'Archivé',   className: 'bg-amber-100 text-amber-700' },
};

Object.assign(STATUS_META, {
  draft: { label: 'Non envoyé', className: 'bg-slate-100 text-slate-600' },
  sent: { label: 'Envoyé', className: 'bg-blue-100 text-blue-700' },
  viewed: { label: 'Consulté', className: 'bg-cyan-100 text-cyan-700' },
  signed: { label: 'Signé', className: 'bg-green-100 text-green-700' },
  refused: { label: 'Refusé', className: 'bg-rose-100 text-rose-700' },
  expired: { label: 'Expiré', className: 'bg-amber-100 text-amber-700' },
  archived: { label: 'Archivé', className: 'bg-orange-100 text-orange-700' },
});

// Cartes rendues par paquets (« Afficher plus ») : une base de plusieurs
// centaines de devis ne construit pas des centaines de cartes d'un coup.
const QUOTES_PAGE_SIZE = 30;
// Au-delà, on explique l'attente (grosse base, connexion lente).
const SLOW_LOADING_DELAY_MS = 8000;

const getTimestampMs = (value) => {
  if (!value) return 0;
  const d =
    typeof value?.toDate === 'function'
      ? value.toDate()
      : value instanceof Date
        ? value
        : new Date(value);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
};

const matchesPeriodFilter = (quote, periodFilter) => {
  if (periodFilter === 'all') return true;
  const daysMap = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 };
  const days = daysMap[periodFilter];
  if (!days) return true;
  return getTimestampMs(quote.updatedAt) >= Date.now() - days * 86_400_000;
};

const getQuoteClientId = (quote) =>
  quote.clientId || quote.payload?.clientData?.savedClientId || '';

// Index de recherche d'un devis : tout ce qui s'affiche ou s'y rattache
// (client et coordonnées, chantier, SIRET/TVA, n° de devis, référence, statut,
// produits, repères, variantes, montants). Règles de comparaison : lib/search.mjs.
const getQuoteSearchIndex = (quote, statusLabel) => {
  const payload = quote.payload || {};
  const cartItems = Array.isArray(payload.cartItems) ? payload.cartItems : [];
  return buildSearchIndex(
    quote.title,
    quote.clientName,
    quote.clientEmail,
    quote.clientPhone,
    quote.clientCity,
    quote.referenceDevis,
    getQuoteNumber(quote),
    statusLabel,
    quote.searchText,
    buildClientSearchText(payload.clientData),
    cartItems.map((item) => [item.productLabel, item.sheetName, item.customLabel, item.repere]),
    (Array.isArray(payload.variants) ? payload.variants : []).map((variant) => variant?.name),
    Number.isFinite(quote.totalTTC) ? Math.round(quote.totalTTC) : null,
    Number.isFinite(quote.totalHT) ? Math.round(quote.totalHT) : null,
    quote.leadImport ? 'site' : null
  );
};

// Numéro figé sur le devis (racine) ; repli sur le workflow de signature.
const getQuoteNumber = (quote) =>
  quote?.quoteNumber || getQuoteSignatureWorkflow(quote).quoteNumber || '';

// Copie dans le presse-papiers, avec repli pour les navigateurs sans API
// Clipboard (contexte non sécurisé, anciens WebView).
const copyTextToClipboard = async (value) => {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Repli ci-dessous.
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
};

const getQuoteProductPreview = (quote) => {
  const labels = (quote.payload?.cartItems || [])
    .map((item) => item.productLabel)
    .filter(Boolean);
  if (!labels.length) return 'Aucun article.';
  return labels.length <= 2
    ? labels.join(' / ')
    : `${labels.slice(0, 2).join(' / ')} +${labels.length - 2}`;
};

const getQuotePdfOptions = (quote) => {
  const workflow = getQuoteSignatureWorkflow(quote);

  return {
    // Le numéro figé sur le devis (racine) fait FOI ; le workflow n'est qu'un repli
    // historique (il peut rester sur l'ancien numéro après une modification).
    quoteNumber: quote.quoteNumber || workflow.quoteNumber || undefined,
    issueDate: quote.quoteIssuedAt || workflow.issueDate || undefined,
    // Référence de devis (niveau devis depuis sa migration hors fiche client) : sans
    // ce passage, le PDF téléchargé/envoyé depuis « Mes devis » n'affichait plus la réf.
    reference:
      quote.referenceDevis ||
      quote.payload?.reference ||
      quote.payload?.clientData?.referenceDevis ||
      undefined,
    // Réouverture d'un devis finalisé/signé : les CGV et conditions de
    // règlement rendues sont celles FIGÉES avec le devis, pas les templates
    // courants (les anciens devis ne changent jamais).
    cgvSnapshot: quote.payload?.cgvSnapshot || undefined,
    // Attestation décennale des paramètres société (repli si pas de snapshot).
    insurance: loadCompanyInsurance(),
  };
};

// Type de client explicitement choisi ? Les anciens devis sans clientType
// affichent « Type de client à confirmer » et restent bloqués (sauf re-rendu
// fidèle d'un devis déjà figé par son snapshot CGV).
const quoteHasKnownClientType = (quote) =>
  isKnownClientType(quote?.payload?.clientData?.clientType);

const sortQuotes = (quotes, sortBy) =>
  [...quotes].sort((l, r) => {
    if (sortBy === 'updated-asc')  return getTimestampMs(l.updatedAt) - getTimestampMs(r.updatedAt);
    if (sortBy === 'total-desc')   return (r.totalTTC || 0) - (l.totalTTC || 0);
    if (sortBy === 'total-asc')    return (l.totalTTC || 0) - (r.totalTTC || 0);
    if (sortBy === 'client-asc')   return (l.clientName || '').localeCompare(r.clientName || '', 'fr');
    return getTimestampMs(r.updatedAt) - getTimestampMs(l.updatedAt);
  });

const canQuoteReceiveReminder = (quote) => {
  const workflow = getQuoteSignatureWorkflow(quote);
  const status = getQuoteDisplayStatus(quote);

  return (
    Boolean(workflow.sessionId) &&
    workflow.deliveryMode === 'signature' &&
    !['signed', 'refused', 'archived'].includes(status)
  );
};

/* ─── FiltersSheet — bottom sheet mobile ──────────────────────────────────── */
function FiltersSheet({
  isOpen, onClose,
  statusFilter, setStatusFilter,
  sourceFilter, setSourceFilter,
  clientFilter, setClientFilter,
  periodFilter, setPeriodFilter,
  sortBy, setSortBy,
  clients,
  onReset, hasActive,
}) {
  const selectClass =
    'w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none transition-all focus:border-orange-500 focus:ring-2 focus:ring-orange-200 appearance-none';

  return (
    <>
      {/* Backdrop */}
      <div
        className={`fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-sm transition-opacity duration-300 ${
          isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Bottom sheet */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Filtres de recherche"
        className={`fixed bottom-0 left-0 right-0 z-50 flex flex-col rounded-t-3xl bg-white shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]
          ${isOpen ? 'translate-y-0' : 'translate-y-full'}`}
      >
        {/* Handle */}
        <div className="flex justify-center pt-3 pb-1">
          <div className="h-1 w-10 rounded-full bg-slate-200" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal size={16} className="text-orange-500" />
            <h3 className="font-bold text-slate-900">Filtres</h3>
          </div>
          <div className="flex items-center gap-2">
            {hasActive && (
              <button
                type="button"
                onClick={onReset}
                className="rounded-lg px-3 py-1.5 text-xs font-semibold text-orange-600 hover:bg-orange-50"
              >
                Réinitialiser
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 text-slate-500"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Options */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Statut</span>
            <div className="relative">
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={selectClass}>
                <option value="all">Tous</option>
                <option value="draft">Brouillons</option>
                <option value="sent">Envoyés</option>
                <option value="signed">Signés</option>
                <option value="archived">Archivés</option>
                <option value="viewed">Consultés</option>
                <option value="refused">Refusés</option>
                <option value="expired">Expirés</option>
              </select>
              <ChevronDown size={16} className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Source</span>
            <div className="relative">
              <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} className={selectClass}>
                <option value="all">Toutes</option>
                <option value="site">Demandes du site</option>
                <option value="bureau">Saisis au bureau</option>
              </select>
              <ChevronDown size={16} className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Client</span>
            <div className="relative">
              <select value={clientFilter} onChange={(e) => setClientFilter(e.target.value)} className={selectClass}>
                <option value="all">Tous les clients</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>{c.displayName}</option>
                ))}
              </select>
              <ChevronDown size={16} className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Période</span>
            <div className="relative">
              <select value={periodFilter} onChange={(e) => setPeriodFilter(e.target.value)} className={selectClass}>
                <option value="all">Toutes dates</option>
                <option value="7d">7 derniers jours</option>
                <option value="30d">30 derniers jours</option>
                <option value="90d">90 derniers jours</option>
                <option value="365d">12 derniers mois</option>
              </select>
              <ChevronDown size={16} className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Trier par</span>
            <div className="relative">
              <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className={selectClass}>
                <option value="updated-desc">Plus récents</option>
                <option value="updated-asc">Plus anciens</option>
                <option value="total-desc">Montant décroissant</option>
                <option value="total-asc">Montant croissant</option>
                <option value="client-asc">Client A à Z</option>
              </select>
              <ChevronDown size={16} className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>
          </label>
        </div>

        {/* Footer */}
        <div className="border-t border-slate-100 px-5 py-4" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-xl bg-orange-500 py-3.5 text-sm font-bold text-white transition-colors hover:bg-orange-600"
          >
            Appliquer
          </button>
        </div>
      </div>
    </>
  );
}

/* ─── QuoteCard ──────────────────────────────────────────────────────────── */
function QuoteCard({
  quote,
  isWorking,
  workingKind,
  onDelete,
  onDuplicate,
  onDownloadPdf,
  onSendQuote,
  onSendForSignature,
  onSendReminder,
  onOpenSignedQuote,
  onCopySignatureLink,
  onGenerateCompletion,
  onSendCompletionReminder,
  onSendCompletionEmail,
  onSendReservesLift,
}) {
  const workflow = getQuoteSignatureWorkflow(quote);
  const displayStatus = getQuoteDisplayStatus(quote);
  const isSigned = isQuoteSigned(quote);
  const statusMeta =
    getQuoteSignatureStatusMeta(displayStatus) ||
    STATUS_META[displayStatus] ||
    STATUS_META.draft;
  const completionWorkflow = getCompletionWorkflow(quote);
  const completionStatusMeta = completionWorkflow.status ? getCompletionStatusMeta(completionWorkflow.status) : null;
  // « Bon de fin de chantier » avec pose ; « bon de livraison » (puis le type
  // réellement choisi à l'envoi) en fourniture seule.
  const completionLabel = getCompletionDocumentLabel({
    docType: completionWorkflow.docType,
    withPose: quoteIncludesPose(quote),
  });
  const hasClientEmail = Boolean(quote.clientEmail || quote.payload?.clientData?.email);
  const canSend = canQuoteBeSent(quote) && hasClientEmail;
  const canOpenSignedQuote = Boolean(workflow.sessionId && workflow.signedPdfAvailable);
  const canSendReminder = canQuoteReceiveReminder(quote);
  const needsResend = quoteNeedsResend(quote);
  const lastReminderMeta = getQuoteSignatureReminderMeta(workflow.lastReminderLevel);
  // Lien de signature partageable (WhatsApp, SMS…) : il existe dès l'envoi
  // pour signature, et reste valable tant que le devis n'a pas changé.
  const canCopySignatureLink =
    Boolean(workflow.sessionId) &&
    workflow.deliveryMode === 'signature' &&
    !needsResend &&
    !['expired', 'refused', 'archived'].includes(displayStatus);
  const [signatureLinkCopied, setSignatureLinkCopied] = useState(false);
  useEffect(() => {
    if (!signatureLinkCopied) return undefined;
    const timeoutId = setTimeout(() => setSignatureLinkCopied(false), 2500);
    return () => clearTimeout(timeoutId);
  }, [signatureLinkCopied]);
  const quoteClient =
    quote.clientName ||
    getClientDisplayName(quote.payload?.clientData) ||
    'Client à définir';
  const quoteLocation =
    quote.clientCity ||
    getClientFullLocation(quote.payload?.clientData) ||
    '—';
  const quoteContact =
    quote.clientEmail ||
    formatPhoneNumber(quote.clientPhone || quote.payload?.clientData?.telephone) ||
    '—';

  return (
    <div className="group overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition-shadow hover:shadow-md">
      {/* Accent bar */}
      <div className="h-1 w-full bg-gradient-to-r from-orange-400 to-amber-300" />

      <div className="p-4 sm:p-5">
        {/* Title row */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate text-base font-bold text-slate-900">
                {quote.title || 'Devis sans titre'}
              </h3>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusMeta.className}`}>
                {statusMeta.label}
              </span>
              {quote.leadImport && (
                <span
                  className="shrink-0 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-bold text-sky-700"
                  title={`Brouillon créé depuis le configurateur du site${quote.leadImport.photoCount ? ` · ${quote.leadImport.photoCount} photo(s) à récupérer` : ''}`}
                >
                  Demande du site
                </span>
              )}
              {Number(quote.variantCount) > 1 && (
                <span className="shrink-0 rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-bold text-orange-700">
                  {quote.variantCount} variantes
                </span>
              )}
              {completionStatusMeta && (
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${completionStatusMeta.className}`}>
                  {completionStatusMeta.label}
                </span>
              )}
            </div>
            {quote.referenceDevis && (
              <span className="mt-0.5 inline-block text-[11px] font-semibold text-orange-600">
                Réf {quote.referenceDevis}
              </span>
            )}
            <p className="mt-1 line-clamp-1 text-xs text-slate-400">
              {getQuoteProductPreview(quote)}
            </p>
            {needsResend && (
              <p className="mt-2 text-[11px] font-semibold text-amber-600">
                Ce devis a été modifié. Un nouvel envoi est nécessaire.
              </p>
            )}
            {workflow.sentAt && !needsResend && (
              <p className="mt-2 text-[11px] text-slate-500">
                Dernier suivi : {formatQuoteUpdatedAt(workflow.signedAt || workflow.viewedAt || workflow.sentAt)}
              </p>
            )}
          </div>

          {/* Total TTC — prominent (variante retenue si le devis est signé) */}
          <div className="shrink-0 text-right">
            <p className="text-base font-black text-slate-900">
              {currencyFormatter.format(
                (workflow?.selectedVariantTotalTTC != null
                  ? workflow.selectedVariantTotalTTC
                  : quote.totalTTC) || 0
              )}
            </p>
            <p className="text-[11px] text-slate-400">
              HT {currencyFormatter.format(quote.totalHT || 0)}
            </p>
          </div>
        </div>

        {/* Info chips — 2×2 grid on mobile */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-slate-50 p-2.5">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Client</p>
            <p className="mt-0.5 truncate text-xs font-semibold text-slate-700">{quoteClient}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-2.5">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Ville</p>
            <p className="mt-0.5 truncate text-xs font-semibold text-slate-700">{quoteLocation}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-2.5">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Contact</p>
            <p className="mt-0.5 truncate text-xs font-semibold text-slate-700">{quoteContact}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-2.5">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Mis à jour</p>
            <p className="mt-0.5 truncate text-xs font-semibold text-slate-700">
              {formatQuoteUpdatedAt(quote.updatedAt)}
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onSendQuote(quote)}
            disabled={isWorking || !canSend}
            className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-orange-300 hover:text-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
            title={hasClientEmail ? 'Envoyer le devis par email' : 'Ajoutez un email client pour envoyer ce devis'}
          >
            {workingKind === 'email' ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />}
            {workingKind === 'email' ? 'Envoi…' : 'Envoyer le devis'}
          </button>
          <button
            type="button"
            onClick={() => onSendForSignature(quote)}
            disabled={isWorking || !canSend}
            className="inline-flex items-center gap-2 rounded-full border border-orange-200 bg-orange-50 px-3 py-2 text-xs font-semibold text-orange-700 transition-colors hover:bg-orange-100 disabled:cursor-not-allowed disabled:opacity-50"
            title={hasClientEmail ? 'Envoyer le devis pour signature' : 'Ajoutez un email client pour envoyer ce devis'}
          >
            {workingKind === 'signature' ? <Loader2 size={14} className="animate-spin" /> : <PenSquare size={14} />}
            {workingKind === 'signature' ? 'Envoi…' : 'Envoyer pour signature'}
          </button>
          {canOpenSignedQuote && (
            <button
              type="button"
              onClick={() => onOpenSignedQuote(quote)}
              disabled={isWorking}
              className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ExternalLink size={14} />
              Ouvrir le devis signé
            </button>
          )}
          {isSigned && getQuoteNumber(quote) && (
            <a
              href={financesQuoteUrl(getQuoteNumber(quote))}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-orange-300 hover:text-orange-700"
              title="Bon de commande, acomptes et facture de ce devis dans SARANGE Finances"
            >
              <ExternalLink size={14} />
              Voir dans Finances
            </a>
          )}
          {!completionWorkflow.sessionId && (
            <button
              type="button"
              onClick={() => onGenerateCompletion(quote)}
              disabled={isWorking}
              className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-orange-300 hover:text-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
              title={`Générer le ${completionLabel}`}
            >
              <FileCheck2 size={14} />
              {capitalizeLabel(completionLabel)}
            </button>
          )}
          {['received_no_reserves', 'received_with_reserves', 'reserves_lifted'].includes(completionWorkflow.status) &&
            completionWorkflow.sessionId && (
              <a
                href={`/api/completion-certificates/${encodeURIComponent(completionWorkflow.sessionId)}/document`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100"
              >
                <ExternalLink size={14} />
                Ouvrir le bon signé
              </a>
            )}
          {completionWorkflow.status === 'received_with_reserves' && !completionWorkflow.liftSessionId && (
            <button
              type="button"
              onClick={() => onSendReservesLift(quote)}
              disabled={isWorking}
              className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
              title="Envoyer le PV de levée des réserves au client (après correction)"
            >
              {workingKind === 'lift' ? <Loader2 size={14} className="animate-spin" /> : <FileCheck2 size={14} />}
              Lever les réserves
            </button>
          )}
        </div>

        {/* Une levée précédente a été refusée par le client : le cycle est
            reparti à zéro, le bouton « Lever les réserves » est de nouveau
            disponible ci-dessus. */}
        {completionWorkflow.status === 'received_with_reserves' && completionWorkflow.lastLiftRefusal && (
          <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
            <span className="font-bold">Levée refusée par le client</span>
            {completionWorkflow.lastLiftRefusal.at
              ? ` le ${formatQuoteUpdatedAt(completionWorkflow.lastLiftRefusal.at)}`
              : ''}
            {completionWorkflow.lastLiftRefusal.reason
              ? ` : « ${completionWorkflow.lastLiftRefusal.reason} »`
              : ''}
            . Corrigez les points signalés puis renvoyez un PV de levée.
          </div>
        )}

        {/* Relances du bon de fin de chantier non signé (même cadence que le devis). */}
        {['sent', 'viewed'].includes(completionWorkflow.status) && completionWorkflow.sessionId && (
          <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BellRing size={14} className="text-orange-500" />
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                  Relances {completionLabel}
                </p>
              </div>
              {completionWorkflow.lastReminderAt && getCompletionReminderMeta(completionWorkflow.lastReminderLevel) && (
                <p className="text-[11px] text-slate-500">
                  Derniere : {getCompletionReminderMeta(completionWorkflow.lastReminderLevel).shortLabel} le{' '}
                  {formatQuoteUpdatedAt(completionWorkflow.lastReminderAt)}
                </p>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {/* Bon créé par « Créer le lien et le copier » (ou mail perdu) :
                  envoi du mail initial avec le MÊME lien, sans recréer le bon. */}
              <button
                type="button"
                onClick={() => onSendCompletionEmail(quote)}
                disabled={isWorking}
                title={`Envoyer au client le mail du ${completionLabel}, avec le même lien de signature`}
                className="inline-flex items-center gap-1.5 rounded-full border border-orange-200 bg-orange-50 px-3 py-1.5 text-[11px] font-semibold text-orange-700 transition-colors hover:bg-orange-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {workingKind === 'completion-email' ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Mail size={12} />
                )}
                {completionWorkflow.deliveryMode === 'link' ? 'Envoyer par e-mail' : 'Renvoyer le mail'}
              </button>
              {[1, 2, 3].map((level) => {
                const meta = getCompletionReminderMeta(level);
                return (
                  <button
                    key={level}
                    type="button"
                    onClick={() => onSendCompletionReminder(quote, level)}
                    disabled={isWorking}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-600 transition-colors hover:border-orange-300 hover:text-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {workingKind === `completion-reminder-${level}` ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : null}
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {canSendReminder && (
          <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BellRing size={14} className="text-orange-500" />
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                  Relances manuelles
                </p>
              </div>
              {workflow.lastReminderAt && lastReminderMeta && (
                <p className="text-[11px] text-slate-500">
                  Derniere : {lastReminderMeta.shortLabel} le{' '}
                  {formatQuoteUpdatedAt(workflow.lastReminderAt)}
                </p>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {[1, 2, 3].map((level) => {
                const reminderMeta = getQuoteSignatureReminderMeta(level);
                return (
                  <button
                    key={level}
                    type="button"
                    onClick={() => onSendReminder(quote, level)}
                    disabled={isWorking}
                    title={reminderMeta?.label || 'Relance'}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-600 transition-colors hover:border-orange-300 hover:text-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {workingKind === `reminder-${level}` ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <BellRing size={12} />
                    )}
                    {reminderMeta?.shortLabel || `J+${level}`}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Action row */}
        <div className="mt-3 flex items-center justify-between gap-2">
          {/* Modifier — primary action. Un devis signé est verrouillé : la
              seule façon de le faire évoluer est d'en créer une copie. */}
          {isSigned ? (
            <button
              type="button"
              disabled
              title="Devis signé : il ne peut plus être modifié"
              className="flex flex-1 cursor-not-allowed items-center justify-center gap-2 rounded-xl bg-slate-100 px-4 py-2.5 text-sm font-bold text-slate-400"
            >
              <Lock size={15} />
              <span>Modifier</span>
            </button>
          ) : (
            <Link
              href={`/?quote=${quote.id}`}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-orange-500 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-orange-600"
            >
              <Pencil size={15} />
              <span>Modifier</span>
            </Link>
          )}

          {/* Secondary icon actions */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              title={
                canCopySignatureLink
                  ? 'Copier le lien de signature (WhatsApp, SMS…)'
                  : 'Envoyez d’abord le devis pour signature pour obtenir son lien'
              }
              onClick={async () => {
                if (await onCopySignatureLink(quote)) setSignatureLinkCopied(true);
              }}
              disabled={isWorking || !canCopySignatureLink}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 transition-colors hover:border-orange-300 hover:text-orange-600 disabled:opacity-50"
            >
              {signatureLinkCopied ? (
                <Check size={15} className="text-emerald-600" />
              ) : (
                <Link2 size={15} />
              )}
            </button>
            <button
              type="button"
              title="Télécharger PDF"
              onClick={() => onDownloadPdf(quote)}
              disabled={isWorking}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 transition-colors hover:border-orange-300 hover:text-orange-600 disabled:opacity-50"
            >
              {workingKind === 'pdf' ? <Loader2 size={15} className="animate-spin" /> : <FileDown size={15} />}
            </button>
            <button
              type="button"
              title={isSigned ? 'Dupliquer pour modifier' : 'Dupliquer'}
              onClick={() => onDuplicate(quote, { openCopy: isSigned })}
              disabled={isWorking}
              className={`flex h-10 w-10 items-center justify-center rounded-xl border transition-colors disabled:opacity-50 ${
                isSigned
                  ? 'border-orange-300 bg-orange-50 text-orange-600 ring-2 ring-orange-200 hover:bg-orange-100'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              {isSigned && isWorking && !workingKind ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <Copy size={15} />
              )}
            </button>
            <button
              type="button"
              title="Supprimer"
              onClick={() => onDelete(quote.id)}
              disabled={isWorking}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-red-100 bg-red-50 text-red-500 transition-colors hover:bg-red-100 disabled:opacity-50"
            >
              <Trash2 size={15} />
            </button>
          </div>
        </div>

        {/* Devis signé : bulle qui pointe vers l'icône Dupliquer (3e icône depuis
            la droite : 40 px + 4 px d'écart + moitié de 40 px = 64 px). */}
        {isSigned && (
          <div className="relative mt-2 flex justify-end">
            <p className="flex items-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-orange-700">
              <Lock size={11} className="shrink-0" />
              Devis signé : dupliquez-le pour le modifier
            </p>
            <span className="absolute -top-1 right-[60px] z-10 h-2 w-2 rotate-45 border-l border-t border-orange-200 bg-orange-50" />
          </div>
        )}
      </div>
    </div>
  );
}

// Fonction séparée (et non un calcul direct dans le composant) : la règle
// react-hooks/purity interdit d'appeler Date.now() directement au fil du
// rendu d'un composant (même convention que getQuoteValidity dans
// QuoteSignaturePage.jsx).
const getTrashDaysRemaining = (expiresAt) =>
  Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86_400_000));

/* ─── TrashQuoteCard ─────────────────────────────────────────────────────── */
function TrashQuoteCard({ quote, isWorking, onRestore, onDeletePermanently }) {
  const quoteClient =
    quote.clientName ||
    getClientDisplayName(quote.payload?.clientData) ||
    'Client à définir';
  const daysLeft = getTrashDaysRemaining(quote.expiresAt);

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="h-1 w-full bg-slate-300" />
      <div className="p-4 sm:p-5">
        <h3 className="truncate text-base font-bold text-slate-900">
          {quote.title || 'Devis sans titre'}
        </h3>
        <p className="mt-1 truncate text-xs text-slate-500">{quoteClient}</p>
        <p className="mt-2 text-base font-black text-slate-900">
          {currencyFormatter.format(quote.totalTTC || 0)}
        </p>
        <p className="mt-3 text-[11px] text-slate-400">
          Supprimé le {formatQuoteUpdatedAt(quote.deletedAt)}
        </p>
        <p className="mt-0.5 text-[11px] font-semibold text-amber-600">
          {daysLeft > 0
            ? `Suppression définitive dans ${daysLeft} jour${daysLeft > 1 ? 's' : ''}`
            : 'Suppression définitive imminente'}
        </p>

        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onRestore(quote.id)}
            disabled={isWorking}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm font-bold text-slate-700 transition-colors hover:border-orange-300 hover:text-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isWorking ? <Loader2 size={15} className="animate-spin" /> : <RotateCcw size={15} />}
            Restaurer
          </button>
          <button
            type="button"
            title="Supprimer définitivement"
            onClick={() => onDeletePermanently(quote.id)}
            disabled={isWorking}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-red-100 bg-red-50 text-red-500 transition-colors hover:bg-red-100 disabled:opacity-50"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Page ───────────────────────────────────────────────────────────────── */
export default function SavedQuotesPage() {
  const { user, initializing, isConfigured, signOut } = useFirebaseAuth();
  const router = useRouter();
  const [quotes, setQuotes]           = useState([]);
  const [clients, setClients]         = useState([]);
  const [loadingQuotes, setLoadingQuotes] = useState(true);
  const [loadingClients, setLoadingClients] = useState(true);
  const [trashedQuotes, setTrashedQuotes] = useState([]);
  const [showTrash, setShowTrash]     = useState(false);
  const [actionId, setActionId]       = useState(null);
  const [actionKind, setActionKind]   = useState(null);
  const [actionError, setActionError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [completionQuote, setCompletionQuote] = useState(null);
  const [liftQuote, setLiftQuote] = useState(null);
  // Vérification avant tout envoi d'e-mail au client (aperçu serveur).
  const { confirmation: emailConfirmation, requestEmailConfirmation, confirmEmail, cancelEmail } =
    useEmailConfirmation();
  const [searchTerm, setSearchTerm] = useSessionSearch('sarange.devis.search');
  const [statusFilter, setStatusFilter]   = useState('all');
  const [clientFilter, setClientFilter]   = useState('all');
  const [periodFilter, setPeriodFilter]   = useState('all');
  // Source : 'site' = brouillons créés depuis une demande du configurateur
  // du site (quote.leadImport, cf. lib/lead-quote-service.js).
  const [sourceFilter, setSourceFilter]   = useState('all');
  const [sortBy, setSortBy]           = useState('updated-desc');
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Vue : liste complète, ou suivi des devis envoyés (relances dues, renvois).
  const [viewMode, setViewMode] = useState('list');
  // Fenêtre d'affichage des cartes : repart au premier paquet dès que la
  // recherche, les filtres ou le tri changent (clé comparée au rendu).
  const [visibleWindow, setVisibleWindow] = useState({ key: '', count: QUOTES_PAGE_SIZE });
  const [slowLoading, setSlowLoading] = useState(false);

  const deferredSearch = useDeferredValue(searchTerm);

  useEffect(() => {
    if (!isConfigured || initializing || !user) { setLoadingQuotes(false); return undefined; }
    setLoadingQuotes(true);
    return subscribeToUserQuotes({
      userId: user.uid,
      onNext: (q, meta) => {
        // Cache local encore vide (premier passage sur ce poste) : on attend la
        // réponse du serveur plutôt que d'afficher « aucun devis » un instant.
        if (meta?.fromCache && q.length === 0) return;
        setQuotes(q);
        setLoadingQuotes(false);
      },
      onError: (e) => { setActionError(e.message || 'Impossible de charger vos devis.'); setLoadingQuotes(false); },
    });
  }, [initializing, isConfigured, user]);

  // Chargement initial plus long que prévu : message d'explication.
  useEffect(() => {
    if (!loadingQuotes) return undefined;
    const timer = setTimeout(() => setSlowLoading(true), SLOW_LOADING_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setSlowLoading(false);
    };
  }, [loadingQuotes]);

  useEffect(() => {
    if (!isConfigured || initializing || !user) { setLoadingClients(false); return undefined; }
    setLoadingClients(true);
    return subscribeToUserClients({
      userId: user.uid,
      onNext: (c) => { setClients(c); setLoadingClients(false); },
      onError: (e) => { setActionError(e.message || 'Impossible de charger vos clients.'); setLoadingClients(false); },
    });
  }, [initializing, isConfigured, user]);

  // S'abonner ici (et pas seulement quand la corbeille est ouverte) déclenche
  // la purge silencieuse des devis > 30 jours (subscribeToTrashedQuotes) dès
  // l'ouverture de « Mes devis », et alimente le badge du bouton Corbeille.
  useEffect(() => {
    if (!isConfigured || initializing || !user) { setTrashedQuotes([]); return undefined; }
    return subscribeToTrashedQuotes({
      userId: user.uid,
      onNext: (t) => setTrashedQuotes(t),
      onError: (e) => setActionError(e.message || 'Impossible de charger la corbeille.'),
    });
  }, [initializing, isConfigured, user]);

  // Déplacement réversible vers la corbeille : pas de confirmation bloquante,
  // le devis reste récupérable 30 jours (voir handlePermanentDelete pour la
  // seule action réellement irréversible du flux).
  const handleDelete = async (quoteId) => {
    if (!user) return;
    setActionId(quoteId); setActionError(''); setActionMessage('');
    try {
      await moveQuoteToTrash({ userId: user.uid, quoteId });
      setActionMessage('Devis déplacé vers la corbeille.');
    } catch (e) {
      setActionError(e.message || 'Suppression impossible.');
    } finally { setActionId(null); }
  };

  const handleRestoreQuote = async (quoteId) => {
    if (!user) return;
    setActionId(quoteId); setActionError(''); setActionMessage('');
    try {
      await restoreQuoteFromTrash({ userId: user.uid, quoteId });
      setActionMessage('Devis restauré.');
    } catch (e) {
      setActionError(e.message || 'Restauration impossible.');
    } finally { setActionId(null); }
  };

  const handlePermanentDelete = async (quoteId) => {
    if (!user) return;
    if (!window.confirm('Supprimer définitivement ce devis ? Cette action est irréversible.')) return;
    setActionId(quoteId); setActionError(''); setActionMessage('');
    try {
      await permanentlyDeleteTrashedQuote({ userId: user.uid, quoteId });
      setActionMessage('Devis supprimé définitivement.');
    } catch (e) {
      setActionError(e.message || 'Suppression impossible.');
    } finally { setActionId(null); }
  };

  // `openCopy` : « Dupliquer pour modifier » (devis signé) ouvre directement la
  // copie dans l'éditeur ; l'icône Dupliquer reste sur la liste.
  const handleDuplicate = async (quote, { openCopy = false } = {}) => {
    if (!user) return;
    setActionId(quote.id); setActionError(''); setActionMessage('');
    try {
      const copy = await duplicateQuote({ userId: user.uid, quote });
      if (openCopy && copy?.id) {
        router.push(`/?quote=${copy.id}`);
        return;
      }
      setActionMessage('Copie créée.');
    } catch (e) {
      setActionError(e.message || 'Duplication impossible.');
    } finally { setActionId(null); }
  };

  const handleDownloadPdf = async (quote) => {
    // Sans snapshot figé ET sans type de client choisi, impossible de savoir
    // quelles CGV rendre : la génération est bloquée (comme dans le devis).
    if (!quote.payload?.cgvSnapshot && !quoteHasKnownClientType(quote)) {
      setActionError(
        'Type de client à confirmer : ouvrez ce devis et choisissez Particulier ou Professionnel avant de générer le PDF.'
      );
      return;
    }

    // Devis à options : le contenu des options, jamais les lignes restées à
    // la racine du payload (anciens enregistrements), voir lib/signed-variant.mjs.
    // Aucune option, ou option sans ligne : pas de PDF vide.
    const variants = getQuoteVariants(quote.payload || {});
    const content = getMonoSendContent(quote.payload, variants);
    if (content.blockedMessage) {
      setActionMessage('');
      setActionError(content.blockedMessage);
      return;
    }

    setActionId(quote.id); setActionKind('pdf'); setActionError(''); setActionMessage('');
    try {
      if (content.multiple) {
        await generateMultiVariantQuotePDF(quote.payload?.clientData || null, variants, getQuotePdfOptions(quote));
      } else {
        await generateQuotePDF(
          quote.payload?.clientData || null,
          content.cartItems,
          // TVA à 0 % (autoliquidation) conservée : voir getMonoSendContent.
          content.tvaRate,
          content.quoteSettings,
          getQuotePdfOptions(quote)
        );
      }
    } catch (e) {
      setActionError(e.message || 'Impossible de générer le PDF.');
    } finally { setActionId(null); setActionKind(null); }
  };

  const sendQuoteDelivery = async (quote, deliveryMode) => {
    if (!user) return;
    const recipientEmail = quote.clientEmail || quote.payload?.clientData?.email;

    if (!recipientEmail) {
      setActionError("Ajoutez un email client avant d'envoyer ce devis.");
      return;
    }

    // L'envoi (et donc la signature) est un acte nouveau : il exige un type de
    // client explicitement choisi, même sur un ancien devis.
    if (!quoteHasKnownClientType(quote)) {
      setActionError(
        "Type de client à confirmer : ouvrez ce devis et choisissez Particulier ou Professionnel avant l'envoi."
      );
      return;
    }

    // Devis à options : le PDF part avec le contenu de l'option (jamais les
    // lignes restées à la racine du payload) et l'option est notée pour la
    // facturation. Plusieurs options : PDF comparatif et PDF signable par
    // option, préparés seulement dans le devis ouvert.
    const content = getMonoSendContent(quote.payload, getQuoteVariants(quote.payload || {}));
    // Aucune option, ou option sans ligne : le PDF partirait vide.
    if (content.blockedMessage) {
      setActionMessage('');
      setActionError(content.blockedMessage);
      return;
    }
    if (content.multiple) {
      setActionError(
        "Devis à plusieurs options : ouvrez-le pour l'envoyer, le client choisira son option à la signature."
      );
      return;
    }

    setActionId(quote.id);
    setActionKind(deliveryMode);
    setActionError('');
    setActionMessage('');

    try {
      const pdfDocument = await buildQuotePdfDocument(
        quote.payload?.clientData || null,
        content.cartItems,
        content.tvaRate,
        content.quoteSettings,
        getQuotePdfOptions(quote)
      );
      const idToken = await user.getIdToken();
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      };
      const pdfInfo = {
        filename: pdfDocument.filename,
        quoteNumber: pdfDocument.quoteNumber,
        issueDate: pdfDocument.issueDate,
        totalHT: pdfDocument.totals?.totalHT || 0,
        totalTTC: pdfDocument.totals?.totalTTC || 0,
        quantityWithPose: pdfDocument.totals?.quantityWithPose || 0,
        tvaRate: pdfDocument.tvaRate,
        paymentMilestones: pdfDocument.paymentMilestones || null,
        signatureAnchors: pdfDocument.signatureAnchors,
      };

      // Vérification avant envoi : l'aperçu vient du serveur, avec les mêmes
      // gabarits que l'e-mail réel. Rien ne part sans confirmation.
      const previewResponse = await fetch('/api/quote-signatures/preview', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ kind: 'delivery', quoteId: quote.id, deliveryMode, pdfInfo }),
      });
      const preview = await readJsonResponse(previewResponse);
      if (!previewResponse.ok) {
        throw new Error(preview?.error || "Impossible de préparer l'aperçu du mail.");
      }
      const pdfPreviewUrl = pdfDocument.blob ? URL.createObjectURL(pdfDocument.blob) : '';
      const decision = await requestEmailConfirmation({
        title:
          deliveryMode === 'signature'
            ? `Devis ${preview.quoteNumber || ''} pour signature`.trim()
            : `Devis ${preview.quoteNumber || ''} par e-mail`.trim(),
        subtitle: quote.title || '',
        preview,
        pdfPreviewUrl,
        // Objet et message modifiables, pièces jointes supplémentaires.
        editable: {
          recipients: preview.to || '',
          subject: preview.subject,
          message: preview.message || preview.defaultMessage || '',
          allowAttachments: true,
          baseAttachmentBytes: pdfDocument.arrayBuffer?.byteLength || 0,
        },
      });
      if (pdfPreviewUrl) setTimeout(() => URL.revokeObjectURL(pdfPreviewUrl), 60_000);
      if (!decision) {
        setActionMessage("Envoi annulé : rien n'a été envoyé au client.");
        return;
      }

      // Pièces jointes supplémentaires : téléversées après confirmation seulement.
      const extraAttachments = [];
      for (const file of decision.files || []) {
        extraAttachments.push({
          filename: file.name,
          uploadId: await uploadQuoteDeliveryFile({ idToken, arrayBuffer: await file.arrayBuffer() }),
        });
      }

      const response = await fetch('/api/quote-signatures/send', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          quoteId: quote.id,
          deliveryMode,
          // PDF téléversé en morceaux au préalable : la requête d'envoi reste
          // légère (l'hébergement rejette en 413 les corps au-delà de ~4,5 Mo).
          pdfUploadId: await uploadQuoteDeliveryPdf({
            idToken,
            arrayBuffer: pdfDocument.arrayBuffer,
          }),
          pdfInfo,
          ...(content.sentVariantId ? { sentVariantId: content.sentVariantId } : {}),
          customSubject: decision.subject || '',
          customMessage: decision.message || '',
          recipients: decision.recipients || [],
          extraAttachments,
        }),
      });
      // Lecture tolérante : une erreur d'infrastructure (413, passerelle...)
      // renvoie du texte brut, pas du JSON.
      const data = await readJsonResponse(response);

      if (!response.ok) {
        throw new Error(data?.error || describeQuoteSendFailure(response));
      }

      setActionMessage(
        deliveryMode === 'signature'
          ? 'Le devis a été envoyé au client avec son lien de signature.'
          : 'Le devis a été envoyé au client par email.'
      );
    } catch (error) {
      setActionError(error.message || "Impossible d'envoyer le devis.");
    } finally {
      setActionId(null);
      setActionKind(null);
    }
  };

  const handleGenerateCompletion = (quote) => {
    setCompletionQuote(quote);
  };

  const handleCompletionSent = (data) => {
    const label = data?.docType ? getCompletionDocTypeLabel(data.docType) : 'bon';
    setActionMessage(
      data?.deliveryMode === 'link'
        ? `Le lien du ${label} a été créé et copié.`
        : `Le ${label} a été envoyé au client.`
    );
  };

  const handleSendCompletionReminder = async (quote, reminderLevel) => {
    if (!user) return;
    const sessionId = getCompletionWorkflow(quote).sessionId;
    if (!sessionId) return;

    setActionId(quote.id);
    setActionKind(`completion-reminder-${reminderLevel}`);
    setActionError('');
    setActionMessage('');
    try {
      const idToken = await user.getIdToken();
      const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` };

      const previewResponse = await fetch('/api/completion-certificates/preview', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ kind: 'reminder', sessionId, reminderLevel }),
      });
      const preview = await readJsonResponse(previewResponse);
      if (!previewResponse.ok) {
        throw new Error(preview?.error || "Impossible de préparer l'aperçu du mail.");
      }
      const docLabel = preview.docLabel || 'bon';
      const confirmed = await requestEmailConfirmation({
        title: `Relance du ${docLabel}`,
        subtitle: quote.title || '',
        preview,
      });
      if (!confirmed) {
        setActionMessage("Envoi annulé : rien n'a été envoyé au client.");
        return;
      }

      const response = await fetch('/api/completion-certificates/remind', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId, reminderLevel }),
      });
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data?.error || "Impossible d'envoyer la relance.");
      setActionMessage(`Relance du ${docLabel} envoyée au client.`);
    } catch (error) {
      setActionError(error.message);
    } finally {
      setActionId(null);
      setActionKind(null);
    }
  };

  // Mail initial d'un bon déjà créé (lien copié à la création, ou mail perdu) :
  // même lien, même montant, l'adresse se confirme dans la vérification.
  const handleSendCompletionEmail = async (quote) => {
    if (!user) return;
    const sessionId = getCompletionWorkflow(quote).sessionId;
    if (!sessionId) return;

    setActionId(quote.id);
    setActionKind('completion-email');
    setActionError('');
    setActionMessage('');
    try {
      const idToken = await user.getIdToken();
      const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` };

      const previewResponse = await fetch('/api/completion-certificates/preview', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ kind: 'email', sessionId }),
      });
      const preview = await readJsonResponse(previewResponse);
      if (!previewResponse.ok) {
        throw new Error(preview?.error || "Impossible de préparer l'aperçu du mail.");
      }
      const docLabel = preview.docLabel || 'bon';
      if (!preview.to) {
        preview.to = quote.clientEmail || quote.payload?.clientData?.email || '';
      }
      const decision = await requestEmailConfirmation({
        title: capitalizeLabel(docLabel),
        subtitle: quote.title || '',
        preview,
        editableRecipients: true,
      });
      if (!decision) {
        setActionMessage("Envoi annulé : rien n'a été envoyé au client.");
        return;
      }

      const response = await fetch('/api/completion-certificates/email', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId, recipients: decision.recipients }),
      });
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data?.error || "Impossible d'envoyer le bon par e-mail.");
      setActionMessage(`Le ${docLabel} a été envoyé au client par e-mail.`);
    } catch (error) {
      setActionError(error.message);
    } finally {
      setActionId(null);
      setActionKind(null);
    }
  };

  // Ouvre la modale de levée (montant réclamé, référence, e-mail ou lien) :
  // jamais d'envoi direct, l'utilisateur garde la main sur le montant.
  const handleSendReservesLift = (quote) => {
    setActionError('');
    setActionMessage('');
    setLiftQuote(quote);
  };

  const handleLiftSent = () => {
    setActionMessage('Le PV de levée des réserves a été transmis au client pour signature.');
  };

  const handleSendQuote = async (quote) => {
    await sendQuoteDelivery(quote, 'email');
  };

  const handleSendForSignature = async (quote) => {
    await sendQuoteDelivery(quote, 'signature');
  };

  const handleSendReminder = async (quote, reminderLevel) => {
    if (!user) return;

    const workflow = getQuoteSignatureWorkflow(quote);
    const reminderMeta = getQuoteSignatureReminderMeta(reminderLevel);

    if (!workflow.sessionId) {
      setActionError("Aucune session de signature n'est disponible pour ce devis.");
      return;
    }

    setActionId(quote.id);
    setActionKind(`reminder-${reminderLevel}`);
    setActionError('');
    setActionMessage('');

    try {
      const idToken = await user.getIdToken();
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      };

      const previewResponse = await fetch('/api/quote-signatures/preview', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ kind: 'reminder', sessionId: workflow.sessionId, reminderLevel }),
      });
      const preview = await readJsonResponse(previewResponse);
      if (!previewResponse.ok) {
        throw new Error(preview?.error || "Impossible de préparer l'aperçu du mail.");
      }
      const confirmed = await requestEmailConfirmation({
        title: `${reminderMeta?.label || 'Relance'} du devis ${preview.quoteNumber || ''}`.trim(),
        subtitle: quote.title || '',
        preview,
      });
      if (!confirmed) {
        setActionMessage("Envoi annulé : rien n'a été envoyé au client.");
        return;
      }

      const response = await fetch('/api/quote-signatures/remind', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sessionId: workflow.sessionId,
          reminderLevel,
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.error || "Impossible d'envoyer la relance.");
      }

      setActionMessage(
        reminderMeta
          ? `${reminderMeta.label} envoyée au client.`
          : 'Relance envoyée au client.'
      );
    } catch (error) {
      setActionError(error.message || "Impossible d'envoyer la relance.");
    } finally {
      setActionId(null);
      setActionKind(null);
    }
  };

  const handleCopySignatureLink = async (quote) => {
    const sessionId = getQuoteSignatureWorkflow(quote).sessionId;
    if (!sessionId) {
      setActionError("Aucun lien de signature : envoyez d'abord le devis pour signature.");
      return false;
    }

    const link = `${window.location.origin}${buildSignaturePageHref(sessionId)}`;
    const copied = await copyTextToClipboard(link);

    if (copied) {
      setActionError('');
      setActionMessage(
        'Lien de signature copié. Collez-le dans WhatsApp ou un SMS : le client verra un aperçu à son nom avec son numéro de devis.'
      );
    } else {
      setActionError(`Copie impossible sur cet appareil. Lien de signature : ${link}`);
    }

    return copied;
  };

  // Retirer un devis du suivi des relances (reason), ou l'y remettre (null).
  const handleSetFollowUpExclusion = async (quote, reason) => {
    if (!user) return;
    setActionError(''); setActionMessage('');
    try {
      await setQuoteFollowUpExclusion({
        userId: user.uid,
        quoteId: quote.id,
        exclusion: reason ? buildFollowUpExclusion(quote, reason) : null,
      });
      const label = reason ? getFollowUpExclusionReason(reason)?.label : '';
      setActionMessage(
        reason
          ? `Devis retiré du suivi${label ? ` (${label.toLowerCase()})` : ''}. Il reste dans « Mes devis ».`
          : 'Devis remis dans le suivi des relances.'
      );
    } catch (e) {
      setActionError(e.message || 'Modification du suivi impossible.');
    }
  };

  const handleOpenSignedQuote = (quote) => {
    const sessionId = getQuoteSignatureWorkflow(quote).sessionId;
    if (!sessionId) return;
    window.open(buildSignatureDocumentHref(sessionId, 'signed'), '_blank', 'noopener,noreferrer');
  };

  const normalizedSearch = deferredSearch.trim();
  const hasActiveFilters =
    normalizedSearch || statusFilter !== 'all' || clientFilter !== 'all' ||
    periodFilter !== 'all' || sourceFilter !== 'all' || sortBy !== 'updated-desc';

  const activeFilterCount = [
    normalizedSearch ? 1 : 0,
    statusFilter !== 'all' ? 1 : 0,
    clientFilter !== 'all' ? 1 : 0,
    periodFilter !== 'all' ? 1 : 0,
    sourceFilter !== 'all' ? 1 : 0,
    sortBy !== 'updated-desc' ? 1 : 0,
  ].reduce((a, b) => a + b, 0);

  const filteredQuotes = sortQuotes(
    quotes.filter((q) => {
      if (
        normalizedSearch &&
        !matchesSearchIndex(
          getQuoteSearchIndex(q, STATUS_META[getQuoteDisplayStatus(q)]?.label),
          normalizedSearch
        )
      ) {
        return false;
      }
      if (statusFilter !== 'all' && getQuoteDisplayStatus(q) !== statusFilter) return false;
      if (clientFilter !== 'all' && getQuoteClientId(q) !== clientFilter) return false;
      if (sourceFilter === 'site' && !q.leadImport) return false;
      if (sourceFilter === 'bureau' && q.leadImport) return false;
      return matchesPeriodFilter(q, periodFilter);
    }),
    sortBy
  );

  const filtersKey = [normalizedSearch, statusFilter, clientFilter, periodFilter, sourceFilter, sortBy].join('|');
  const visibleCount = visibleWindow.key === filtersKey ? visibleWindow.count : QUOTES_PAGE_SIZE;
  const visibleQuotes = filteredQuotes.slice(0, visibleCount);
  const hiddenQuotesCount = filteredQuotes.length - visibleQuotes.length;
  const showMoreQuotes = () =>
    setVisibleWindow({ key: filtersKey, count: visibleCount + QUOTES_PAGE_SIZE });

  const visibleTotalTTC = filteredQuotes.reduce((s, q) => s + (q.totalTTC || 0), 0);
  const totalQuotesHT   = quotes.reduce((s, q) => s + (q.totalHT || 0), 0);
  // Devis envoyés qui demandent une action aujourd'hui : relance due ou renvoi.
  const followUpCount = countQuotesToFollowUp(quotes);

  const resetFilters = () => {
    setSearchTerm('');
    setStatusFilter('all');
    setClientFilter('all');
    setPeriodFilter('all');
    setSourceFilter('all');
    setSortBy('updated-desc');
  };

  return (
    <AppShell
      title="Mes devis"
      subtitle="Retrouvez, filtrez et reprenez vos devis depuis votre espace cloud."
      actions={
        <div className="flex items-center gap-2">
          {isConfigured && user && trashedQuotes.length > 0 && (
            <button
              type="button"
              onClick={() => setShowTrash((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-all sm:px-4 sm:py-2 sm:text-sm ${
                showTrash
                  ? 'border-orange-300 bg-orange-50 text-orange-700'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              <Trash2 size={13} />
              <span className="hidden sm:inline">Corbeille</span>
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-slate-200 text-[10px] font-black text-slate-600">
                {trashedQuotes.length}
              </span>
            </button>
          )}
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-500 transition-all hover:bg-slate-50 sm:px-4 sm:py-2 sm:text-sm"
          >
            <Plus size={13} />
            <span className="hidden sm:inline">Nouveau devis</span>
            <span className="sm:hidden">Nouveau</span>
          </Link>
        </div>
      }
    >
      {/* ── Firebase non configuré ─────────────────────────────────────── */}
      {!isConfigured && (
        <div className="mx-auto max-w-4xl rounded-2xl border border-orange-200 bg-orange-50 p-5 text-sm text-orange-900 shadow-sm">
          Firebase n&apos;est pas encore configuré. Vérifiez la configuration de l&apos;application.
        </div>
      )}

      {/* ── Connecté ───────────────────────────────────────────────────── */}
      {isConfigured && user && (
        <div className="mx-auto max-w-5xl space-y-5">

          {/* Compte + stats */}
          <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
            {/* Header compte */}
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5">
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-black uppercase tracking-widest text-orange-500">
                  Cloud
                </p>
                <p className="truncate text-sm font-semibold text-slate-700">{user.email}</p>
              </div>
              <button
                type="button"
                onClick={() => void signOut()}
                className="shrink-0 flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-red-50 hover:text-red-500"
              >
                <LogOut size={14} />
                <span className="hidden sm:inline">Déconnexion</span>
              </button>
            </div>

            {/* KPI stats — 2 col mobile, 4 col desktop */}
            <div className="grid grid-cols-2 gap-px bg-slate-100 lg:grid-cols-4">
              {[
                { label: 'Devis',         value: quotes.length,                              big: true },
                { label: 'Clients',        value: clients.length,                             big: true },
                { label: 'Portefeuille HT', value: currencyFormatter.format(totalQuotesHT),  big: false },
                { label: 'À relancer',      value: followUpCount,                              big: true,
                  accent: followUpCount > 0,
                  onClick: () => { setShowTrash(false); setViewMode('suivi'); } },
              ].map(({ label, value, big, accent, onClick }) =>
                onClick ? (
                  <button
                    key={label}
                    type="button"
                    onClick={onClick}
                    className="bg-white p-4 text-left transition-colors hover:bg-orange-50"
                    title="Ouvrir le suivi des devis envoyés"
                  >
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</p>
                    <p className={`mt-1 font-black ${accent ? 'text-orange-600' : 'text-slate-900'} ${big ? 'text-2xl' : 'text-sm'}`}>{value}</p>
                  </button>
                ) : (
                  <div key={label} className="bg-white p-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</p>
                    <p className={`mt-1 font-black text-slate-900 ${big ? 'text-2xl' : 'text-sm'}`}>{value}</p>
                  </div>
                )
              )}
            </div>
          </div>

          {/* Alerts */}
          {actionMessage && (
            <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium text-green-700">
              {actionMessage}
            </div>
          )}
          {actionError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
              {actionError}
            </div>
          )}

          {/* ── Corbeille ─────────────────────────────────────────────── */}
          {showTrash && (
            <>
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-4 shadow-sm sm:px-5">
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-slate-900">Corbeille</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Les devis supprimés restent ici 30 jours puis sont effacés automatiquement.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTrash(false)}
                  className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 sm:text-sm"
                >
                  Retour à mes devis
                </button>
              </div>

              {trashedQuotes.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center shadow-sm">
                  <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                    <Trash2 size={24} />
                  </div>
                  <h3 className="text-base font-bold text-slate-900">La corbeille est vide</h3>
                  <p className="mt-2 text-sm text-slate-500">
                    Les devis supprimés depuis « Mes devis » apparaîtront ici.
                  </p>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {trashedQuotes.map((quote) => (
                    <TrashQuoteCard
                      key={quote.id}
                      quote={quote}
                      isWorking={actionId === quote.id}
                      onRestore={handleRestoreQuote}
                      onDeletePermanently={handlePermanentDelete}
                    />
                  ))}
                </div>
              )}
            </>
          )}

          {!showTrash && (
            <>
          {/* ── Vue : tous les devis / suivi des envois ───────────────── */}
          <div className="flex gap-1 rounded-2xl border border-slate-200 bg-white p-1 shadow-sm">
            {[
              ['list', 'Tous les devis', 0],
              ['suivi', 'Suivi des envois', followUpCount],
            ].map(([mode, label, badge]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-bold transition-colors ${
                  viewMode === mode ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-50'
                }`}
              >
                {label}
                {badge > 0 && (
                  <span
                    className={`flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-black ${
                      viewMode === mode ? 'bg-orange-500 text-white' : 'bg-orange-100 text-orange-700'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            ))}
          </div>

          {viewMode === 'suivi' && (
            <QuoteFollowUp
              quotes={quotes}
              loading={loadingQuotes}
              actionId={actionId}
              actionKind={actionKind}
              onSendReminder={handleSendReminder}
              onSendForSignature={handleSendForSignature}
              onCopySignatureLink={handleCopySignatureLink}
              onSetExclusion={handleSetFollowUpExclusion}
            />
          )}

          {viewMode === 'list' && (
            <>
          {/* ── Barre de recherche + filtres ───────────────────────────── */}
          <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
            {/* Recherche + bouton Filtres */}
            <div className="flex items-center gap-2 px-4 py-3 sm:px-5">
              <div className="relative flex-1">
                <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Nom, n° de devis, téléphone, email, ville, produit, statut, montant..."
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-10 pr-4 text-sm outline-none transition-all focus:border-orange-500 focus:bg-white focus:ring-2 focus:ring-orange-200"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-full bg-slate-200 text-slate-500"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>

              {/* Filtres button — mobile only */}
              <button
                type="button"
                onClick={() => setFiltersOpen(true)}
                className={`lg:hidden shrink-0 flex items-center gap-1.5 rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${
                  activeFilterCount > 0
                    ? 'border-orange-300 bg-orange-50 text-orange-700'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                <SlidersHorizontal size={15} />
                {activeFilterCount > 0 && (
                  <span className="flex h-4 w-4 items-center justify-center rounded-full bg-orange-500 text-[10px] font-black text-white">
                    {activeFilterCount}
                  </span>
                )}
              </button>

              {/* Réinitialiser — desktop */}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="hidden lg:flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-100"
                >
                  <X size={14} />
                  Réinitialiser
                </button>
              )}
            </div>

            {/* Filtres desktop inline */}
            <div className="hidden lg:grid gap-3 grid-cols-5 border-t border-slate-100 px-5 py-4">
              {[
                {
                  label: 'Statut', value: statusFilter, onChange: setStatusFilter,
                  options: [
                    ['all', 'Tous'], ['draft', 'Brouillons'], ['sent', 'Envoyés'],
                    ['signed', 'Signés'], ['archived', 'Archivés'],
                  ],
                },
                {
                  label: 'Source', value: sourceFilter, onChange: setSourceFilter,
                  options: [['all', 'Toutes'], ['site', 'Demandes du site'], ['bureau', 'Saisis au bureau']],
                },
                {
                  label: 'Client', value: clientFilter, onChange: setClientFilter,
                  options: [['all', 'Tous les clients'], ...clients.map((c) => [c.id, c.displayName])],
                },
                {
                  label: 'Période', value: periodFilter, onChange: setPeriodFilter,
                  options: [
                    ['all', 'Toutes dates'], ['7d', '7 derniers jours'], ['30d', '30 derniers jours'],
                    ['90d', '90 derniers jours'], ['365d', '12 derniers mois'],
                  ],
                },
                {
                  label: 'Tri', value: sortBy, onChange: setSortBy,
                  options: [
                    ['updated-desc', 'Plus récents'], ['updated-asc', 'Plus anciens'],
                    ['total-desc', 'Montant ↓'], ['total-asc', 'Montant ↑'],
                    ['client-asc', 'Client A→Z'],
                  ],
                },
              ].map(({ label, value, onChange, options }) => (
                <label key={label} className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
                  <div className="relative">
                    <select
                      value={value}
                      onChange={(e) => onChange(e.target.value)}
                      className="w-full appearance-none rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none transition-all focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                    >
                      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                    <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  </div>
                </label>
              ))}
            </div>

            {/* Raccourcis clients */}
            {clients.length > 0 && (
              <div className="border-t border-slate-100 px-4 py-3 sm:px-5">
                <div className="mb-2 flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400">
                  <Users size={11} />
                  Clients rapides
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {clients.slice(0, 6).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setClientFilter(clientFilter === c.id ? 'all' : c.id)}
                      className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${
                        clientFilter === c.id
                          ? 'border-orange-300 bg-orange-50 text-orange-700'
                          : 'border-slate-200 bg-slate-50 text-slate-500 hover:border-orange-200 hover:text-orange-600'
                      }`}
                    >
                      {c.displayName}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* ── Résultats stats ────────────────────────────────────────── */}
          {filteredQuotes.length > 0 && !loadingQuotes && (
            <div className="flex flex-wrap items-center gap-3 px-1 text-sm text-slate-500">
              <span className="font-semibold text-slate-900">{filteredQuotes.length} devis</span>
              <span>·</span>
              <span>Total TTC : <strong className="text-slate-900">{currencyFormatter.format(visibleTotalTTC)}</strong></span>
              {hasActiveFilters && (
                <>
                  <span>·</span>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="text-orange-600 font-semibold hover:underline"
                  >
                    Effacer filtres
                  </button>
                </>
              )}
            </div>
          )}

          {/* ── Loading ────────────────────────────────────────────────── */}
          {(loadingQuotes || loadingClients) && (
            <div className="inline-flex flex-col gap-1 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 shadow-sm">
              <span className="inline-flex items-center gap-2">
                <Loader2 size={16} className="animate-spin" />
                Chargement de votre espace cloud...
              </span>
              {loadingQuotes && slowLoading && (
                <span className="text-xs text-slate-400">
                  C&apos;est plus long que d&apos;habitude : beaucoup de devis ou connexion lente. Les prochaines
                  ouvertures seront immédiates grâce au cache local de ce poste.
                </span>
              )}
            </div>
          )}

          {/* ── Vide ───────────────────────────────────────────────────── */}
          {!loadingQuotes && quotes.length === 0 && (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center shadow-sm">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                <FolderOpen size={24} />
              </div>
              <h3 className="text-base font-bold text-slate-900">Aucun devis enregistré</h3>
              <p className="mt-2 text-sm text-slate-500">
                Enregistrez un devis depuis l&apos;écran principal pour le retrouver ici.
              </p>
              <Link
                href="/"
                className="mt-5 inline-flex items-center gap-2 rounded-xl bg-orange-500 px-5 py-3 text-sm font-bold text-white transition-colors hover:bg-orange-600"
              >
                <Plus size={16} />
                Créer mon premier devis
              </Link>
            </div>
          )}

          {/* ── Pas de résultats filtrés ───────────────────────────────── */}
          {!loadingQuotes && quotes.length > 0 && filteredQuotes.length === 0 && (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center shadow-sm">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                <Search size={24} />
              </div>
              <h3 className="text-base font-bold text-slate-900">Aucun devis ne correspond</h3>
              <p className="mt-2 text-sm text-slate-500">
                Essayez une autre recherche ou réinitialisez les filtres.
              </p>
              <button
                type="button"
                onClick={resetFilters}
                className="mt-5 inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-50"
              >
                <X size={16} />
                Effacer les filtres
              </button>
            </div>
          )}

          {/* ── Liste des devis ────────────────────────────────────────── */}
          {!loadingQuotes && filteredQuotes.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {visibleQuotes.map((quote) => (
                <QuoteCard
                  key={quote.id}
                  quote={quote}
                  isWorking={actionId === quote.id}
                  workingKind={actionId === quote.id ? actionKind : null}
                  onDelete={handleDelete}
                  onDuplicate={handleDuplicate}
                  onDownloadPdf={handleDownloadPdf}
                  onSendQuote={handleSendQuote}
                  onSendForSignature={handleSendForSignature}
                  onSendReminder={handleSendReminder}
                  onOpenSignedQuote={handleOpenSignedQuote}
                  onCopySignatureLink={handleCopySignatureLink}
                  onGenerateCompletion={handleGenerateCompletion}
                  onSendCompletionReminder={handleSendCompletionReminder}
                  onSendCompletionEmail={handleSendCompletionEmail}
                  onSendReservesLift={handleSendReservesLift}
                />
              ))}
            </div>
          )}

          {!loadingQuotes && hiddenQuotesCount > 0 && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={showMoreQuotes}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:bg-slate-50"
              >
                Afficher {Math.min(QUOTES_PAGE_SIZE, hiddenQuotesCount)} devis de plus
                <span className="font-normal text-slate-400">({hiddenQuotesCount} restants)</span>
              </button>
            </div>
          )}
            </>
          )}
            </>
          )}

          {completionQuote && (
            <CompletionSendModal
              quote={completionQuote}
              onClose={() => setCompletionQuote(null)}
              onSent={handleCompletionSent}
            />
          )}

          {liftQuote && (
            <LiftSendModal
              quote={liftQuote}
              onClose={() => setLiftQuote(null)}
              onSent={handleLiftSent}
            />
          )}

          <EmailConfirmationModal
            confirmation={emailConfirmation}
            onConfirm={confirmEmail}
            onCancel={cancelEmail}
          />
        </div>
      )}

      {/* ── Filters bottom sheet (mobile) ──────────────────────────────── */}
      <FiltersSheet
        isOpen={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        statusFilter={statusFilter} setStatusFilter={setStatusFilter}
        sourceFilter={sourceFilter} setSourceFilter={setSourceFilter}
        clientFilter={clientFilter} setClientFilter={setClientFilter}
        periodFilter={periodFilter} setPeriodFilter={setPeriodFilter}
        sortBy={sortBy} setSortBy={setSortBy}
        clients={clients}
        onReset={resetFilters}
        hasActive={hasActiveFilters}
      />
    </AppShell>
  );
}
