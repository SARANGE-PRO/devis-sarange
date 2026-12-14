import React, { useState, useMemo, useRef } from 'react';
import Image from 'next/image';
import dynamic from 'next/dynamic';
import PdfGenerationLoader from './PdfGenerationLoader';

// Visionneuse PDF (pdf.js, toutes les pages en défilement) : chargée à la demande.
const MobilePdfViewer = dynamic(() => import('./MobilePdfViewer'), { ssr: false });
import {
  applyCommissionToCartItems,
  calculateItemPrice,
  formatCompositeModules,
  getCompositeModuleCount,
  getDisplayProductLabel,
  getItemPricingSummary,
  getItemSuggestedSashOptions,
  getPoseDescription,
  getPoseDesignation,
  getPoseLabel,
  getQuoteBoxSuggestionLines,
  SPARE_PART_PRODUCT_IDS,
} from '@/lib/products';
import { parsePoseDesignation } from '@/lib/pose-designation.mjs';
import { generateDesignation } from '@/lib/designation-generator';
import { WASTE_MANAGEMENT_PRODUCT_ID, getWasteConfigurationText } from '@/lib/waste-management.mjs';
import { buildSuggestedOptionsLine } from '@/lib/suggested-options.mjs';
import { formatPhoneNumber } from '@/lib/phone.mjs';
import { getPaymentPlanValidation } from '@/lib/quote-settings.mjs';
import ClientTypeDialog from '@/components/ClientTypeDialog';
import { CLIENT_TYPES, isKnownClientType } from '@/lib/client-type.mjs';
import { CONTRACT_TYPES, resolveContractType } from '@/lib/line-nature.mjs';
import { getInsuranceStatus } from '@/lib/company-insurance.mjs';
import {
  AUTOLIQUIDATION_MENTION,
  AUTOLIQUIDATION_TOTAL_LABEL,
  AUTOLIQUIDATION_VAT_VALUE,
  getTaxRegimeValidation,
  isAutoliquidation,
} from '@/lib/tax-regime.mjs';
import {
  User,
  MapPin,
  Phone,
  Mail,
  FileText,
  Download,
  CheckCircle,
  Cog,
  Package,
  Pencil,
  Check,
  X,
  Loader2,
  PenLine,
  AlertTriangle,
  Plus,
  Eye,
} from 'lucide-react';
import MenuiserieVisual from '@/components/MenuiserieVisual';
import WasteRecycleIcon from '@/components/icons/WasteRecycleIcon';
import RemiseCommercialeIcon from '@/components/icons/RemiseCommercialeIcon';
import QuoteCommercialTerms from '@/components/QuoteCommercialTerms';
import {
  computeQuoteTotals,
  formatTvaRateLabel,
  getItemTvaCorrection,
} from '@/lib/quote-totals.mjs';
import { getClientJobSiteFullName } from '@/lib/client-cloud';
import {
  normalizeVoletMonoblocDescription,
  resolveVoletMonoblocLineDesignation,
  splitVoletMonoblocPricing,
} from '@/lib/volet-monobloc.mjs';
import {
  applyRecapPosePrice,
  applyRecapUnitPrice,
  applyRecapVoletPrice,
  getRecapPriceMode,
  parseRecapPriceInput,
  resetRecapPosePrice,
  resetRecapUnitPrice,
  resetRecapVoletPrice,
} from '@/lib/recap-price-edit.mjs';

const getPetitsBoisConfig = (item = {}) => {
  const legacyValue = Math.max(0, Number.parseInt(item.petitsBois, 10) || 0);
  const petitsBoisH = Math.max(0, Number.parseInt(item.petitsBoisH, 10) || 0);
  const petitsBoisV = Math.max(
    0,
    Number.parseInt(item.petitsBoisV ?? (item.petitsBoisH == null ? legacyValue : 0), 10) || 0
  );

  return { petitsBoisH, petitsBoisV };
};

const formatPriceLabel = (value) => `${Number(value || 0).toFixed(2)} €`;

const stripDiscountLines = (value = '') =>
  String(value)
    .split('\n')
    .filter((line) => {
      const trimmedLine = line.trim();
      return !trimmedLine.startsWith('Remise :') && !trimmedLine.startsWith('Avant remise');
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const buildDesignationWithDiscount = (baseText, item, pricing) => {
  const safeBaseText = String(baseText || '').trim();
  const hasDiscountLine = safeBaseText
    .split('\n')
    .some((line) => line.trim().startsWith('Remise :'));

  if (!(item?.remise > 0) || !(pricing?.discountLineHT > 0) || hasDiscountLine) {
    return safeBaseText;
  }

  const discountText = `Remise : -${item.remise}% (gain -${formatPriceLabel(pricing.discountLineHT)})`;
  return safeBaseText ? `${safeBaseText}\n\n${discountText}` : discountText;
};

// Même ligne que dans le PDF, affichée à part pour ne jamais se mêler à la
// désignation éditable.
// `boxLine` : options des volets (box domotique sous le premier volet solaire,
// motorisation Somfy sous chaque volet radio), voir lib/box-suggestion.mjs.
// Désignation affichée et modifiable. Évacuation et recyclage : le détail sous
// l'intitulé (description, poids, centre), l'intitulé restant fixe.
const getRecapDesignation = (item, calc, pricing) =>
  item.productId === WASTE_MANAGEMENT_PRODUCT_ID
    ? getWasteConfigurationText({ weightKg: calc?.weight, customText: item.customDescription })
    : item.customDescription || generateDesignation(item, calc, pricing) || '';

const SuggestedOptionsNote = ({ item, enabled, boxLine = '', className = '' }) => {
  if (!enabled) return null;
  const line = buildSuggestedOptionsLine(
    getItemSuggestedSashOptions(item),
    formatPriceLabel,
    item?.quantity
  );
  const text = [line, boxLine].filter(Boolean).join('\n');
  if (!text) return null;
  return <p className={`whitespace-pre-line not-italic text-slate-400 ${className}`}>{text}</p>;
};

const PriceStack = ({
  finalValue,
  originalValue,
  align = 'right',
  emphasis = 'regular',
  className = '',
}) => {
  // `originalValue == null` = pas de prix barré (Number(null) vaudrait 0 et
  // afficherait un « 0.00 € » barré au-dessus des montants négatifs).
  const showOriginal =
    originalValue != null &&
    Number.isFinite(Number(originalValue)) &&
    Number(originalValue) > Number(finalValue);
  const alignClass = align === 'left' ? 'items-start text-left' : 'items-end text-right';
  const finalClass =
    emphasis === 'strong'
      ? 'text-base font-black text-slate-900'
      : emphasis === 'compact'
        ? 'text-sm font-bold text-slate-900'
        : 'text-sm font-black text-slate-900';

  return (
    <div className={`flex flex-col ${alignClass} leading-tight ${className}`.trim()}>
      {showOriginal && (
        <del className="mb-0.5 text-[10px] text-slate-400 decoration-slate-300">
          {formatPriceLabel(originalValue)}
        </del>
      )}
      <span className={finalClass}>{formatPriceLabel(finalValue)}</span>
    </div>
  );
};

// Prix cliquable du récapitulatif : saisie du prix NET HT (Entrée ou clic
// ailleurs = valider, Échap = annuler). `onReset` : retour au prix automatique.
const EditablePrice = ({ value, onCommit, onReset, title = 'Modifier le prix', children }) => {
  const [draft, setDraft] = useState(null);
  const cancelledRef = useRef(false);
  if (!onCommit) return children;

  if (draft !== null) {
    const commit = () => {
      const text = draft;
      setDraft(null);
      if (cancelledRef.current) return;
      const amount = parseRecapPriceInput(text);
      if (amount !== null && amount !== parseRecapPriceInput(Number(value || 0).toFixed(2))) {
        onCommit(amount);
      }
    };
    return (
      <span className="inline-flex flex-col items-end gap-1">
        <input
          autoFocus
          inputMode="decimal"
          value={draft}
          aria-label={title}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => event.target.select()}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              cancelledRef.current = true;
              event.currentTarget.blur();
            }
          }}
          className="w-28 rounded-md border border-orange-500 bg-white px-2 py-1 text-right text-sm font-bold text-slate-900 outline-none focus:ring-2 focus:ring-orange-200"
        />
        {onReset && (
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              cancelledRef.current = true;
              setDraft(null);
              onReset();
            }}
            className="text-[10px] font-bold text-slate-500 hover:text-orange-600"
          >
            Prix automatique
          </button>
        )}
      </span>
    );
  }

  return (
    <button
      type="button"
      title={title}
      onClick={() => {
        cancelledRef.current = false;
        setDraft(Number(value || 0).toFixed(2));
      }}
      className="group/price -mx-1 inline-flex items-center gap-1 rounded px-1 text-right transition-colors hover:bg-orange-50"
    >
      {children}
      <Pencil size={10} className="shrink-0 text-slate-300 group-hover/price:text-orange-500" />
    </button>
  );
};

const waitForLoaderPaint = () =>
  new Promise((resolve) => {
    if (typeof window === 'undefined') {
      resolve();
      return;
    }

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(resolve);
    });
  });

export default function QuoteSummary({
  clientData,
  cartItems,
  tvaRate,
  setTvaRate,
  quoteSettings,
  setQuoteSettings,
  onGoBack,
  onGeneratePdf,
  onBuildPreviewPdf,
  onDownloadAgain,
  pdfGenerated = false,
  onUpdateItem,
  onSendQuote,
  onSendQuoteForSignature,
  isSendingDelivery = false,
  activeDeliveryMode = '',
  deliveryMessage = '',
  deliveryError = '',
  canSendQuoteDirectly = false,
  directSendHint = '',
  poseSafety = null,
  onAddMissingPoseServices,
  onDismissPoseSafety,
  companyInsurance = null,
  onClientTypeChange,
}) {
  const [editingDesignationId, setEditingDesignationId] = useState(null);
  const [tempDesignation, setTempDesignation] = useState('');
  const [editingPoseId, setEditingPoseId] = useState(null);
  const [tempPoseLabel, setTempPoseLabel] = useState('');
  // Désignation de la sous-ligne « volet monobloc » (prix séparé), modifiable comme le reste.
  const [editingVoletId, setEditingVoletId] = useState(null);
  const [tempVoletText, setTempVoletText] = useState('');
  const [certifyTva, setCertifyTva] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  // Aperçu provisoire (sans numéro, rien d'enregistré) : URL du PDF affiché.
  const [preview, setPreview] = useState({ url: '', loading: false, error: '' });

  const openPreview = async () => {
    if (!onBuildPreviewPdf || preview.loading) return;
    setPreview({ url: '', loading: true, error: '' });
    try {
      await waitForLoaderPaint();
      const pdfDocument = await onBuildPreviewPdf();
      if (!pdfDocument?.blob) throw new Error("Impossible d'afficher l'aperçu du devis.");
      setPreview({ url: URL.createObjectURL(pdfDocument.blob), loading: false, error: '' });
    } catch (error) {
      setPreview({ url: '', loading: false, error: error?.message || "Impossible d'afficher l'aperçu du devis." });
    }
  };

  const closePreview = () => {
    if (preview.url) URL.revokeObjectURL(preview.url);
    setPreview({ url: '', loading: false, error: '' });
  };
  // Action demandée alors que le type de client manque : mémorisée le temps du
  // choix, puis relancée automatiquement.
  const [pendingActionKey, setPendingActionKey] = useState(null);
  const [isMultiTva, setIsMultiTva] = useState(() => cartItems.some(i => i.tvaRate !== undefined && i.tvaRate !== tvaRate));

  // Commission commerciale : on redistribue le montant (% ou € selon le mode choisi)
  // dans les menuiseries pour l'affichage ET les totaux (le champ `commissionUnitHT`
  // est éphémère, jamais renvoyé au panier).
  const commissionedItems = useMemo(
    () =>
      applyCommissionToCartItems(cartItems, {
        mode: quoteSettings?.commissionMode,
        percent: quoteSettings?.commissionPercent,
        amount: quoteSettings?.commissionAmount,
      }),
    [
      cartItems,
      quoteSettings?.commissionMode,
      quoteSettings?.commissionPercent,
      quoteSettings?.commissionAmount,
    ]
  );
  const totals = useMemo(
    () => computeQuoteTotals(commissionedItems, tvaRate),
    [commissionedItems, tvaRate]
  );
  // Box domotique proposée une fois par devis, sous le premier volet radio / solaire.
  const boxSuggestionLines = useMemo(
    () => getQuoteBoxSuggestionLines(cartItems, formatPriceLabel),
    [cartItems]
  );

  // Toute remontée vers le panier doit repartir SANS la majoration éphémère.
  const updateItem = (next) => {
    if (!next || typeof next !== 'object') {
      onUpdateItem(next);
      return;
    }
    const { commissionUnitHT, ...clean } = next;
    onUpdateItem(clean);
  };
  // Prix modifiés dans le récapitulatif (voir lib/recap-price-edit.mjs) :
  // calculs faits sur le panier SANS commission, puis commission redistribuée,
  // pour que le prix tapé soit celui affiché, commission comprise.
  const commissionSettings = {
    mode: quoteSettings?.commissionMode,
    percent: quoteSettings?.commissionPercent,
    amount: quoteSettings?.commissionAmount,
  };
  const rawItemOf = (item) => cartItems.find((entry) => entry.id === item.id) || item;
  // Total tapé = prix unitaire × quantité : ramené au prix unitaire.
  const toUnit = (item, amount, isTotal) =>
    isTotal ? amount / Math.max(1, Number(item.quantity) || 1) : amount;

  const getPriceEditors = (item) => {
    const raw = rawItemOf(item);
    const mode = getRecapPriceMode(raw);
    const applyIf = (next) => next && updateItem(next);
    const resetMain = resetRecapUnitPrice(raw);
    const resetPose = resetRecapPosePrice(raw);
    const resetVolet = resetRecapVoletPrice(raw);
    const main = (isTotal) =>
      mode
        ? {
            onCommit: (amount) =>
              applyIf(
                applyRecapUnitPrice({
                  items: cartItems,
                  itemId: raw.id,
                  target: toUnit(raw, amount, isTotal),
                  commission: commissionSettings,
                })
              ),
            onReset: resetMain ? () => updateItem(resetMain) : undefined,
            title:
              mode === 'discountAmount'
                ? 'Modifier le montant de la remise'
                : isTotal
                  ? 'Modifier le total HT de la ligne (après remise)'
                  : 'Modifier le prix unitaire HT (après remise)',
          }
        : {};
    return {
      isAdjusted: Boolean(resetMain),
      main,
      pose: (isTotal) => ({
        onCommit: (amount) => applyIf(applyRecapPosePrice(raw, toUnit(raw, amount, isTotal))),
        onReset: resetPose ? () => updateItem(resetPose) : undefined,
        title: isTotal ? 'Modifier le total de la pose' : 'Modifier le prix unitaire de la pose',
      }),
      volet: (isTotal) => ({
        onCommit: (amount) =>
          applyIf(
            applyRecapVoletPrice({
              items: cartItems,
              itemId: raw.id,
              target: toUnit(raw, amount, isTotal),
              commission: commissionSettings,
            })
          ),
        onReset: resetVolet ? () => updateItem(resetVolet) : undefined,
        title: isTotal
          ? 'Modifier le total du volet (après remise)'
          : 'Modifier le prix unitaire du volet (après remise)',
      }),
    };
  };

  const billingName =
    clientData?.prenom || clientData?.nom
      ? `${clientData?.prenom || ''} ${clientData?.nom || ''}`.trim()
      : '';
  const jobSiteName = getClientJobSiteFullName(clientData) || billingName;
  const jobSiteAddress = clientData?.memeAdresseChantier === false
    ? clientData?.adresseChantier
    : clientData?.adresse;
  const jobSiteCity = clientData?.memeAdresseChantier === false
    ? [clientData?.codePostalChantier, clientData?.villeChantier].filter(Boolean).join(' ').trim()
    : [clientData?.codePostal, clientData?.ville].filter(Boolean).join(' ').trim();
  // Validation COMPLÈTE du plan de règlement (100 %, déclencheurs précis,
  // échéance 2 fabrication/pose non négative) : bloque la génération du PDF.
  const paymentValidation = useMemo(
    () => getPaymentPlanValidation(quoteSettings, totals, cartItems),
    [quoteSettings, totals, cartItems]
  );
  // Type de client : choix EXPLICITE obligatoire (jamais deduit du SIRET, du
  // nom ou de l'adresse). Tant qu'il est inconnu, generation et envoi bloques.
  const clientTypeKnown = isKnownClientType(clientData?.clientType);
  const contractType = resolveContractType(cartItems, quoteSettings?.contractTypeOverride);
  const insuranceStatus = useMemo(
    () => getInsuranceStatus(companyInsurance || {}),
    [companyInsurance]
  );
  const showInsuranceAlert =
    contractType === CONTRACT_TYPES.AVEC_POSE &&
    (insuranceStatus.isExpired || insuranceStatus.expiresSoon);
  // Régime fiscal : autoliquidation BTP déduite du client professionnel, du
  // taux 0 % et de la présence d'une pose. Les erreurs bloquent la finalisation
  // (taux 0 % hors périmètre, identité fiscale du donneur d'ordre incomplète).
  const taxValidation = useMemo(
    () =>
      getTaxRegimeValidation({
        clientType: clientData?.clientType,
        tvaRate,
        cartItems,
        contractType,
        clientData,
      }),
    [clientData, tvaRate, cartItems, contractType]
  );
  const autoliquidation = isAutoliquidation(taxValidation.taxRegime);

  // Le type de client ne grise PAS les boutons : il est demandé au clic, dans
  // une modale qui relance ensuite l'action (évite un aller-retour à l'étape 1).
  const isGenerateDisabled =
    (totals.hasReducedVat && !certifyTva) ||
    !paymentValidation.isValid ||
    !taxValidation.isValid;
  const isDirectSendDisabled = isGenerateDisabled || isGeneratingPdf || isSendingDelivery || !canSendQuoteDirectly;

  const handleStartEdit = (item) => {
    const calc = calculateItemPrice(item);
    const pricing = getItemPricingSummary(item, calc);
    const initialText = stripDiscountLines(getRecapDesignation(item, calc, pricing));
    setTempDesignation(initialText);
    setEditingDesignationId(item.id);
  };

  const handleSaveEdit = (item) => {
    updateItem({
      ...item,
      customDescription: tempDesignation,
      customDescriptionManual: true,
    });
    setEditingDesignationId(null);
  };

  // Texte de la pose : 1re ligne = libellé, la suite = ce que la pose comprend.
  const handleStartEditPose = (item) => {
    setTempPoseLabel(getPoseDesignation(item));
    setEditingPoseId(item.id);
  };

  const handleSavePose = (item) => {
    updateItem({ ...item, ...parsePoseDesignation(tempPoseLabel) });
    setEditingPoseId(null);
  };

  /** Retour aux textes automatiques de la pose (libellé et détail). */
  const handleResetPose = (item) => {
    updateItem({ ...item, poseLabel: '', poseDescription: null });
    setEditingPoseId(null);
  };

  const isPoseTextCustom = (item) =>
    Boolean(String(item.poseLabel || '').trim()) || typeof item.poseDescription === 'string';

  const handleStartEditVolet = (item) => {
    setTempVoletText(resolveVoletMonoblocLineDesignation(item));
    setEditingVoletId(item.id);
  };

  const handleSaveVolet = (item) => {
    // Vide = retour au texte automatique.
    updateItem({ ...item, voletMonoblocDescription: normalizeVoletMonoblocDescription(tempVoletText) });
    setEditingVoletId(null);
  };

  const handleResetVolet = (item) => {
    updateItem({ ...item, voletMonoblocDescription: null });
    setEditingVoletId(null);
  };

  const isVoletTextCustom = (item) => normalizeVoletMonoblocDescription(item.voletMonoblocDescription) !== null;

  const runPdfAction = async (action) => {
    if (!action || isGenerateDisabled || isGeneratingPdf) {
      return;
    }

    setIsGeneratingPdf(true);

    try {
      await waitForLoaderPaint();
      await Promise.resolve(action());
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const QUOTE_ACTIONS = {
    pdf: { label: 'Génération du PDF', run: (type) => runPdfAction(() => onGeneratePdf?.(type)) },
    again: {
      label: 'Nouveau téléchargement',
      run: (type) => runPdfAction(() => onDownloadAgain?.(type)),
    },
    email: { label: 'Envoi par email', run: (type) => onSendQuote?.(type) },
    signature: {
      label: 'Envoi pour signature',
      run: (type) => onSendQuoteForSignature?.(type),
    },
  };

  // Le type de client choisi est transmis À L'ACTION (et pas seulement remonté
  // au parent) : l'état React du parent n'est pas encore rafraîchi au moment
  // où l'action repart.
  const requestQuoteAction = (actionKey) => {
    if (!clientTypeKnown) {
      setPendingActionKey(actionKey);
      return;
    }
    void QUOTE_ACTIONS[actionKey]?.run();
  };

  const handleChooseClientType = (clientType) => {
    onClientTypeChange?.(clientType);
    const actionKey = pendingActionKey;
    setPendingActionKey(null);
    if (actionKey) {
      void QUOTE_ACTIONS[actionKey]?.run(clientType);
    }
  };

  return (
    <>
      <ClientTypeDialog
        open={Boolean(pendingActionKey)}
        actionLabel={QUOTE_ACTIONS[pendingActionKey]?.label || ''}
        onChoose={handleChooseClientType}
        onCancel={() => setPendingActionKey(null)}
      />

      {isGeneratingPdf && (
        <PdfGenerationLoader title="Creation du devis" messages={['Veuillez patienter...']} />
      )}

      {/* Aperçu provisoire du devis : PDF réel, « PROVISOIRE » à la place du numéro. */}
      {(preview.url || preview.error) && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 p-0 sm:items-center sm:p-6"
          onMouseDown={closePreview}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Aperçu du devis provisoire"
            className="flex w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:rounded-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
              <div className="min-w-0">
                <p className="font-black text-slate-900">Devis provisoire</p>
                <p className="text-xs text-slate-500">Aperçu sans numéro, rien n&apos;est enregistré ni envoyé.</p>
              </div>
              <button
                type="button"
                onClick={closePreview}
                aria-label="Fermer l'aperçu"
                className="shrink-0 rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X size={20} />
              </button>
            </div>
            {preview.error ? (
              <p className="m-4 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-600">{preview.error}</p>
            ) : (
              <MobilePdfViewer url={preview.url} title="Devis provisoire" heightClass="h-[80vh]" />
            )}
          </div>
        </div>
      )}

      {/* Envoi du devis (email ou signature) : on bloque l'écran avec l'animation. */}
      {isSendingDelivery && !isGeneratingPdf && (
        <PdfGenerationLoader
          title="Envoi en cours"
          messages={
            activeDeliveryMode === 'signature'
              ? [
                  'Préparation du devis…',
                  'Envoi de la demande de signature…',
                  'Notification du client…',
                ]
              : [
                  'Préparation du devis…',
                  'Envoi du devis par email…',
                  'Le client va le recevoir…',
                ]
          }
        />
      )}

      <div className="max-w-5xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
        {/* Header section with Client Info */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-5 sm:p-8 bg-slate-900 flex flex-col gap-3 sm:flex-row sm:items-center justify-between sm:gap-4">
          <div>
            <h2 className="text-xl font-black text-white tracking-tight sm:text-2xl">Récapitulatif du Devis</h2>
            <p className="text-slate-400 mt-1 text-sm">Vérifiez les informations avant validation</p>
          </div>
          <button
            type="button"
            onClick={() => void openPreview()}
            disabled={!onBuildPreviewPdf || preview.loading || !cartItems?.length}
            title="Voir le devis tel qu'il sortira, sans numéro et sans l'enregistrer"
            className="flex items-center gap-2 self-start rounded-xl border border-slate-700/50 bg-slate-800/50 px-4 py-2 text-white backdrop-blur-sm transition-colors hover:border-orange-400 hover:bg-slate-800 disabled:cursor-default disabled:opacity-60 sm:self-auto"
          >
            {preview.loading ? (
              <Loader2 size={18} className="animate-spin text-orange-500" />
            ) : (
              <FileText size={18} className="text-orange-500" />
            )}
            <span className="font-semibold text-sm">Devis Provisoire</span>
            <Eye size={15} className="text-slate-400" />
          </button>
        </div>

        <div className="p-5 sm:p-8 border-b border-slate-100">
          <h3 className="text-sm font-bold text-slate-400 uppercase tracking-widest mb-4">Informations Client</h3>
          <div className="grid sm:grid-cols-2 gap-6">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 p-2 bg-orange-50 text-orange-500 rounded-lg">
                <User size={16} />
              </div>
              <div className="min-w-0">
                <p className="break-words text-sm font-semibold text-slate-900">
                  {billingName || 'À définir'}
                </p>
                <div className="flex items-center gap-2 mt-1 text-slate-500">
                  <Phone size={12} className="shrink-0" />
                  <span className="min-w-0 break-words text-sm">
                    {formatPhoneNumber(clientData?.telephone) || 'À définir'}
                  </span>
                </div>
                <div className="flex items-center gap-2 mt-1 text-slate-500">
                  <Mail size={12} className="shrink-0" />
                  <span className="min-w-0 break-all text-sm">{clientData?.email || 'À définir'}</span>
                </div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <div className="mt-0.5 p-2 bg-slate-50 text-slate-500 rounded-lg">
                <MapPin size={16} />
              </div>
              <div className="min-w-0">
                <p className="break-words text-sm font-semibold text-slate-900">
                  Adresse du chantier
                </p>
                <p className="mt-1 break-words text-sm font-semibold text-slate-700">
                  {jobSiteName || 'À définir'}
                </p>
                <p className="mt-1 break-words text-sm text-slate-500">
                  {jobSiteAddress || 'À définir'}<br />
                  {jobSiteCity || 'À définir'}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Products Table */}
        <div className="p-5 sm:p-8">
          <h3 className="text-sm font-bold text-slate-400 uppercase tracking-widest mb-4">Détail des Menuiseries</h3>

          {/* ── Mobile: Card layout ──────────────────────────────── */}
          <div className="space-y-3 md:hidden">
            {commissionedItems.map((item) => {
              if (item.productId === 'text-only') {
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-amber-200 bg-amber-50/70 p-4"
                  >
                    <div className="flex items-start gap-3">
                      <div className="rounded-xl bg-white p-2 text-amber-600 shadow-sm">
                        <FileText size={18} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-black uppercase tracking-widest text-amber-700">
                          Texte seul
                        </p>
                        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
                          {item.textContent || '...'}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              }

              const calc = calculateItemPrice(item);
              const petitsBoisConfig = getPetitsBoisConfig(item);
              const linePricing = getItemPricingSummary(item, calc);
              // Volet monobloc à prix séparé : la carte affiche la part menuiserie,
              // le volet suit sur sa propre sous-ligne (total de la ligne inchangé).
              const voletSplit = splitVoletMonoblocPricing(item, calc, linePricing);
              const pricing = voletSplit ? { ...linePricing, ...voletSplit.menuiserie } : linePricing;
              const rowCalc = voletSplit ? { ...calc, ...voletSplit.menuiserie } : calc;
              const priceEditors = getPriceEditors(item);
              return (
                <div key={item.id} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="flex gap-3 p-3">
                    {/* Visual */}
                    <div className="shrink-0">
                      {item.productId === 'gestion-dechets' ? (
                        <div className="w-12 h-12 bg-green-50 border border-green-100 rounded-xl flex items-center justify-center">
                          <WasteRecycleIcon size={20} className="text-green-600" />
                        </div>
                      ) : item.productId === 'remise-commerciale' ? (
                        <div className="w-12 h-12 bg-rose-50 border border-rose-100 rounded-xl flex items-center justify-center">
                          <RemiseCommercialeIcon size={20} className="text-rose-500" />
                        </div>
                      ) : item.customImage ? (
                        <div className="relative w-12 h-12 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center overflow-hidden">
                          {item.customImage ? (
                            <Image
                              src={item.customImage}
                              alt="Aperçu du produit personnalisé"
                              fill
                              unoptimized
                              sizes="48px"
                              className={
                                item.productId === 'custom-product'
                                  ? 'object-cover'
                                  : 'object-contain'
                              }
                            />
                          ) : (
                            <Package size={20} className="text-slate-300" />
                          )}
                        </div>
                      ) : item.productId === 'custom-product' ? (
                        <div className="relative w-12 h-12 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center overflow-hidden">
                          <Package size={20} className="text-slate-300" />
                        </div>
                      ) : SPARE_PART_PRODUCT_IDS.has(item.productId) ? (
                        <div className="relative w-12 h-12 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center overflow-hidden">
                          <Cog size={20} className="text-slate-300" />
                        </div>
                      ) : (
                        <MenuiserieVisual
                          sheetName={item.sheetName}
                          width={item.widthMm}
                          height={item.heightMm}
                          options={{
                            isComposite: item.isComposite,
                            compositeFrame: item.compositeFrame,
                            composition: item.compositionTree ?? item.composition,
                            colorOption: item.colorOption,
                            glazingId: item.glazingOption?.id,
                            petitsBoisH: petitsBoisConfig.petitsBoisH,
                            petitsBoisV: petitsBoisConfig.petitsBoisV,
                            petitsBoisType: petitsBoisConfig.petitsBoisType,
                            panneauDecoratif: item.panneauDecoratif,
                            hasSousBassement: item.hasSousBassement,
                            sousBassementHeight: item.sousBassementHeight,
                            hasTraverse: item.hasTraverse,
                            traverseHeights: item.traverseHeights,
                            traverseHeight: item.traverseHeight,
                            sashOptions: item.sashOptions,
                            productId: item.productId,
                            openingDirection: item.openingDirection,
                            handleHeightMm: item.handleHeightMm,
                            svgColor: item.svgColor,
                            voletMonobloc: item.voletMonobloc,
                            voletMonoblocManoeuvre: item.voletMonoblocManoeuvre,
                            voletMonoblocCouleur: item.voletMonoblocCouleur,
                            cintrageType: item.cintrageType,
                            cintrageFlecheMm: item.cintrageFlecheMm,
                          }}
                          className="w-12 h-12 shrink-0 bg-white border-slate-100 p-0.5"
                        />
                      )}
                    </div>

                    {/* Info */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <p className="font-bold text-slate-900 text-sm flex min-w-0 flex-wrap items-center gap-1.5">
                          {item.productId === 'gestion-dechets' && <WasteRecycleIcon size={12} className="text-green-500 shrink-0" />}
                          {item.productId === 'remise-commerciale' && <RemiseCommercialeIcon size={12} className="text-rose-500 shrink-0" />}
                          <span className="truncate">{getDisplayProductLabel(item.productLabel)}</span>
                          
                          {item.repere && (
                            <span className="italic text-slate-400 text-[10px] shrink-0">{item.repere}</span>
                          )}
                        </p>
                        <div className="shrink-0">
                          <EditablePrice value={Math.abs(rowCalc.totalLine)} {...priceEditors.main(true)}>
                            <PriceStack
                              finalValue={rowCalc.totalLine}
                              originalValue={pricing.hasDiscount ? pricing.originalLineHT : null}
                              emphasis="strong"
                            />
                          </EditablePrice>
                        </div>
                      </div>

                      {/* Dimensions + Qty */}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                        {item.productId !== 'gestion-dechets' && item.productId !== 'custom-product' && (
                          <span className="bg-slate-100 rounded px-1.5 py-0.5 font-semibold text-slate-600">
                            {item.hasDimensions === false
                              ? item.dimensionLabel || 'Accessoire'
                              : `L${item.widthMm} × H${item.heightMm}`}
                          </span>
                        )}
                        <span>Qté : <strong>{item.quantity}</strong></span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-slate-400">PU</span>
                          <EditablePrice value={Math.abs(rowCalc.unitPriceAfterDiscount)} {...priceEditors.main(false)}>
                            <PriceStack
                              finalValue={rowCalc.unitPriceAfterDiscount}
                              originalValue={pricing.hasDiscount ? pricing.originalUnitHT : null}
                              align="left"
                              emphasis="compact"
                            />
                          </EditablePrice>
                        </div>
                        {isMultiTva && (
                          <div className="flex items-center gap-1 ml-auto shrink-0 animate-in fade-in slide-in-from-right-2">
                            <span className="font-bold text-slate-400">TVA</span>
                            <select
                              value={item.tvaRate ?? tvaRate}
                              onChange={(e) => updateItem({ ...item, tvaRate: Number(e.target.value) })}
                              className="text-[10px] border border-slate-200 rounded px-1.5 py-1 bg-white font-bold text-slate-700 outline-none hover:border-orange-500 transition-colors cursor-pointer"
                            >
                              <option value={0}>0%</option>
                              <option value={5.5}>5.5%</option>
                              <option value={10}>10%</option>
                              <option value={20}>20%</option>
                            </select>
                          </div>
                        )}
                      </div>
                      {(() => {
                        const tvaCorrection = getItemTvaCorrection(item, tvaRate);
                        return tvaCorrection.wasCorrected ? (
                          <p
                            className="mt-1 text-[10px] font-bold text-amber-600"
                            title={tvaCorrection.evaluation?.message || ''}
                          >
                            ⚠ TVA appliquée à {formatTvaRateLabel(tvaCorrection.rate)} (seuil 5,5&nbsp;% non vérifié)
                          </p>
                        ) : null;
                      })()}
                    </div>
                  </div>

                  {/* Designation — editable */}
                    <div className="border-t border-slate-100 px-3 py-2 group">
                      {editingDesignationId === item.id ? (
                        <div className="space-y-2">
                          <textarea
                            value={tempDesignation}
                            onChange={(e) => setTempDesignation(e.target.value)}
                            className="w-full text-[11px] text-slate-600 bg-white border border-orange-500 rounded-lg p-2 outline-none min-h-[80px] leading-relaxed"
                            autoFocus
                          />
                          <div className="flex gap-2 justify-end">
                            <button
                              onClick={() => setEditingDesignationId(null)}
                              className="px-2 py-1 text-[10px] font-bold text-slate-500 hover:bg-slate-100 rounded"
                            >Annuler</button>
                            <button
                              onClick={() => handleSaveEdit(item)}
                              className="px-2 py-1 text-[10px] font-bold bg-orange-500 text-white hover:bg-orange-600 rounded flex items-center gap-1"
                            ><Check size={10} />Valider</button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <p
                              className={`break-words text-[10px] italic leading-relaxed text-slate-500 ${
                                item.remise > 0 ? 'whitespace-pre-wrap' : 'line-clamp-2'
                              }`}
                            >
                              {buildDesignationWithDiscount(
                                getRecapDesignation(item, calc, pricing),
                                item,
                                pricing
                              ) || '...'}
                            </p>
                            <SuggestedOptionsNote
                              item={item}
                              enabled={quoteSettings?.showSuggestedOptions}
                              boxLine={boxSuggestionLines.get(item.id)}
                              className="mt-1 text-[10px]"
                            />
                          </div>
                          <button
                            onClick={() => handleStartEdit(item)}
                            className="shrink-0 p-1 text-slate-400 hover:text-orange-500 rounded"
                          ><Pencil size={11} /></button>
                        </div>
                      )}
                    </div>

                  {/* Sous-ligne « volet monobloc » (prix séparé) */}
                  {voletSplit && (() => {
                    const [voletTitle, ...voletDetails] = resolveVoletMonoblocLineDesignation(item).split('\n');
                    return (
                      <div className="flex items-start justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-3 py-2 text-xs">
                        {editingVoletId === item.id ? (
                          <div className="flex flex-1 flex-col gap-1.5">
                            <textarea
                              value={tempVoletText}
                              onChange={(e) => setTempVoletText(e.target.value)}
                              autoFocus
                              rows={3}
                              className="min-w-0 w-full rounded border border-orange-500 px-2 py-1 text-xs leading-relaxed outline-none"
                            />
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => handleSaveVolet(item)}
                                className="rounded p-1 text-orange-600 hover:bg-orange-50"
                                title="Valider"
                              ><Check size={12} /></button>
                              <button
                                onClick={() => setEditingVoletId(null)}
                                className="rounded px-1.5 py-1 text-[10px] font-bold text-slate-500 hover:bg-slate-100"
                              >Annuler</button>
                              {isVoletTextCustom(item) && (
                                <button
                                  onClick={() => handleResetVolet(item)}
                                  className="rounded px-1.5 py-1 text-[10px] font-bold text-slate-500 hover:bg-slate-100"
                                  title="Revenir à la désignation automatique du volet"
                                >Texte automatique</button>
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="min-w-0 flex-1 font-semibold text-slate-600">
                            <span className="flex items-center gap-1.5">
                              {voletTitle} × {item.quantity}
                              <button
                                onClick={() => handleStartEditVolet(item)}
                                className="rounded p-0.5 text-slate-400 hover:text-orange-500"
                                title="Modifier la désignation du volet"
                              ><Pencil size={11} /></button>
                            </span>
                            {voletDetails.length > 0 && (
                              <span className="mt-0.5 block whitespace-pre-line text-[10px] font-normal leading-relaxed text-slate-400">
                                {voletDetails.join('\n')}
                              </span>
                            )}
                          </span>
                        )}
                        <div className="shrink-0">
                          <EditablePrice value={voletSplit.volet.totalLine} {...priceEditors.volet(true)}>
                            <PriceStack
                              finalValue={voletSplit.volet.totalLine}
                              originalValue={voletSplit.volet.hasDiscount ? voletSplit.volet.originalLineHT : null}
                              emphasis="compact"
                            />
                          </EditablePrice>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Pose sub-row (libellé renommable) */}
                  {item.includePose && (
                    <div className="flex justify-between items-start gap-2 border-t border-slate-100 bg-slate-50/50 px-3 py-2 text-xs">
                      {editingPoseId === item.id ? (
                        <div className="flex flex-1 flex-col gap-1.5">
                          <textarea
                            value={tempPoseLabel}
                            onChange={(e) => setTempPoseLabel(e.target.value)}
                            autoFocus
                            rows={4}
                            className="min-w-0 w-full rounded border border-orange-500 px-2 py-1 text-xs leading-relaxed outline-none"
                          />
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleSavePose(item)}
                              className="rounded p-1 text-orange-600 hover:bg-orange-50"
                              title="Valider"
                            ><Check size={12} /></button>
                            <button
                              onClick={() => setEditingPoseId(null)}
                              className="rounded px-1.5 py-1 text-[10px] font-bold text-slate-500 hover:bg-slate-100"
                            >Annuler</button>
                            {isPoseTextCustom(item) && (
                              <button
                                onClick={() => handleResetPose(item)}
                                className="rounded px-1.5 py-1 text-[10px] font-bold text-slate-500 hover:bg-slate-100"
                                title="Revenir au libellé et au détail automatiques"
                              >Texte automatique</button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <span className="min-w-0 flex-1 font-semibold text-slate-600">
                          <span className="flex items-center gap-1.5">
                            {getPoseLabel(item)} × {item.quantity}
                            <button
                              onClick={() => handleStartEditPose(item)}
                              className="rounded p-0.5 text-slate-400 hover:text-orange-500"
                              title="Modifier le texte de la pose"
                            ><Pencil size={11} /></button>
                          </span>
                          {getPoseDescription(item) && (
                            <span className="mt-0.5 block whitespace-pre-line text-[10px] font-normal leading-relaxed text-slate-400">
                              {getPoseDescription(item)}
                            </span>
                          )}
                        </span>
                      )}
                      <span className="shrink-0">
                        <EditablePrice value={calc.posePrice * item.quantity} {...priceEditors.pose(true)}>
                          <span className="font-black text-slate-900">{(calc.posePrice * item.quantity).toFixed(2)} €</span>
                        </EditablePrice>
                      </span>
                    </div>
                  )}

                  {/* Option badges */}
                  <div className="flex flex-wrap gap-1.5 px-3 pb-2">
                    {item.colorOption?.id !== 'blanc' && (
                      <span className="text-[9px] px-1.5 py-0.5 bg-slate-100 rounded text-slate-500">{item.colorOption?.label}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* ── Desktop: Table layout ────────────────────────────── */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b-2 border-slate-100">
                  <th className="py-3 px-4 text-xs font-bold text-slate-500 uppercase tracking-wider w-2/5">Désignation</th>
                  <th className="py-3 px-4 text-xs font-bold text-slate-500 uppercase tracking-wider text-center">Dimensions</th>
                  <th className="py-3 px-4 text-xs font-bold text-slate-500 uppercase tracking-wider text-center">Qté</th>
                  <th className="py-3 px-4 text-xs font-bold text-slate-500 uppercase tracking-wider text-right">PU HT</th>
                  {isMultiTva && <th className="py-3 px-4 text-xs font-bold text-slate-500 uppercase tracking-wider text-center animate-in fade-in w-[110px]">TVA %</th>}
                  <th className="py-3 px-4 text-xs font-bold text-slate-500 uppercase tracking-wider text-right">Total HT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {commissionedItems.map((item) => {
                  if (item.productId === 'text-only') {
                    return (
                      <tr key={item.id} className="bg-amber-50/70">
                        <td colSpan={isMultiTva ? 6 : 5} className="px-4 py-4">
                          <div className="flex items-start gap-3">
                            <div className="rounded-xl bg-white p-2 text-amber-600 shadow-sm">
                              <FileText size={18} />
                            </div>
                            <div className="min-w-0">
                              <p className="text-[11px] font-black uppercase tracking-widest text-amber-700">
                                Texte seul
                              </p>
                              <div className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
                                {item.textContent || '...'}
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  const calc = calculateItemPrice(item);
                  const linePricing = getItemPricingSummary(item, calc);
                  // Volet monobloc à prix séparé : part menuiserie sur la ligne, volet en sous-ligne.
                  const voletSplit = splitVoletMonoblocPricing(item, calc, linePricing);
                  const pricing = voletSplit ? { ...linePricing, ...voletSplit.menuiserie } : linePricing;
                  const rowCalc = voletSplit ? { ...calc, ...voletSplit.menuiserie } : calc;
                  const petitsBoisConfig = getPetitsBoisConfig(item);
                  const priceEditors = getPriceEditors(item);
                  return (
                    <React.Fragment key={item.id}>
                      <tr className="hover:bg-slate-50/50 transition-colors">
                        <td className="py-4 px-4">
                          <div className="flex items-start gap-3">
                            {item.productId === 'gestion-dechets' ? (
                              <div className="w-14 h-14 shrink-0 bg-green-50 border border-green-100 rounded-xl flex items-center justify-center">
                                <WasteRecycleIcon size={24} className="text-green-600" />
                              </div>
                            ) : item.productId === 'remise-commerciale' ? (
                              <div className="w-14 h-14 shrink-0 bg-rose-50 border border-rose-100 rounded-xl flex items-center justify-center">
                                <RemiseCommercialeIcon size={24} className="text-rose-500" />
                              </div>
                            ) : item.customImage ? (
                              <div className="relative w-14 h-14 shrink-0 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center overflow-hidden">
                                {item.customImage ? (
                                  <Image
                                    src={item.customImage}
                                    alt="Aperçu du produit personnalisé"
                                    fill
                                    unoptimized
                                    sizes="56px"
                                    className={
                                      item.productId === 'custom-product'
                                        ? 'object-cover'
                                        : 'object-contain'
                                    }
                                  />
                                ) : (
                                  <Package size={24} className="text-slate-300" />
                                )}
                              </div>
                            ) : item.productId === 'custom-product' ? (
                              <div className="relative w-14 h-14 shrink-0 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center overflow-hidden">
                                <Package size={24} className="text-slate-300" />
                              </div>
                            ) : SPARE_PART_PRODUCT_IDS.has(item.productId) ? (
                              <div className="relative w-14 h-14 shrink-0 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center overflow-hidden">
                                <Cog size={24} className="text-slate-300" />
                              </div>
                            ) : (
                              <MenuiserieVisual
                                sheetName={item.sheetName}
                                width={item.widthMm}
                                height={item.heightMm}
                                options={{
                                  isComposite: item.isComposite,
                                  compositeFrame: item.compositeFrame,
                            composition: item.compositionTree ?? item.composition,
                                  colorOption: item.colorOption,
                                  glazingId: item.glazingOption?.id,
                                  petitsBoisH: petitsBoisConfig.petitsBoisH,
                                  petitsBoisV: petitsBoisConfig.petitsBoisV,
                                  petitsBoisType: petitsBoisConfig.petitsBoisType,
                                  panneauDecoratif: item.panneauDecoratif,
                                  hasSousBassement: item.hasSousBassement,
                                  sousBassementHeight: item.sousBassementHeight,
                                  hasTraverse: item.hasTraverse,
                                  traverseHeights: item.traverseHeights,
                                  traverseHeight: item.traverseHeight,
                                  sashOptions: item.sashOptions,
                                  productId: item.productId,
                                  openingDirection: item.openingDirection,
                                  handleHeightMm: item.handleHeightMm,
                                  svgColor: item.svgColor,
                                  voletMonobloc: item.voletMonobloc,
                                  voletMonoblocManoeuvre: item.voletMonoblocManoeuvre,
                                  voletMonoblocCouleur: item.voletMonoblocCouleur,
                                  cintrageType: item.cintrageType,
                                  cintrageFlecheMm: item.cintrageFlecheMm,
                                }}
                                className="w-14 h-14 shrink-0 bg-white border-slate-100 p-1"
                              />
                            )}
                            <div className="min-w-0">
                              <p className="flex min-w-0 items-center gap-1.5 text-sm font-bold text-slate-900">
                                {item.productId === 'gestion-dechets' && (
                                  <WasteRecycleIcon size={14} className="text-green-500 shrink-0" />
                                )}
                                {item.productId === 'remise-commerciale' && (
                                  <RemiseCommercialeIcon size={14} className="text-rose-500 shrink-0" />
                                )}
                                <span className="min-w-0 truncate">{getDisplayProductLabel(item.productLabel)}</span>
                                
                                {item.repere && (
                                  <span className="italic text-slate-500 text-[10px] bg-slate-100 px-2.5 py-0.5 rounded-full border border-slate-200 shrink-0 font-medium tracking-tight">
                                    {item.repere}
                                  </span>
                                )}
                              </p>
                              {item.productId === 'gestion-dechets' && (
                                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
                                  <span className="text-green-600 font-medium">Surface traitée : {item.totalSurface?.toFixed(2)} m² • {calc.weight?.toFixed(0)} kg estimé</span>
                                </div>
                              )}
                                <div className="mt-2 group relative">
                                  {editingDesignationId === item.id ? (
                                    <div className="space-y-2 animate-in fade-in duration-200">
                                      <textarea
                                        value={tempDesignation}
                                        onChange={(e) => setTempDesignation(e.target.value)}
                                        className="w-full text-xs text-slate-600 bg-white border border-orange-500 rounded-lg p-3 outline-none shadow-sm min-h-[100px] leading-relaxed"
                                        autoFocus
                                      />
                                      <div className="flex gap-2 justify-end">
                                        <button
                                          onClick={() => setEditingDesignationId(null)}
                                          className="px-3 py-1.5 text-[10px] font-bold text-slate-500 hover:bg-slate-100 rounded-md transition-colors"
                                        >
                                          Annuler
                                        </button>
                                        <button
                                          onClick={() => handleSaveEdit(item)}
                                          className="px-3 py-1.5 text-[10px] font-bold bg-orange-500 text-white hover:bg-orange-600 rounded-md transition-all shadow-sm flex items-center gap-1.5"
                                        >
                                          <Check size={12} />
                                          Valider
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="space-y-1">
                                      <div className="flex items-start justify-between gap-4">
                                        <div className="min-w-0 flex-1 break-words text-[11px] italic leading-relaxed text-slate-500 whitespace-pre-wrap">
                                          {buildDesignationWithDiscount(
                                            getRecapDesignation(item, calc, pricing),
                                            item,
                                            pricing
                                          ) || 'Désignation en cours...'}
                                          <SuggestedOptionsNote
                                            item={item}
                                            enabled={quoteSettings?.showSuggestedOptions}
                                            boxLine={boxSuggestionLines.get(item.id)}
                                            className="mt-1.5"
                                          />
                                        </div>
                                        <button
                                          onClick={() => handleStartEdit(item)}
                                          className="p-1 px-2 text-slate-400 hover:text-orange-500 hover:bg-orange-50 border border-transparent hover:border-orange-200 rounded transition-all opacity-0 group-hover:opacity-100 flex items-center gap-1.5 shrink-0"
                                          title="Modifier la désignation"
                                        >
                                          <Pencil size={12} />
                                          <span className="text-[10px] font-bold">Modifier</span>
                                        </button>
                                      </div>
                                      
                                      {/* Mini badges below for visual confirmation of options */}
                                      <div className="flex flex-wrap gap-2 mt-2">
                                        {item.isComposite &&
                                          getCompositeModuleCount(item.compositionTree ?? item.composition, item.modules) > 0 && (
                                          <span className="text-[9px] px-1.5 py-0.5 bg-orange-50 rounded text-orange-600 font-bold">
                                            {formatCompositeModules(item.compositionTree ?? item.composition ?? item.modules)}
                                          </span>
                                        )}
                                        {item.colorOption?.id !== 'blanc' && (
                                          <span className="text-[9px] px-1.5 py-0.5 bg-slate-100 rounded text-slate-500">{item.colorOption?.label}</span>
                                        )}
                                        {item.includePose && (
                                          <span className="text-[9px] px-1.5 py-0.5 bg-green-50 rounded text-green-600 font-bold">Pose incluse</span>
                                        )}
                                        {priceEditors.isAdjusted && (
                                          <span
                                            className="text-[9px] px-1.5 py-0.5 bg-orange-50 rounded text-orange-600 font-bold"
                                            title="Prix modifié à la main (ajustement net ou prix saisi)"
                                          >
                                            Prix ajusté
                                          </span>
                                        )}
                                        {(() => {
                                          const tvaCorrection = getItemTvaCorrection(item, tvaRate);
                                          return tvaCorrection.wasCorrected ? (
                                            <span
                                              className="text-[9px] px-1.5 py-0.5 bg-amber-50 rounded text-amber-600 font-bold"
                                              title={tvaCorrection.evaluation?.message || ''}
                                            >
                                              ⚠ TVA {formatTvaRateLabel(tvaCorrection.rate)} (seuil 5,5% non vérifié)
                                            </span>
                                          ) : null;
                                        })()}
                                      </div>
                                    </div>
                                  )}
                                </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-4 px-4 text-center">
                          <div className="space-y-1">
                            <span className="inline-block px-2.5 py-1 bg-slate-100 rounded-md text-xs font-bold text-slate-600">
                              {item.productId === 'gestion-dechets'
                                ? 'Service'
                                : item.productId === 'custom-product'
                                  ? 'Produit/Service'
                                  : item.hasDimensions === false
                                    ? item.dimensionLabel || 'Accessoire'
                                    : `L${item.widthMm} × H${item.heightMm}`}
                            </span>
                            
                            {item.isComposite &&
                              getCompositeModuleCount(item.compositionTree ?? item.composition, item.modules) > 0 && (
                              <p className="text-[10px] font-semibold text-slate-500">
                                {getCompositeModuleCount(item.compositionTree ?? item.composition, item.modules)} modules
                              </p>
                            )}
                          </div>
                        </td>
                        <td className="py-4 px-4 text-center font-semibold text-slate-700 text-sm">
                          {item.quantity}
                        </td>
                        <td className="py-4 px-4 text-right text-sm">
                          <EditablePrice value={Math.abs(rowCalc.unitPriceAfterDiscount)} {...priceEditors.main(false)}>
                            <PriceStack
                              finalValue={rowCalc.unitPriceAfterDiscount}
                              originalValue={pricing.hasDiscount ? pricing.originalUnitHT : null}
                              emphasis="compact"
                            />
                          </EditablePrice>
                        </td>
                        {isMultiTva && (
                          <td className="py-4 px-4 text-center animate-in fade-in">
                            <select
                              value={item.tvaRate ?? tvaRate}
                              onChange={(e) => updateItem({ ...item, tvaRate: Number(e.target.value) })}
                              className="w-full cursor-pointer text-xs font-bold text-slate-600 border border-slate-200 rounded-lg px-2 py-1.5 outline-none hover:border-orange-400 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 transition-colors bg-white shadow-sm"
                            >
                              <option value={0}>0%</option>
                              <option value={5.5}>5.5%</option>
                              <option value={10}>10%</option>
                              <option value={20}>20%</option>
                            </select>
                          </td>
                        )}
                        <td className="py-4 px-4 text-right">
                          <EditablePrice value={Math.abs(rowCalc.totalLine)} {...priceEditors.main(true)}>
                            <PriceStack
                              finalValue={rowCalc.totalLine}
                              originalValue={pricing.hasDiscount ? pricing.originalLineHT : null}
                              emphasis="strong"
                            />
                          </EditablePrice>
                        </td>
                      </tr>
                      {voletSplit && (
                        <tr className="bg-slate-50/30">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              <div className="w-14 shrink-0"></div>
                              {editingVoletId === item.id ? (
                                <div className="flex flex-1 flex-col gap-2">
                                  <textarea
                                    value={tempVoletText}
                                    onChange={(e) => setTempVoletText(e.target.value)}
                                    autoFocus
                                    rows={3}
                                    className="min-w-0 w-full rounded-lg border border-orange-500 px-2.5 py-1.5 text-sm leading-relaxed outline-none shadow-sm"
                                  />
                                  <div className="flex items-center gap-2">
                                    <button
                                      onClick={() => handleSaveVolet(item)}
                                      className="shrink-0 flex items-center gap-1 rounded-md bg-orange-500 px-2.5 py-1.5 text-[10px] font-bold text-white hover:bg-orange-600"
                                    >
                                      <Check size={12} /> Valider
                                    </button>
                                    <button
                                      onClick={() => setEditingVoletId(null)}
                                      className="shrink-0 rounded-md px-2 py-1.5 text-[10px] font-bold text-slate-500 hover:bg-slate-100"
                                    >
                                      Annuler
                                    </button>
                                    {isVoletTextCustom(item) && (
                                      <button
                                        onClick={() => handleResetVolet(item)}
                                        className="shrink-0 rounded-md px-2 py-1.5 text-[10px] font-bold text-slate-500 hover:bg-slate-100"
                                        title="Revenir à la désignation automatique du volet"
                                      >
                                        Texte automatique
                                      </button>
                                    )}
                                    <span className="text-[10px] text-slate-400">1re ligne : titre (en gras sur le devis).</span>
                                  </div>
                                </div>
                              ) : (
                                <div className="group flex flex-1 items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    {(() => {
                                      const [voletTitle, ...voletDetails] = resolveVoletMonoblocLineDesignation(item).split('\n');
                                      return (
                                        <>
                                          <p className="font-semibold text-slate-800 text-sm">{voletTitle}</p>
                                          {voletDetails.length > 0 && (
                                            <p className="whitespace-pre-line text-[11px] leading-relaxed text-slate-500">
                                              {voletDetails.join('\n')}
                                            </p>
                                          )}
                                        </>
                                      );
                                    })()}
                                  </div>
                                  <button
                                    onClick={() => handleStartEditVolet(item)}
                                    className="flex shrink-0 items-center gap-1.5 rounded border border-transparent p-1 px-2 text-slate-400 opacity-0 transition-all hover:border-orange-200 hover:bg-orange-50 hover:text-orange-500 group-hover:opacity-100"
                                    title="Modifier la désignation du volet"
                                  >
                                    <Pencil size={12} />
                                    <span className="text-[10px] font-bold">Modifier</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-center text-slate-400 text-xs">
                            -
                          </td>
                          <td className="py-3 px-4 text-center font-semibold text-slate-700 text-sm">
                            {item.quantity}
                          </td>
                          <td className="py-3 px-4 text-right text-sm">
                            <EditablePrice value={voletSplit.volet.unitPriceAfterDiscount} {...priceEditors.volet(false)}>
                              <PriceStack
                                finalValue={voletSplit.volet.unitPriceAfterDiscount}
                                originalValue={voletSplit.volet.hasDiscount ? voletSplit.volet.originalUnitHT : null}
                                emphasis="compact"
                              />
                            </EditablePrice>
                          </td>
                          {isMultiTva && <td className="py-3 px-4"></td>}
                          <td className="py-3 px-4 text-right">
                            <EditablePrice value={voletSplit.volet.totalLine} {...priceEditors.volet(true)}>
                              <PriceStack
                                finalValue={voletSplit.volet.totalLine}
                                originalValue={voletSplit.volet.hasDiscount ? voletSplit.volet.originalLineHT : null}
                                emphasis="strong"
                              />
                            </EditablePrice>
                          </td>
                        </tr>
                      )}
                      {item.includePose && (
                        <tr className="bg-slate-50/30">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              <div className="w-14 shrink-0"></div>
                              {editingPoseId === item.id ? (
                                <div className="flex flex-1 flex-col gap-2">
                                  <textarea
                                    value={tempPoseLabel}
                                    onChange={(e) => setTempPoseLabel(e.target.value)}
                                    autoFocus
                                    rows={4}
                                    className="min-w-0 w-full rounded-lg border border-orange-500 px-2.5 py-1.5 text-sm leading-relaxed outline-none shadow-sm"
                                  />
                                  <div className="flex items-center gap-2">
                                    <button
                                      onClick={() => handleSavePose(item)}
                                      className="shrink-0 flex items-center gap-1 rounded-md bg-orange-500 px-2.5 py-1.5 text-[10px] font-bold text-white hover:bg-orange-600"
                                    >
                                      <Check size={12} /> Valider
                                    </button>
                                    <button
                                      onClick={() => setEditingPoseId(null)}
                                      className="shrink-0 rounded-md px-2 py-1.5 text-[10px] font-bold text-slate-500 hover:bg-slate-100"
                                    >
                                      Annuler
                                    </button>
                                    {isPoseTextCustom(item) && (
                                      <button
                                        onClick={() => handleResetPose(item)}
                                        className="shrink-0 rounded-md px-2 py-1.5 text-[10px] font-bold text-slate-500 hover:bg-slate-100"
                                        title="Revenir au libellé et au détail automatiques"
                                      >
                                        Texte automatique
                                      </button>
                                    )}
                                    <span className="text-[10px] text-slate-400">1re ligne : libellé ; dessous : ce que la pose comprend.</span>
                                  </div>
                                </div>
                              ) : (
                                <div className="group flex flex-1 items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <p className="font-semibold text-slate-800 text-sm">
                                      {getPoseLabel(item)}
                                    </p>
                                    {getPoseDescription(item) && (
                                      <p className="whitespace-pre-line text-[11px] leading-relaxed text-slate-500">
                                        {getPoseDescription(item)}
                                      </p>
                                    )}
                                  </div>
                                  <button
                                    onClick={() => handleStartEditPose(item)}
                                    className="flex shrink-0 items-center gap-1.5 rounded border border-transparent p-1 px-2 text-slate-400 opacity-0 transition-all hover:border-orange-200 hover:bg-orange-50 hover:text-orange-500 group-hover:opacity-100"
                                    title="Modifier le texte de la pose"
                                  >
                                    <Pencil size={12} />
                                    <span className="text-[10px] font-bold">Modifier</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-center text-slate-400 text-xs">
                            -
                          </td>
                          <td className="py-3 px-4 text-center font-semibold text-slate-700 text-sm">
                            {item.quantity}
                          </td>
                          <td className="py-3 px-4 text-right text-sm text-slate-900 font-medium">
                            <EditablePrice value={calc.posePrice} {...priceEditors.pose(false)}>
                              {calc.posePrice.toFixed(2)} €
                            </EditablePrice>
                          </td>
                          {isMultiTva && <td className="py-3 px-4"></td>}
                          <td className="py-3 px-4 text-right font-black text-slate-900">
                            <EditablePrice value={calc.posePrice * item.quantity} {...priceEditors.pose(true)}>
                              {(calc.posePrice * item.quantity).toFixed(2)} €
                            </EditablePrice>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {!clientTypeKnown && (
          <div className="mx-5 mt-5 rounded-2xl border-2 border-amber-200 bg-amber-50 p-4 sm:mx-8">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <AlertTriangle size={18} className="shrink-0 text-amber-500" />
                <p className="text-sm font-bold text-amber-800">Type de client à confirmer</p>
              </div>
              <div className="flex gap-2">
                {[
                  { value: CLIENT_TYPES.PARTICULIER, label: 'Particulier' },
                  { value: CLIENT_TYPES.PROFESSIONNEL, label: 'Professionnel' },
                ].map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => handleChooseClientType(option.value)}
                    className="flex-1 rounded-xl border border-amber-300 bg-white px-4 py-2.5 text-sm font-bold text-amber-800 transition-all hover:border-orange-500 hover:text-orange-600 sm:flex-none"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {!taxValidation.isValid && (
          <div className="mx-5 mt-5 rounded-2xl border-2 border-red-200 bg-red-50 p-4 sm:mx-8">
            <div className="flex items-start gap-3">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-500" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-red-700">Régime de TVA à corriger</p>
                {taxValidation.errors.map((error) => (
                  <p key={error} className="text-xs leading-relaxed text-red-600">
                    {error}
                  </p>
                ))}
              </div>
            </div>
          </div>
        )}

        {taxValidation.warnings?.length > 0 && (
          <div className="mx-5 mt-5 rounded-2xl border-2 border-amber-200 bg-amber-50 p-4 sm:mx-8">
            <div className="flex items-start gap-3">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-500" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-amber-800">
                  Numéro de TVA du donneur d&apos;ordre à vérifier
                </p>
                {taxValidation.warnings.map((warning) => (
                  <p key={warning} className="text-xs leading-relaxed text-amber-700">
                    {warning}
                  </p>
                ))}
              </div>
            </div>
          </div>
        )}

        {showInsuranceAlert && (
          <div
            className={`mx-5 mt-5 rounded-2xl border-2 p-4 sm:mx-8 ${
              insuranceStatus.isExpired
                ? 'border-red-200 bg-red-50'
                : 'border-amber-200 bg-amber-50'
            }`}
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                size={18}
                className={`mt-0.5 shrink-0 ${
                  insuranceStatus.isExpired ? 'text-red-500' : 'text-amber-500'
                }`}
              />
              <div>
                <p
                  className={`text-sm font-bold ${
                    insuranceStatus.isExpired ? 'text-red-700' : 'text-amber-700'
                  }`}
                >
                  {insuranceStatus.isExpired
                    ? 'Attestation décennale EXPIRÉE'
                    : `Attestation décennale : expiration le ${insuranceStatus.endDateLabel}`}
                </p>
                <p
                  className={`mt-1 text-xs leading-relaxed ${
                    insuranceStatus.isExpired ? 'text-red-600' : 'text-amber-600'
                  }`}
                >
                  Ce devis comprend une pose : l&apos;attestation décennale mentionnée sur
                  le devis {insuranceStatus.isExpired ? 'est expirée' : 'expire bientôt'}.
                  Mettez à jour la période du contrat dans l&apos;onglet Paramètres après
                  renouvellement auprès de l&apos;assureur.
                </p>
              </div>
            </div>
          </div>
        )}

        <QuoteCommercialTerms
          quoteSettings={quoteSettings}
          onChange={setQuoteSettings}
          totals={totals}
          totalTTC={totals.totalTTC}
          cartItems={cartItems}
          onUpdateItem={updateItem}
        />

        {/* TVA Selection & Totals Section */}
        <div className="bg-slate-50 p-5 sm:p-8 border-t border-slate-100 flex flex-col lg:flex-row gap-6 sm:gap-8">
          {/* TVA Selector */}
          <div className="flex-1 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest">Type de TVA</h4>
              <button
                type="button"
                onClick={() => setIsMultiTva(!isMultiTva)}
                className="flex items-center gap-2 px-3 py-1.5 rounded-full border border-slate-200 bg-white hover:bg-slate-50 transition-all focus:outline-none"
              >
                <span className={`text-xs font-bold ${isMultiTva ? 'text-orange-500' : 'text-slate-500'}`}>TVA par ligne</span>
                <div
                  className={`relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors duration-200 ease-in-out ${
                    isMultiTva ? 'bg-orange-500' : 'bg-slate-200'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none inline-block h-3 w-3 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      isMultiTva ? 'translate-x-1.5' : '-translate-x-1.5'
                    }`}
                  />
                </div>
              </button>
            </div>
            
            {!isMultiTva && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 animate-in fade-in slide-in-from-top-2 duration-300">
                {[
                  { value: 0, label: '0%', sub: 'Autoliquidation' },
                  { value: 5.5, label: '5.5%', sub: 'Réduit' },
                  { value: 10, label: '10%', sub: 'Rénovation' },
                  { value: 20, label: '20%', sub: 'Normal' }
                ].map((rate) => (
                  <button
                    key={rate.value}
                    onClick={() => setTvaRate(rate.value)}
                    className={`flex flex-col items-center justify-center p-3 rounded-xl border-2 transition-all ${
                      tvaRate === rate.value
                        ? 'border-orange-500 bg-orange-50 text-orange-600 shadow-sm'
                        : 'border-slate-200 bg-white text-slate-400 hover:border-slate-300'
                    }`}
                  >
                    <span className="text-sm font-black">{rate.label}</span>
                    <span className="text-[10px] uppercase font-bold opacity-60">{rate.sub}</span>
                  </button>
                ))}
              </div>
            )}
            
            {totals.hasZeroVat && (
              <div className="p-4 bg-orange-100/50 border border-orange-200 rounded-xl animate-in fade-in duration-300">
                <p className="text-xs text-orange-700 font-bold leading-relaxed italic">
                  &quot;{AUTOLIQUIDATION_MENTION}&quot;
                </p>
                <p className="text-[10px] text-orange-600 mt-1 uppercase font-bold tracking-tight">Mention légale obligatoire (Sous-traitance)</p>
              </div>
            )}

            {totals.hasReducedVat && (
              <div className={`p-4 rounded-xl border-2 transition-all animate-in fade-in duration-300 ${certifyTva ? 'bg-green-50 border-green-200 text-green-700' : 'bg-orange-50 border-orange-200 text-orange-700'}`}>
                <label className="flex items-start gap-3 cursor-pointer group">
                  <div className="relative mt-0.5">
                    <input 
                      type="checkbox" 
                      className="peer sr-only" 
                      checked={certifyTva}
                      onChange={(e) => setCertifyTva(e.target.checked)}
                    />
                    <div className="h-5 w-5 border-2 border-slate-300 rounded-md bg-white transition-all peer-checked:bg-green-500 peer-checked:border-green-500 group-hover:border-slate-400"></div>
                    <CheckCircle className="absolute inset-0 m-auto text-white opacity-0 transition-opacity peer-checked:opacity-100" size={12} />
                  </div>
                  <div className="flex-1">
                    <p className="text-sm font-bold leading-tight">CERTIFICATION POUR L&rsquo;APPLICATION DES TAUX RÉDUITS DE TVA</p>
                    <p className="text-[11px] mt-1 leading-relaxed opacity-90">
                      Le client certifie que les travaux prévus au présent devis concernent des locaux affectés à l&rsquo;habitation et achevés depuis plus de deux ans et que, sur une période de deux ans au plus, ils ne concourent pas à la production d&rsquo;un immeuble neuf ni à une augmentation de plus de 10&nbsp;% de la surface de plancher existante. Pour les prestations soumises à la TVA à 5,5&nbsp;%, il certifie également qu&rsquo;elles constituent des travaux de rénovation énergétique. La signature du présent devis vaut certification de ces déclarations.
                    </p>
                  </div>
                </label>
              </div>
            )}
          </div>

          {/* Totals Section */}
          <div className="w-full lg:w-80 space-y-3">
            {totals.hasDiscount && (
              <>
                <div className="flex justify-between items-center text-sm">
                  <span className="text-slate-400 font-semibold">Total HT avant remise</span>
                  <span className="font-bold text-slate-400 line-through">
                    {totals.originalTotalHT.toFixed(2)} €
                  </span>
                </div>
                <div className="flex justify-between items-center text-sm">
                  <span className="text-orange-500 font-semibold">Remise</span>
                  <span className="font-bold text-orange-500">
                    - {totals.discountTotal.toFixed(2)} €
                  </span>
                </div>
              </>
            )}
            <div className="flex justify-between items-center text-sm">
              <span className="text-slate-500 font-semibold">Total HT</span>
              <span className="font-bold text-slate-900">{totals.totalHT.toFixed(2)} €</span>
            </div>
            
            {totals.activeVatBuckets?.length > 1 ? (
              totals.activeVatBuckets.map((bucket) => (
                <div key={bucket.rate} className="flex justify-between items-center text-sm pb-1 border-b border-slate-100 last:border-b-0 animate-in fade-in duration-300">
                  <span className="text-slate-500 font-semibold">TVA ({formatTvaRateLabel(bucket.rate)})</span>
                  <span className="font-bold text-slate-900">{bucket.tva.toFixed(2)} €</span>
                </div>
              ))
            ) : (
              <div className="flex justify-between items-center text-sm pb-3 border-b border-slate-200">
                <span className="text-slate-500 font-semibold">{totals.vatSummaryLabel || `TVA (${tvaRate}%)`}</span>
                <span className="font-bold text-slate-900">{totals.tva.toFixed(2)} €</span>
              </div>
            )}

            {totals.activeVatBuckets?.length > 1 && (
              <div className="flex justify-between items-center text-sm pb-3 border-b border-slate-200 pt-2 animate-in fade-in duration-300">
                <span className="text-slate-500 font-bold">Total TVA</span>
                <span className="font-bold text-slate-900">{totals.tva.toFixed(2)} €</span>
              </div>
            )}

            <div className="flex justify-between items-end pt-1">
              <div className="space-y-0.5">
                <span className="block text-sm font-bold text-slate-900">
                  {autoliquidation ? AUTOLIQUIDATION_TOTAL_LABEL : 'Net à payer TTC'}
                </span>
                <span className="block text-[10px] text-slate-400 uppercase tracking-wider">
                  {autoliquidation
                    ? AUTOLIQUIDATION_VAT_VALUE
                    : totals.activeVatBuckets?.length > 1
                      ? 'TVA Mixte'
                      : `TVA à ${tvaRate}%`}
                </span>
              </div>
              <span className="text-2xl font-black text-orange-500">
                {(autoliquidation ? totals.totalHT : totals.totalTTC).toFixed(2)} €
              </span>
            </div>
          </div>
        </div>
        </div>

        {/* Pose Safety Alert — positioned just before action buttons for maximum visibility */}
        {poseSafety && poseSafety.missing?.length > 0 && (
          <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 shadow-md animate-in fade-in slide-in-from-bottom-2 duration-300">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-200 text-amber-800">
                <AlertTriangle size={20} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-black text-amber-950">
                  ⚠️ Pose détectée — Éléments manquants
                </p>
                <p className="mt-1 break-words text-sm leading-6 text-amber-900">
                  Il manque : <strong>{poseSafety.missing.map((item) => item.label).join(' et ')}</strong>.
                  Ajoutez-les avant de valider pour un devis complet.
                </p>
              </div>
              <button
                type="button"
                onClick={onDismissPoseSafety}
                className="rounded-lg p-1.5 text-amber-700 transition hover:bg-amber-200"
                aria-label="Ne pas ajouter ces services"
              >
                <X size={16} />
              </button>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onAddMissingPoseServices}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-amber-700"
              >
                <Plus size={14} />
                Ajouter au devis
              </button>
              <button
                type="button"
                onClick={onDismissPoseSafety}
                className="inline-flex items-center justify-center rounded-xl border border-amber-200 bg-white px-4 py-2.5 text-sm font-bold text-amber-800 transition hover:bg-amber-100"
              >
                Ne pas ajouter
              </button>
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <button
            onClick={onGoBack}
            disabled={isGeneratingPdf}
            className={`w-full sm:w-auto px-6 py-3 text-sm font-semibold border rounded-full shadow-sm transition-all font-bold ${
              isGeneratingPdf
                ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                : 'text-slate-500 hover:text-slate-700 bg-white border-slate-200 hover:shadow hover:bg-slate-50'
            }`}
          >
            Retourner au panier
          </button>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center sm:gap-3">
            {pdfGenerated && (
              <button
                onClick={() => requestQuoteAction('again')}
                disabled={isGenerateDisabled || isGeneratingPdf}
                className={`w-full sm:w-auto flex items-center justify-center gap-2 px-6 py-3 text-sm font-bold rounded-full transition-all duration-200 border ${
                  isGenerateDisabled || isGeneratingPdf
                    ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Download size={18} />
                {isGeneratingPdf ? 'Generation en cours...' : 'Telecharger a nouveau'}
              </button>
            )}
            <button
              onClick={() => requestQuoteAction('pdf')}
              disabled={isGenerateDisabled || isGeneratingPdf}
              className={`w-full sm:w-auto flex items-center justify-center gap-2 px-8 py-3 text-sm font-bold rounded-full transition-all duration-200 shadow-lg transform hover:-translate-y-0.5 active:translate-y-0 ${
                isGenerateDisabled || isGeneratingPdf
                  ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
                  : 'bg-orange-500 hover:bg-orange-600 text-white shadow-orange-500/30'
              }`}
            >
              <Download size={18} />
              {isGeneratingPdf ? 'Generation en cours...' : 'Valider & Generer PDF'}
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-sm font-black uppercase tracking-[0.18em] text-slate-500">
                Envoi direct
              </p>
              <h3 className="mt-1 text-lg font-black text-slate-900">
                Envoyer le devis depuis le récapitulatif
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                Le devis est enregistré, généré puis envoyé au client en une seule action.
              </p>
            </div>
            {!canSendQuoteDirectly && directSendHint && (
              <p className="text-sm font-semibold text-amber-600">{directSendHint}</p>
            )}
          </div>

          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => requestQuoteAction('email')}
              disabled={isDirectSendDisabled}
              className={`inline-flex w-full items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-bold transition ${
                isDirectSendDisabled
                  ? 'cursor-not-allowed bg-slate-100 text-slate-400'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              {isSendingDelivery && activeDeliveryMode === 'email' ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Mail size={16} />
              )}
              Envoyer par email
            </button>
            <button
              type="button"
              onClick={() => requestQuoteAction('signature')}
              disabled={isDirectSendDisabled}
              className={`inline-flex w-full items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-bold transition ${
                isDirectSendDisabled
                  ? 'cursor-not-allowed bg-slate-100 text-slate-400'
                  : 'bg-orange-500 text-white hover:bg-orange-600'
              }`}
            >
              {isSendingDelivery && activeDeliveryMode === 'signature' ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <PenLine size={16} />
              )}
              Envoyer pour signature
            </button>
          </div>

          {deliveryMessage && (
            <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">
              {deliveryMessage}
            </div>
          )}

          {deliveryError && (
            <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
              {deliveryError}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

