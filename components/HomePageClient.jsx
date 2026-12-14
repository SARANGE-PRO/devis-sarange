'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import ClientForm from '@/components/ClientForm';
import ProductSelector from '@/components/ProductSelector';
import Cart from '@/components/Cart';
import QuoteSummary from '@/components/QuoteSummary';
import EmailConfirmationModal, { useEmailConfirmation } from '@/components/EmailConfirmationModal';
import VariantBar from '@/components/VariantBar';
import AppShell from '@/components/AppShell';

import { useFirebaseAuth } from '@/components/FirebaseProvider';
import { hasMeaningfulClientData } from '@/lib/client-cloud';
import { getClientById, saveClientProfile } from '@/lib/firebase/clients';
import {
  calculateItemPrice,
  calculateWasteManagementForItems,
  createCatalogServiceCartItem,
  getItemPricingSummary,
  getPoseDescription,
  getProductById,
} from '@/lib/products';
import { getVoletMonoblocLineDesignation } from '@/lib/volet-monobloc.mjs';
import { quoteNeedsPowerSupply } from '@/lib/pose-designation.mjs';
import { WASTE_MANAGEMENT_LABEL } from '@/lib/waste-management.mjs';
import {
  buildMultiVariantQuotePdfDocument,
  buildQuotePdfDocument,
  generateMultiVariantQuotePDF,
  generateQuotePDF,
} from '@/lib/pdf-generator';
import { generateDesignation } from '@/lib/designation-generator';
import { getDefaultQuoteSettings, normalizeQuoteSettings } from '@/lib/quote-settings.mjs';
import { buildCgvSnapshot } from '@/lib/cgv-templates.mjs';
import { isPoseLine, resolveContractType } from '@/lib/line-nature.mjs';
import { resolveTaxRegime } from '@/lib/tax-regime.mjs';
import { loadCompanyInsurance } from '@/lib/insurance-settings';
import { buildPanelSelections } from '@/lib/panel-selections.mjs';
import { MAX_VARIANTS } from '@/lib/quote-cloud';
import {
  describeQuoteSendFailure,
  readJsonResponse,
  uploadQuoteDeliveryFile,
  uploadQuoteDeliveryPdf,
} from '@/lib/quote-delivery-upload';
import { duplicateQuote, getQuoteById, saveQuoteDraft } from '@/lib/firebase/quotes';
import { isQuoteSigned } from '@/lib/quote-signature';
import { resolveIssuanceDate } from '@/lib/quote-issue-date.mjs';
import {
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  FilePlus2,
  FileText,
  FolderOpen,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  ShoppingCart,
  X,
  User,
} from 'lucide-react';

const STEPS = [
  { number: 1, label: 'Client', icon: User },
  { number: 2, label: 'Produits', icon: ShoppingCart },
  { number: 3, label: 'Recapitulatif', icon: FileText },
];

const DEFAULT_TVA_RATE = 10;
const WASTE_MANAGEMENT_PRODUCT_ID = 'gestion-dechets';
const TECHNICAL_MEASUREMENT_PRODUCT_ID = 'metrage-technique-validation';
const DRAFT_STORAGE_KEY = 'sarange:quote-draft:v1';

// Supprime le brouillon local (anti-perte) du localStorage.
const clearLocalDraft = () => {
  try {
    window.localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // localStorage indisponible (mode privé, quota) — sans gravité.
  }
};

const createCartItemId = (prefix = 'item') =>
  `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

const createVariantId = () =>
  `var-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 6)}`;

const variantLetter = (index) => String.fromCharCode(65 + index);

const createWasteManagementCartItem = (cartItems = []) => {
  const product = getProductById(WASTE_MANAGEMENT_PRODUCT_ID);
  const wasteCalculation = calculateWasteManagementForItems(cartItems);

  return {
    id: createCartItemId('dechets'),
    productId: WASTE_MANAGEMENT_PRODUCT_ID,
    productLabel: product?.label || WASTE_MANAGEMENT_LABEL,
    sheetName: product?.sheet || 'Gestion Déchets',
    totalSurface: wasteCalculation.totalSurface,
    totalWeight: wasteCalculation.totalWeight,
    totalWastePrice: wasteCalculation.totalWastePrice,
    quantity: 1,
    unitPrice: wasteCalculation.totalWastePrice,
    includePose: false,
    remise: 0,
    netMarginWanted: 0,
    netDiscountWanted: 0,
  };
};

const normalizeCartItemsForQuote = (items = []) => {
  const sourceItems = Array.isArray(items) ? items.filter(Boolean) : [];
  const regularItems = sourceItems.filter(
    (item) =>
      item.productId !== TECHNICAL_MEASUREMENT_PRODUCT_ID &&
      item.productId !== WASTE_MANAGEMENT_PRODUCT_ID
  );
  const existingMeasurement = sourceItems.find(
    (item) => item.productId === TECHNICAL_MEASUREMENT_PRODUCT_ID
  );
  const existingWaste = sourceItems.find(
    (item) => item.productId === WASTE_MANAGEMENT_PRODUCT_ID
  );

  const trailingItems = [];

  if (existingMeasurement) {
    const measurementItem = createCatalogServiceCartItem(
      TECHNICAL_MEASUREMENT_PRODUCT_ID,
      {
        id: existingMeasurement.id || createCartItemId('metrage'),
        // Métrage FACTURÉ : on préserve le prix saisi (0 = offert, historique).
        priceHt: Number(existingMeasurement.unitPrice || 0),
      }
    );

    if (measurementItem) {
      trailingItems.push({
        ...measurementItem,
        tvaRate: existingMeasurement.tvaRate,
      });
    }
  }

  if (existingWaste) {
    const wasteItem = createWasteManagementCartItem(regularItems);
    trailingItems.push({
      ...wasteItem,
      id: existingWaste.id || wasteItem.id,
      tvaRate: existingWaste.tvaRate,
      // Prix saisi dans le récapitulatif : conservé au recalcul du poids.
      wastePriceOverride: existingWaste.wastePriceOverride ?? null,
      // Désignation modifiée dans le récapitulatif : conservée au recalcul.
      ...(existingWaste.customDescription
        ? {
            customDescription: existingWaste.customDescription,
            customDescriptionManual: true,
          }
        : {}),
    });
  }

  return [...regularItems, ...trailingItems];
};

const normalizeDesignationText = (value = '') =>
  String(value)
    .split('\n')
    .filter((line) => {
      const trimmedLine = line.trim();
      return !trimmedLine.startsWith('Remise :') && !trimmedLine.startsWith('Avant remise');
    })
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim();

const buildGeneratedDesignationSignature = (item) => {
  if (
    !item ||
    item.productId === 'gestion-dechets' ||
    item.productId === 'custom-product' ||
    item.productId === 'text-only'
  ) {
    return '';
  }

  try {
    const comparableItem = { ...item, customDescription: '' };
    const calc = calculateItemPrice(comparableItem);
    const pricing = getItemPricingSummary(comparableItem, calc);
    return normalizeDesignationText(generateDesignation(comparableItem, calc, pricing) || '');
  } catch {
    return '';
  }
};

/**
 * Textes modifiés dans le récapitulatif (libellé et détail de la pose,
 * désignation de la sous-ligne « volet ») : conservés quand la ligne repasse
 * par le configurateur, tant que leurs textes automatiques ne changent pas
 * (même principe que la désignation manuelle). Un libellé de pose posé par le
 * configurateur lui-même (produit libre) n'est jamais écrasé.
 */
const keepRecapTexts = (previousItem, nextItem) => {
  const kept = {};
  const hadPoseText =
    Boolean(String(previousItem?.poseLabel || '').trim()) ||
    typeof previousItem?.poseDescription === 'string';
  if (hadPoseText && nextItem?.poseLabel === undefined) {
    const autoBefore = getPoseDescription({ ...previousItem, poseDescription: null });
    const autoAfter = getPoseDescription({ ...nextItem, poseDescription: null });
    if (autoBefore === autoAfter) {
      kept.poseLabel = previousItem.poseLabel || '';
      kept.poseDescription =
        typeof previousItem.poseDescription === 'string' ? previousItem.poseDescription : null;
    }
  }
  if (
    typeof previousItem?.voletMonoblocDescription === 'string' &&
    nextItem?.voletMonobloc &&
    nextItem?.voletMonoblocSeparate &&
    getVoletMonoblocLineDesignation(previousItem) === getVoletMonoblocLineDesignation(nextItem)
  ) {
    kept.voletMonoblocDescription = previousItem.voletMonoblocDescription;
  }
  return kept;
};

const shouldKeepManualDesignation = (previousItem, nextItem) => {
  if (!previousItem?.customDescription || nextItem?.customDescriptionManual === true) {
    return false;
  }

  const previousSignature = buildGeneratedDesignationSignature(previousItem);
  const nextSignature = buildGeneratedDesignationSignature(nextItem);

  return Boolean(previousSignature && previousSignature === nextSignature);
};

const QUOTE_SUCCESS_COPY = {
  pdf: {
    eyebrow: 'Devis genere',
    title: 'Votre PDF a bien ete telecharge.',
    describe: (name) =>
      `Le devis ${name ? `de ${name} ` : ''}est pret. Vous pouvez repartir sur un nouveau dossier ou revenir a votre espace devis.`,
  },
  email: {
    eyebrow: 'Devis envoye',
    title: 'Le devis a bien ete envoye par email.',
    describe: (name) =>
      `Le devis ${name ? `de ${name} ` : ''}a ete transmis au client par email. Vous pouvez enchainer sur un nouveau devis.`,
  },
  signature: {
    eyebrow: 'Devis envoye pour signature',
    title: 'Le devis a bien ete envoye pour signature.',
    describe: (name) =>
      `${name || 'Le client'} a recu son lien de signature. Vous pouvez enchainer sur un nouveau devis.`,
  },
};

function QuoteGenerationSuccess({
  clientName,
  mode = 'pdf',
  isCloudAvailable,
  onCreateNewQuote,
  onOpenSavedQuotes,
  onReturnToSummary,
}) {
  const copy = QUOTE_SUCCESS_COPY[mode] || QUOTE_SUCCESS_COPY.pdf;
  return (
    <div className="mx-auto max-w-4xl overflow-hidden rounded-[2rem] border border-emerald-200 bg-white shadow-2xl shadow-emerald-950/10">
      <div className="relative overflow-hidden bg-[radial-gradient(circle_at_top,_rgba(16,185,129,0.22),_transparent_55%),linear-gradient(135deg,#f0fdf4_0%,#ffffff_60%)] px-6 py-10 sm:px-10">
        <div className="absolute -right-16 -top-16 h-44 w-44 rounded-full bg-emerald-200/40 blur-3xl" />
        <div className="relative">
          <div className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-500 text-white shadow-lg shadow-emerald-500/30">
            <CheckCircle2 size={30} />
          </div>
          <p className="mt-6 text-xs font-black uppercase tracking-[0.28em] text-emerald-600">
            {copy.eyebrow}
          </p>
          <h2 className="mt-3 text-3xl font-black tracking-tight text-slate-900 sm:text-4xl">
            {copy.title}
          </h2>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600 sm:text-base">
            {copy.describe(clientName)}
          </p>
        </div>
      </div>

      <div className="grid gap-4 bg-slate-50/70 px-6 py-6 sm:grid-cols-3 sm:px-10">
        <button
          type="button"
          onClick={onCreateNewQuote}
          className="inline-flex items-center justify-center gap-2 rounded-2xl bg-orange-500 px-5 py-4 text-sm font-bold text-white shadow-lg shadow-orange-500/25 transition hover:bg-orange-600"
        >
          <RotateCcw size={16} />
          Creer un nouveau devis
        </button>
        <button
          type="button"
          onClick={onReturnToSummary}
          className="inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-5 py-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          <FileText size={16} />
          Revenir au recapitulatif
        </button>
        {isCloudAvailable ? (
          <button
            type="button"
            onClick={onOpenSavedQuotes}
            className="inline-flex items-center justify-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-100"
          >
            <FolderOpen size={16} />
            Ouvrir mes devis
          </button>
        ) : (
          <button
            type="button"
            onClick={onCreateNewQuote}
            className="inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-5 py-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            <ArrowLeft size={16} />
            Retour a l accueil
          </button>
        )}
      </div>
    </div>
  );
}

function PoseSafetyAlert({ missingItems, onAddMissing, onDismiss }) {
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
          <AlertTriangle size={18} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-black text-amber-950">
            Pose détectée
          </p>
          <p className="mt-1 break-words text-xs leading-5 text-amber-900">
            Il manque : {missingItems.map((item) => item.label).join(' et ')}.
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-lg p-1.5 text-amber-700 transition hover:bg-amber-100"
          aria-label="Ne pas ajouter ces services"
        >
          <X size={15} />
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onAddMissing}
          className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-amber-600 px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-amber-700"
        >
          <Plus size={14} />
          Ajouter au devis
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="inline-flex items-center justify-center rounded-xl border border-amber-200 bg-white px-3 py-2 text-xs font-bold text-amber-800 transition hover:bg-amber-100"
        >
          Ne pas ajouter
        </button>
      </div>
    </div>
  );
}

export default function HomePageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    user,
    initializing: authInitializing,
    isConfigured: firebaseConfigured,
    access,
  } = useFirebaseAuth();

  const [currentStep, setCurrentStep] = useState(1);
  const [clientData, setClientData] = useState(null);
  const [cartItems, setCartItems] = useState([]);
  const [tvaRate, setTvaRate] = useState(DEFAULT_TVA_RATE);
  const [quoteSettings, setQuoteSettings] = useState(() => getDefaultQuoteSettings());
  const [quoteReference, setQuoteReference] = useState('');
  // Date du devis choisie à la main (« AAAA-MM-JJ »), rare ; vide = date du jour.
  const [issueDateOverride, setIssueDateOverride] = useState('');
  const [draftRestored, setDraftRestored] = useState(false);
  // Variantes de configuration. La variante ACTIVE est éditée via le tampon vif
  // (cartItems / tvaRate / quoteSettings) ; `variants` mémorise toutes les variantes.
  const [variantsMode, setVariantsMode] = useState(false);
  const [variants, setVariants] = useState([]);
  const [activeVariantId, setActiveVariantId] = useState('');
  const [variantNotice, setVariantNotice] = useState('');
  const [editingItem, setEditingItem] = useState(null);
  // Remonte un sélecteur de produits vierge à chaque nouveau devis ou devis
  // chargé : l'ossature d'un châssis composé en cours ne doit pas survivre
  // d'un devis à l'autre.
  const [productSelectorEpoch, setProductSelectorEpoch] = useState(0);
  const [activeQuoteId, setActiveQuoteId] = useState(null);
  // Devis SIGNÉ demandé dans l'URL : il n'est jamais chargé dans l'éditeur
  // (verrouillé) — on propose seulement d'en créer une copie modifiable.
  const [lockedSignedQuote, setLockedSignedQuote] = useState(null);
  const [isDuplicatingLocked, setIsDuplicatingLocked] = useState(false);
  // Suivi « Vente Ange » (administrateurs) : vrai quand le devis courant a déjà
  // un dossier /commissions synchronisé (ou a été chargé avec la case cochée),
  // pour resynchroniser aussi après un décochage.
  const venteAngeSyncedRef = useRef(false);
  const [isSavingQuote, setIsSavingQuote] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const [quoteLoadError, setQuoteLoadError] = useState('');
  const [pdfGenerated, setPdfGenerated] = useState(false);
  const [generationSuccess, setGenerationSuccess] = useState(null);
  const [deliveryAction, setDeliveryAction] = useState('');
  const [deliveryMessage, setDeliveryMessage] = useState('');
  const [deliveryError, setDeliveryError] = useState('');
  // Vérification avant tout envoi d'e-mail au client (aperçu serveur).
  const { confirmation: emailConfirmation, requestEmailConfirmation, confirmEmail, cancelEmail } =
    useEmailConfirmation();
  const cartRef = useRef(null);
  const [cartVisible, setCartVisible] = useState(true);
  const [dismissedPoseSafetyKey, setDismissedPoseSafetyKey] = useState('');
  // Assurance décennale (paramètres société, localStorage) : injectée dans la
  // carte « Garanties et assurances » du PDF et l'article 6 des CGV.
  const [companyInsurance] = useState(() => loadCompanyInsurance());

  // Floating cart bar totals
  const cartBarTotals = useMemo(() => {
    let totalHT = 0;
    cartItems.forEach((item) => {
      const calc = calculateItemPrice(item);
      totalHT += calc.totalLine;
      if (item.includePose) totalHT += calc.posePrice * item.quantity;
    });
    const totalTTC = Math.round(totalHT * (1 + tvaRate / 100) * 100) / 100;
    return { totalHT: Math.round(totalHT * 100) / 100, totalTTC };
  }, [cartItems, tvaRate]);

  // Variantes « matérialisées » : la variante active reflète le tampon vif en cours
  // d'édition (cartItems/tvaRate/quoteSettings), les autres leur snapshot mémorisé.
  const materializedVariants = useMemo(() => {
    if (!variantsMode) return [];
    return variants.map((variant) =>
      variant.id === activeVariantId
        ? { ...variant, cartItems, tvaRate, quoteSettings }
        : variant
    );
  }, [variantsMode, variants, activeVariantId, cartItems, tvaRate, quoteSettings]);

  const poseSafety = useMemo(() => {
    const hasPose = cartItems.some(isPoseLine);
    const hasWasteManagement = cartItems.some(
      (item) => item.productId === WASTE_MANAGEMENT_PRODUCT_ID
    );
    const hasTechnicalMeasurement = cartItems.some(
      (item) => item.productId === TECHNICAL_MEASUREMENT_PRODUCT_ID
    );
    const missing = [];

    if (hasPose && !hasTechnicalMeasurement) {
      missing.push({
        id: TECHNICAL_MEASUREMENT_PRODUCT_ID,
        label: 'Métrage technique offert',
      });
    }

    if (hasPose && !hasWasteManagement) {
      missing.push({
        id: WASTE_MANAGEMENT_PRODUCT_ID,
        label: WASTE_MANAGEMENT_LABEL,
      });
    }

    const signature = hasPose
      ? [
          cartItems
            .filter(isPoseLine)
            .map((item) => `${item.id}:${item.productId}:${item.quantity || 1}`)
            .join('|'),
          `metrage:${hasTechnicalMeasurement ? 'yes' : 'no'}`,
          `dechets:${hasWasteManagement ? 'yes' : 'no'}`,
        ].join('|')
      : '';

    return {
      hasPose,
      hasWasteManagement,
      hasTechnicalMeasurement,
      missing,
      signature,
    };
  }, [cartItems]);

  const shouldShowPoseSafety =
    poseSafety.hasPose &&
    poseSafety.missing.length > 0 &&
    poseSafety.signature !== dismissedPoseSafetyKey;

  // Observe cart visibility for floating bar
  useEffect(() => {
    if (!cartRef.current) return undefined;
    const observer = new IntersectionObserver(
      ([entry]) => setCartVisible(entry.isIntersecting),
      { threshold: 0.1 }
    );
    observer.observe(cartRef.current);
    return () => observer.disconnect();
  }, [currentStep]);

  const scrollToCart = () => {
    cartRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const requestedQuoteId = searchParams.get('quote');
  const requestedClientId = searchParams.get('client');

  // ── Anti-perte : restauration d'un brouillon local au montage ──────────────
  // Uniquement pour un nouveau devis (pas de devis/fiche cloud demandé dans l'URL).
  const draftRestoreAttemptedRef = useRef(false);
  useEffect(() => {
    if (draftRestoreAttemptedRef.current) return;
    draftRestoreAttemptedRef.current = true;
    if (requestedQuoteId || requestedClientId) return;

    try {
      const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
      if (!raw) return;
      const draft = JSON.parse(raw);
      const restoredItems = Array.isArray(draft?.cartItems) ? draft.cartItems : [];
      const hasContent =
        restoredItems.length > 0 || hasMeaningfulClientData(draft?.clientData);
      if (!hasContent) {
        clearLocalDraft();
        return;
      }

      if (draft.clientData) setClientData(draft.clientData);
      if (restoredItems.length > 0) {
        setCartItems(normalizeCartItemsForQuote(restoredItems));
      }
      if (Number.isFinite(Number(draft.tvaRate))) setTvaRate(Number(draft.tvaRate));
      if (draft.quoteSettings) setQuoteSettings(normalizeQuoteSettings(draft.quoteSettings));
      if (typeof draft.quoteReference === 'string') setQuoteReference(draft.quoteReference);
      if (typeof draft.issueDateOverride === 'string') setIssueDateOverride(draft.issueDateOverride);
      if (
        draft.variantsMode === true &&
        Array.isArray(draft.variants) &&
        draft.variants.length > 0
      ) {
        setVariantsMode(true);
        setVariants(draft.variants);
        setActiveVariantId(
          draft.variants.some((variant) => variant.id === draft.activeVariantId)
            ? draft.activeVariantId
            : draft.variants[0].id
        );
      }
      if (Number.isFinite(Number(draft.currentStep))) {
        setCurrentStep(Math.min(3, Math.max(1, Number(draft.currentStep))));
      }
      setDraftRestored(true);
    } catch {
      clearLocalDraft();
    }
  }, [requestedQuoteId, requestedClientId]);

  // ── Anti-perte : sauvegarde automatique (debounce 1 s) ─────────────────────
  // On ne sauvegarde qu'un nouveau devis non encore enregistré en base (activeQuoteId nul).
  useEffect(() => {
    if (activeQuoteId) return undefined;
    const hasContent = cartItems.length > 0 || hasMeaningfulClientData(clientData);
    if (!hasContent) return undefined;

    const handle = setTimeout(() => {
      try {
        window.localStorage.setItem(
          DRAFT_STORAGE_KEY,
          JSON.stringify({
            clientData,
            cartItems,
            tvaRate,
            quoteSettings,
            quoteReference,
            issueDateOverride,
            currentStep,
            variantsMode,
            variants: materializedVariants,
            activeVariantId,
            savedAt: Date.now(),
          })
        );
      } catch {
        // localStorage indisponible / quota dépassé — on ignore silencieusement.
      }
    }, 1000);

    return () => clearTimeout(handle);
  }, [
    activeQuoteId,
    clientData,
    cartItems,
    tvaRate,
    quoteSettings,
    quoteReference,
    issueDateOverride,
    currentStep,
    variantsMode,
    materializedVariants,
    activeVariantId,
  ]);

  const handleDiscardDraft = () => {
    clearLocalDraft();
    setDraftRestored(false);
    resetQuoteState();
  };
  const canSaveCloudQuote = Boolean(hasMeaningfulClientData(clientData) && cartItems.length > 0);
  const canSendQuoteDirectly = Boolean(firebaseConfigured && user && canSaveCloudQuote && clientData?.email);
  const directSendHint = !clientData?.email
    ? "Ajoutez l'email du client pour envoyer le devis."
    : !firebaseConfigured
      ? 'Connexion cloud indisponible pour le moment.'
      : !user
        ? 'Connectez-vous pour envoyer le devis au client.'
        : '';

  const resetGenerationState = () => {
    setPdfGenerated(false);
    setGenerationSuccess(null);
    setDeliveryAction('');
    setDeliveryMessage('');
    setDeliveryError('');
  };

  const resetQuoteState = () => {
    setCurrentStep(1);
    setClientData(null);
    setCartItems([]);
    setTvaRate(DEFAULT_TVA_RATE);
    setQuoteSettings(getDefaultQuoteSettings());
    setQuoteReference('');
    setIssueDateOverride('');
    setVariantsMode(false);
    setVariants([]);
    setActiveVariantId('');
    setVariantNotice('');
    setEditingItem(null);
    setProductSelectorEpoch((value) => value + 1);
    setActiveQuoteId(null);
    venteAngeSyncedRef.current = false;
    setSaveMessage('');
    setSaveError('');
    setQuoteLoadError('');
    setDraftRestored(false);
    clearLocalDraft();
    resetGenerationState();
    router.replace('/');
  };

  // Ferme le devis courant et repart à zéro. Confirme si du travail risque
  // d'être perdu (panier non vidé). Après un envoi/enregistrement, on enchaîne
  // directement.
  const handleStartNewQuote = () => {
    // On confirme seulement si du travail non enregistré risque d'être perdu :
    // un devis déjà enregistré (activeQuoteId) ou tout juste envoyé/généré
    // (generationSuccess) peut être fermé directement.
    const hasUnsavedWork = cartItems.length > 0 && !activeQuoteId && !generationSuccess;
    if (hasUnsavedWork) {
      const confirmed =
        typeof window === 'undefined' ||
        window.confirm(
          'Fermer ce devis et démarrer un nouveau devis ? Les modifications non enregistrées seront perdues.'
        );
      if (!confirmed) return;
    }
    resetQuoteState();
  };

  const getQuotePdfOptions = (quote) => {
    const workflow = quote?.signatureWorkflow || {};

    return {
      // Le numéro figé sur le devis (racine) fait FOI ; le workflow n'est qu'un repli
      // historique (il peut rester sur l'ancien numéro après une modification).
      quoteNumber: quote?.quoteNumber || workflow.quoteNumber || undefined,
      issueDate: quote?.quoteIssuedAt || workflow.issueDate || undefined,
      reference:
        quote?.referenceDevis ||
        quote?.payload?.reference ||
        quoteReference ||
        undefined,
      // Snapshot figé des CGV (régénéré juste avant par persistQuoteToCloud) :
      // le PDF rendu correspond exactement aux textes enregistrés avec le devis.
      cgvSnapshot: quote?.payload?.cgvSnapshot || undefined,
      insurance: companyInsurance,
    };
  };

  const applySavedQuote = (quote) => {
    const payload = quote?.payload || {};

    setClientData(payload.clientData || null);
    setQuoteReference(
      quote?.referenceDevis ||
        payload.reference ||
        payload.clientData?.referenceDevis ||
        ''
    );
    setIssueDateOverride(payload.issueDateOverride || '');

    const hasVariants =
      payload.variantsMode === true &&
      Array.isArray(payload.variants) &&
      payload.variants.length > 0;

    if (hasVariants) {
      const active =
        payload.variants.find((variant) => variant.id === payload.activeVariantId) ||
        payload.variants[0];
      setVariantsMode(true);
      setVariants(payload.variants);
      setActiveVariantId(active.id);
      loadVariantIntoBuffer(active);
    } else {
      setVariantsMode(false);
      setVariants([]);
      setActiveVariantId('');
      setCartItems(
        normalizeCartItemsForQuote(Array.isArray(payload.cartItems) ? payload.cartItems : [])
      );
      setTvaRate(
        Number.isFinite(Number(payload.tvaRate)) ? Number(payload.tvaRate) : DEFAULT_TVA_RATE
      );
      setQuoteSettings(normalizeQuoteSettings(payload.quoteSettings));
    }
    const nextStep = Number.isFinite(Number(payload.currentStep))
      ? Number(payload.currentStep)
      : 2;
    setCurrentStep(Math.min(3, Math.max(1, nextStep)));
    setEditingItem(null);
    setProductSelectorEpoch((value) => value + 1);
    // Devis chargé avec la case « Vente Ange » : un dossier /commissions existe
    // (ou devrait), on resynchronisera même si la case est décochée ensuite.
    venteAngeSyncedRef.current =
      payload.quoteSettings?.venteAnge === true ||
      (Array.isArray(payload.variants) &&
        payload.variants.some((variant) => variant?.quoteSettings?.venteAnge === true));
    setActiveQuoteId(quote.id);
    setSaveMessage('');
    setSaveError('');
    setQuoteLoadError('');
    resetGenerationState();
  };

  useEffect(() => {
    if (!firebaseConfigured || authInitializing || !requestedQuoteId) return;

    if (!user) {
      setQuoteLoadError('Connectez-vous dans "Mes devis" pour charger ce devis cloud.');
      return;
    }

    if (requestedQuoteId === activeQuoteId) return;
    if (lockedSignedQuote?.id === requestedQuoteId) return;

    let cancelled = false;

    const loadQuote = async () => {
      setIsLoadingQuote(true);
      setQuoteLoadError('');

      try {
        const savedQuote = await getQuoteById({
          userId: user.uid,
          quoteId: requestedQuoteId,
        });

        if (cancelled) return;

        if (!savedQuote) {
          setQuoteLoadError('Ce devis est introuvable ou ne vous appartient pas.');
          return;
        }

        if (isQuoteSigned(savedQuote)) {
          setLockedSignedQuote(savedQuote);
          return;
        }

        applySavedQuote(savedQuote);
      } catch (error) {
        if (!cancelled) {
          setQuoteLoadError(error.message || 'Impossible de charger ce devis cloud.');
        }
      } finally {
        if (!cancelled) {
          setIsLoadingQuote(false);
        }
      }
    };

    void loadQuote();

    return () => {
      cancelled = true;
    };
  }, [activeQuoteId, authInitializing, firebaseConfigured, lockedSignedQuote, requestedQuoteId, user]);

  useEffect(() => {
    if (!firebaseConfigured || authInitializing || !requestedClientId || requestedQuoteId) return;

    if (!user) {
      setQuoteLoadError('Connectez-vous pour charger cette fiche client depuis le cloud.');
      return;
    }

    if (requestedClientId === clientData?.savedClientId) return;

    let cancelled = false;

    const loadClient = async () => {
      setQuoteLoadError('');

      try {
        const savedClient = await getClientById({
          userId: user.uid,
          clientId: requestedClientId,
        });

        if (cancelled) return;

        if (!savedClient) {
          setQuoteLoadError('Cette fiche client est introuvable ou ne vous appartient pas.');
          return;
        }

        setClientData(savedClient.payload || null);
        setCurrentStep(1);
      } catch (error) {
        if (!cancelled) {
          setQuoteLoadError(error.message || 'Impossible de charger cette fiche client.');
        }
      }
    };

    void loadClient();

    return () => {
      cancelled = true;
    };
  }, [
    authInitializing,
    clientData?.savedClientId,
    firebaseConfigured,
    requestedClientId,
    requestedQuoteId,
    user,
  ]);

  const handleClientNext = (data) => {
    setClientData(data);
    setCurrentStep(2);
  };

  const updateCartItems = (updater) => {
    setCartItems((previousItems) =>
      normalizeCartItemsForQuote(
        typeof updater === 'function' ? updater(previousItems) : updater
      )
    );
  };

  const handleAddToCart = (item) => {
    updateCartItems((prev) => {
      const existing = prev.findIndex((entry) => entry.id === item.id);
      if (existing >= 0) {
        const nextItems = [...prev];
        const previousItem = nextItems[existing];
        const recapTexts = keepRecapTexts(previousItem, item);
        nextItems[existing] = shouldKeepManualDesignation(previousItem, item)
          ? {
              ...item,
              ...recapTexts,
              customDescription: previousItem.customDescription,
              customDescriptionManual: true,
            }
          : { ...item, ...recapTexts };
        return nextItems;
      }
      return [...prev, item];
    });
    setEditingItem(null);
    setSaveMessage('');
    resetGenerationState();
  };

  const handleAddMissingPoseServices = () => {
    updateCartItems((prev) => {
      const additions = [];
      const hasTechnicalMeasurement = prev.some(
        (item) => item.productId === TECHNICAL_MEASUREMENT_PRODUCT_ID
      );
      const hasWasteManagement = prev.some(
        (item) => item.productId === WASTE_MANAGEMENT_PRODUCT_ID
      );

      if (!hasTechnicalMeasurement) {
        const measurementItem = createCatalogServiceCartItem(
          TECHNICAL_MEASUREMENT_PRODUCT_ID,
          { id: createCartItemId('metrage') }
        );
        if (measurementItem) {
          additions.push(measurementItem);
        }
      }

      if (!hasWasteManagement) {
        additions.push(createWasteManagementCartItem(prev));
      }

      return additions.length > 0 ? [...prev, ...additions] : prev;
    });
    setDismissedPoseSafetyKey('');
    setSaveMessage('');
    resetGenerationState();
  };

  const handleDismissPoseSafety = () => {
    setDismissedPoseSafetyKey(poseSafety.signature);
  };

  const handleDuplicateItem = (itemId) => {
    const itemToDuplicate = cartItems.find((item) => item.id === itemId);
    if (!itemToDuplicate) return;

    const newItem = {
      ...itemToDuplicate,
      id: Date.now().toString(),
    };

    updateCartItems((prev) => [...prev, newItem]);
    setSaveMessage('');
    resetGenerationState();
  };

  const handleEditItem = (itemId) => {
    const itemToEdit = cartItems.find((item) => item.id === itemId);
    setEditingItem(itemToEdit || null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRemoveFromCart = (itemId) => {
    updateCartItems((prev) => prev.filter((item) => item.id !== itemId));
    setSaveMessage('');
    resetGenerationState();
  };

  const handleUpdateQuantity = (itemId, newQty) => {
    updateCartItems((prev) =>
      prev.map((item) => (item.id === itemId ? { ...item, quantity: newQty } : item))
    );
    setSaveMessage('');
    resetGenerationState();
  };

  const handleGoBack = () => {
    setCurrentStep((prev) => Math.max(1, prev - 1));
  };

  const handleReorderItems = (nextItems) => {
    updateCartItems(nextItems);
    setSaveMessage('');
    resetGenerationState();
  };

  // ── Variantes de configuration ────────────────────────────────────────────
  // Charge le snapshot d'une variante dans le tampon vif (édition).
  const loadVariantIntoBuffer = (variant) => {
    setCartItems(normalizeCartItemsForQuote(Array.isArray(variant?.cartItems) ? variant.cartItems : []));
    setTvaRate(Number.isFinite(Number(variant?.tvaRate)) ? Number(variant.tvaRate) : DEFAULT_TVA_RATE);
    setQuoteSettings(normalizeQuoteSettings(variant?.quoteSettings));
    setEditingItem(null);
  };

  const handleEnableVariants = () => {
    if (variantsMode) return;
    const id = createVariantId();
    setVariants([{ id, name: 'Variante A', summary: '', cartItems, tvaRate, quoteSettings }]);
    setActiveVariantId(id);
    setVariantsMode(true);
    setVariantNotice('');
    setSaveMessage('');
    resetGenerationState();
  };

  const handleSelectVariant = (id) => {
    if (!variantsMode || id === activeVariantId) return;
    const committed = materializedVariants;
    const target = committed.find((variant) => variant.id === id);
    if (!target) return;
    setVariants(committed); // fige l'édition courante avant de changer de variante
    setActiveVariantId(id);
    loadVariantIntoBuffer(target);
    setVariantNotice('');
  };

  const handleAddVariant = () => {
    const committed = materializedVariants;
    if (committed.length >= MAX_VARIANTS) {
      setVariantNotice(`Limite de ${MAX_VARIANTS} variantes atteinte.`);
      return;
    }
    const source =
      committed.find((variant) => variant.id === activeVariantId) || committed[0];
    const id = createVariantId();
    const newVariant = {
      id,
      name: `Variante ${variantLetter(committed.length)}`,
      summary: '',
      // Duplication : on clone la config courante pour n'ajuster que l'option qui change.
      cartItems: (source?.cartItems || []).map((item) => ({ ...item })),
      tvaRate: source?.tvaRate ?? tvaRate,
      quoteSettings: source?.quoteSettings ?? quoteSettings,
    };
    setVariants([...committed, newVariant]);
    setActiveVariantId(id);
    loadVariantIntoBuffer(newVariant);
    setVariantNotice('');
    setSaveMessage('');
    resetGenerationState();
  };

  // Nom de la variante et, en option, le texte « Ce qui change » de la page
  // comparative (vide = différences calculées avec la variante A).
  const handleRenameVariant = (id, name, summary) => {
    setVariants((previous) =>
      previous.map((variant) =>
        variant.id === id
          ? { ...variant, name, ...(typeof summary === 'string' ? { summary } : {}) }
          : variant
      )
    );
  };

  const handleReorderVariant = (id, direction) => {
    const committed = materializedVariants;
    const index = committed.findIndex((variant) => variant.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= committed.length) return;
    const next = [...committed];
    [next[index], next[target]] = [next[target], next[index]];
    setVariants(next);
  };

  const handleDeleteVariant = (id) => {
    const committed = materializedVariants;
    if (committed.length <= 1) return; // interdit de supprimer la dernière
    if (!window.confirm('Supprimer cette variante ?')) return;

    const remaining = committed.filter((variant) => variant.id !== id);

    if (remaining.length === 1) {
      // Repasse en mono-option : la variante restante redevient le devis classique.
      const only = remaining[0];
      setVariantsMode(false);
      setVariants([]);
      setActiveVariantId('');
      loadVariantIntoBuffer(only);
      setSaveMessage('');
      resetGenerationState();
      return;
    }

    let nextActiveId = activeVariantId;
    if (id === activeVariantId) {
      nextActiveId = remaining[0].id;
      loadVariantIntoBuffer(remaining[0]);
    }
    setVariants(remaining);
    setActiveVariantId(nextActiveId);
    setSaveMessage('');
    resetGenerationState();
  };

  // Type de client choisi à la dernière seconde (modale du récapitulatif) :
  // transmis EXPLICITEMENT aux actions, l'état React n'étant pas encore
  // rafraîchi au moment où l'action interrompue repart.
  const handleClientTypeChange = (clientType) => {
    setClientData((current) => ({ ...(current || {}), clientType }));
  };

  const applyClientTypeOverride = (clientTypeOverride) =>
    clientTypeOverride
      ? { ...(clientData || {}), clientType: clientTypeOverride }
      : clientData;

  // Dossier /commissions d'un devis « Vente Ange » : création, mise à jour ou
  // suppression (case décochée et dossier encore vierge) via l'API, réservée aux
  // administrateurs. Jamais bloquant : un échec laisse un message discret.
  const syncVenteAngeDossier = async (savedQuote, { enabled, stage, commissionAmount = null }) => {
    try {
      const idToken = await user.getIdToken();
      const response = await fetch('/api/commissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({
          action: 'sync-quote',
          data: {
            quoteId: savedQuote.id,
            quoteNumber: savedQuote.quoteNumber || '',
            clientName: savedQuote.clientName || '',
            city: savedQuote.payload?.clientData?.ville || '',
            // Prix de vente = total HT du devis (variante active en multi-options).
            salePrice: Number.isFinite(Number(savedQuote.totalHT)) ? Number(savedQuote.totalHT) : null,
            // Commission saisie librement avec la case (reportée telle quelle).
            commissionAmount,
            stage,
            enabled,
          },
        }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload?.error || 'Suivi des ventes indisponible.');
      }
      venteAngeSyncedRef.current = enabled;
    } catch (error) {
      console.error('Suivi « Vente Ange » non mis à jour :', error);
      setSaveError(
        "Devis enregistré, mais le suivi « Vente Ange » n'a pas pu être mis à jour. Enregistrez à nouveau pour réessayer."
      );
    }
  };

  const persistQuoteToCloud = async ({ origin = 'manual', clientTypeOverride = '' } = {}) => {
    if (!firebaseConfigured) {
      if (origin === 'manual') {
        setSaveError('Connexion cloud indisponible pour le moment.');
      }
      return null;
    }

    if (!user) {
      if (origin === 'manual') {
        setSaveError('Connectez-vous dans "Mes devis" avant d’enregistrer votre devis.');
      }
      return null;
    }

    if (!canSaveCloudQuote) {
      if (origin === 'manual') {
        setSaveError('Ajoutez au moins un article et renseignez le client avant d’enregistrer.');
      }
      return null;
    }

    setIsSavingQuote(true);
    setSaveError('');
    if (origin === 'manual') {
      setSaveMessage('');
    }

    try {
      const clientDataToSave = applyClientTypeOverride(clientTypeOverride);
      const savedClient = await saveClientProfile({
        userId: user.uid,
        clientData: clientDataToSave,
      });
      const nextClientData = savedClient?.payload || clientDataToSave;

      setClientData(nextClientData);

      // FIGEMENT des CGV/conditions de règlement : à chaque finalisation
      // (génération du PDF ou envoi), la version exacte des textes générés est
      // enregistrée dans le payload — la réouverture d'un devis finalisé rend
      // ce snapshot, jamais les templates courants. Les sauvegardes simples ne
      // touchent pas au snapshot déjà stocké.
      const shouldFreezeCgv = ['pdf', 'delivery'].includes(origin);
      const snapshotSources =
        variantsMode && materializedVariants.length > 0
          ? materializedVariants
          : [{ id: 'mono', cartItems, tvaRate, quoteSettings }];
      const cgvSnapshot = shouldFreezeCgv
        ? buildCgvSnapshot({
            clientType: nextClientData?.clientType,
            generatedAt: new Date().toISOString(),
            insurance: companyInsurance,
            entries: snapshotSources.map((variant) => {
              const variantContractType = resolveContractType(
                variant.cartItems,
                variant.quoteSettings?.contractTypeOverride
              );

              return {
                variantId: variant.id,
                contractType: variantContractType,
                // Régime fiscal figé avec le devis : la clause de
                // sous-traitance BTP suit la variante concernée.
                taxRegime: resolveTaxRegime({
                  clientType: nextClientData?.clientType,
                  tvaRate: variant.tvaRate,
                  contractType: variantContractType,
                }),
                quoteSettings: variant.quoteSettings,
                // Volet roulant électrique dans la variante : mention
                // « alimentation électrique » figée avec ses conditions.
                powerSupply: quoteNeedsPowerSupply(variant.cartItems),
              };
            }),
          }) || undefined
        : undefined;

      const savedQuote = await saveQuoteDraft({
        userId: user.uid,
        quoteId: activeQuoteId,
        title: undefined,
        clientData: nextClientData,
        cartItems,
        tvaRate,
        quoteSettings,
        reference: quoteReference,
        issueDateOverride,
        variantsMode,
        variants: materializedVariants,
        activeVariantId,
        cgvSnapshot,
        currentStep: ['pdf', 'delivery'].includes(origin) ? 3 : currentStep,
        // L'envoi (re)crée une session côté serveur juste après cette sauvegarde :
        // ne pas invalider la signature ici (sinon « devis modifié » + lien inactif).
        skipSignatureInvalidation: origin === 'delivery',
      });

      setActiveQuoteId(savedQuote.id);
      // Le devis est désormais persisté en base : le brouillon local n'a plus lieu d'être.
      clearLocalDraft();
      setDraftRestored(false);

      // Suivi « Vente Ange » (administrateurs) : ligne /commissions synchronisée
      // après chaque enregistrement ; aussi quand la case vient d'être décochée.
      const venteAngeSettings = quoteSettings?.venteAnge === true
        ? quoteSettings
        : materializedVariants.find((variant) => variant?.quoteSettings?.venteAnge === true)?.quoteSettings;
      const venteAngeChecked = Boolean(venteAngeSettings);
      if (access?.isAdmin === true && (venteAngeChecked || venteAngeSyncedRef.current)) {
        await syncVenteAngeDossier(savedQuote, {
          enabled: venteAngeChecked,
          stage: ['pdf', 'delivery'].includes(origin) ? 'sent' : 'draft',
          commissionAmount: venteAngeSettings?.venteAngeCommission ?? null,
        });
      }

      if (origin === 'pdf') {
        setSaveMessage(
          activeQuoteId
            ? 'PDF genere et devis mis a jour automatiquement.'
            : 'PDF genere et devis enregistre automatiquement dans "Mes devis".'
        );
      } else if (origin === 'delivery') {
        setSaveMessage(
          activeQuoteId
            ? 'Devis mis à jour avant envoi.'
            : 'Devis enregistré dans "Mes devis" avant envoi.'
        );
      } else {
        setSaveMessage(
          activeQuoteId
            ? 'Devis et fiche client mis a jour.'
            : 'Devis enregistre dans "Mes devis" et client memorise.'
        );
      }

      router.replace(`/?quote=${savedQuote.id}`);
      return savedQuote;
    } catch (error) {
      setSaveError(
        origin === 'pdf'
          ? error.message || 'PDF genere, mais la sauvegarde cloud a echoue.'
          : error.message || 'Impossible d’enregistrer ce devis.'
      );
      return null;
    } finally {
      setIsSavingQuote(false);
    }
  };

  const isViewingLockedQuote = Boolean(
    lockedSignedQuote && requestedQuoteId && lockedSignedQuote.id === requestedQuoteId
  );

  const handleDuplicateLockedQuote = async () => {
    if (!user || !lockedSignedQuote) return;
    setIsDuplicatingLocked(true);
    setQuoteLoadError('');
    try {
      const copy = await duplicateQuote({ userId: user.uid, quote: lockedSignedQuote });
      // La copie est un brouillon ordinaire : l'effet de chargement l'ouvre.
      router.replace(`/?quote=${copy.id}`);
    } catch (error) {
      setQuoteLoadError(error.message || 'Duplication impossible.');
    } finally {
      setIsDuplicatingLocked(false);
    }
  };

  const handleSaveQuote = async () => {
    await persistQuoteToCloud({ origin: 'manual' });
  };

  const handleGeneratePdf = async (clientTypeOverride = '') => {
    setSaveError('');
    const effectiveClientData = applyClientTypeOverride(clientTypeOverride);

    try {
      let savedQuote = null;
      if (firebaseConfigured && user && canSaveCloudQuote) {
        savedQuote = await persistQuoteToCloud({ origin: 'pdf', clientTypeOverride });
      }

      // On réutilise le numéro FIGÉ du devis sauvegardé (numéro + date d'émission)
      // pour que le PDF téléchargé porte le même numéro que celui envoyé au client.
      const pdfOptions = savedQuote
        ? getQuotePdfOptions(savedQuote)
        : {
            reference: quoteReference,
            issueDate: issueDateOverride ? resolveIssuanceDate(issueDateOverride) : undefined,
            insurance: companyInsurance,
          };

      if (variantsMode && materializedVariants.length > 1) {
        await generateMultiVariantQuotePDF(effectiveClientData, materializedVariants, pdfOptions);
      } else {
        await generateQuotePDF(effectiveClientData, cartItems, tvaRate, quoteSettings, pdfOptions);
      }
      setPdfGenerated(true);
      setGenerationSuccess({
        clientName:
          savedQuote?.clientName ||
          [clientData?.prenom, clientData?.nom].filter(Boolean).join(' ').trim() ||
          'votre client',
      });
    } catch (error) {
      setSaveError(error?.message || 'Impossible de generer le PDF.');
    }
  };

  /**
   * Aperçu provisoire depuis le récapitulatif : le devis tel qu'il sortira,
   * SANS l'enregistrer ni lui attribuer de numéro (« PROVISOIRE » et filigrane).
   * Renvoie le document (blob) à afficher.
   */
  const handleBuildPreviewPdf = async () => {
    const previewOptions = {
      reference: quoteReference,
      issueDate: issueDateOverride ? resolveIssuanceDate(issueDateOverride) : undefined,
      insurance: companyInsurance,
      preview: true,
    };
    if (variantsMode && materializedVariants.length > 1) {
      return buildMultiVariantQuotePdfDocument(clientData, materializedVariants, previewOptions);
    }
    return buildQuotePdfDocument(clientData, cartItems, tvaRate, quoteSettings, previewOptions);
  };

  const handleSendQuoteDelivery = async (deliveryMode, clientTypeOverride = '') => {
    setSaveError('');
    setDeliveryError('');
    setDeliveryMessage('');
    const effectiveClientData = applyClientTypeOverride(clientTypeOverride);

    if (!firebaseConfigured) {
      setDeliveryError('Connexion cloud indisponible pour le moment.');
      return;
    }

    if (!user) {
      setDeliveryError('Connectez-vous dans "Mes devis" avant d’envoyer un devis.');
      return;
    }

    if (!canSaveCloudQuote) {
      setDeliveryError('Ajoutez au moins un article et renseignez le client avant l’envoi.');
      return;
    }

    const recipientEmail = clientData?.email;
    if (!recipientEmail) {
      setDeliveryError("Ajoutez un email client avant d'envoyer ce devis.");
      return;
    }

    setDeliveryAction(deliveryMode);

    try {
      const savedQuote = await persistQuoteToCloud({ origin: 'delivery', clientTypeOverride });
      if (!savedQuote?.id) {
        throw new Error("Impossible d'enregistrer le devis avant l'envoi.");
      }

      // Jeton obtenu avant la génération des PDF : il sert aussi aux uploads
      // chunkés ci-dessous (chaque PDF part en morceaux ≤ 2 Mo, la requête
      // d'envoi finale ne transporte plus que des identifiants — l'hébergement
      // rejette en 413 tout corps de requête au-delà de ~4,5 Mo).
      const idToken = await user.getIdToken();

      let pdfDocument;
      let variantsPayload = null;
      // Devis à options envoyé en une seule (une option) : PDF tiré de cette
      // option, dont l'id est noté pour la facturation (lib/signed-variant.mjs).
      // Les lignes de la racine du payload enregistré peuvent être périmées.
      const monoVariant =
        variantsMode && materializedVariants.length === 1 ? materializedVariants[0] : null;

      if (variantsMode && materializedVariants.length > 1) {
        // Multi-variantes : PDF comparatif (vue client) + PDF mono signable par variante,
        // générés depuis l'état LOCAL complet (images incluses).
        pdfDocument = await buildMultiVariantQuotePdfDocument(
          savedQuote.payload?.clientData || effectiveClientData || null,
          materializedVariants,
          getQuotePdfOptions(savedQuote)
        );
        variantsPayload = [];
        for (const variant of pdfDocument.variantDocuments || []) {
          // On joint les réglages/TVA/pose de la variante (état local) pour que le
          // serveur recalcule l'acompte EXACT de la configuration choisie à la signature.
          const source = materializedVariants.find((entry) => entry.id === variant.id);
          if (!source) continue;
          variantsPayload.push({
            id: variant.id,
            name: variant.name,
            totalHT: variant.totalHT,
            totalTTC: variant.totalTTC,
            // Échéancier complet de la variante (celui du PDF) : affiché tel
            // quel par le service de signature, sans recalcul serveur.
            paymentMilestones: variant.paymentMilestones || null,
            tvaRate: source.tvaRate,
            quoteSettings: source.quoteSettings,
            hasMeasurementVisit:
              Array.isArray(source.cartItems) &&
              source.cartItems.some(isPoseLine),
            // Portes à panneau décoratif PROPRES à cette variante (couleurs spécifiques).
            panelSelections: buildPanelSelections(source.cartItems),
            filename: variant.filename,
            signatureAnchors: variant.signatureAnchors,
            // Téléversé seulement après confirmation de l'envoi.
            arrayBuffer: variant.arrayBuffer,
          });
        }
      } else {
        // Mono : on réinjecte les images locales (le cloud strippe les data-URLs trop lourdes).
        const savedCartItems = monoVariant
          ? monoVariant.cartItems || []
          : savedQuote.payload?.cartItems || cartItems || [];
        const mergedCartItems = savedCartItems.map((savedItem) => {
          const localItem = cartItems.find((ci) => ci.id === savedItem.id);
          if (localItem?.customImage && !savedItem.customImage) {
            return { ...savedItem, customImage: localItem.customImage };
          }
          return savedItem;
        });

        pdfDocument = await buildQuotePdfDocument(
          savedQuote.payload?.clientData || effectiveClientData || null,
          mergedCartItems,
          monoVariant
            ? monoVariant.tvaRate ?? DEFAULT_TVA_RATE
            : savedQuote.payload?.tvaRate ?? tvaRate ?? DEFAULT_TVA_RATE,
          monoVariant
            ? monoVariant.quoteSettings || null
            : savedQuote.payload?.quoteSettings || quoteSettings || null,
          getQuotePdfOptions(savedQuote)
        );
      }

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
      // Métadonnées des variantes (sans les PDF) pour l'aperçu.
      const variantsMeta = variantsPayload
        ? variantsPayload.map(({ arrayBuffer: _pdf, ...meta }) => meta)
        : null;

      // Vérification avant envoi : l'aperçu vient du serveur, avec les mêmes
      // gabarits que l'e-mail réel. Rien ne part (ni ne se téléverse) sans
      // confirmation.
      const previewResponse = await fetch('/api/quote-signatures/preview', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          kind: 'delivery',
          quoteId: savedQuote.id,
          deliveryMode,
          pdfInfo,
          ...(variantsMeta ? { variants: variantsMeta } : {}),
        }),
      });
      const preview = await readJsonResponse(previewResponse);
      if (!previewResponse.ok) {
        throw new Error(preview?.error || "Impossible de préparer l'aperçu du mail.");
      }
      const pdfPreviewUrl = pdfDocument.blob ? URL.createObjectURL(pdfDocument.blob) : '';
      // Pendant la vérification, le chargeur plein écran « Envoi en cours »
      // est retiré : rien n'est en cours d'envoi, et il masquerait la fenêtre.
      setDeliveryAction('');
      const decision = await requestEmailConfirmation({
        title:
          deliveryMode === 'signature'
            ? `Devis ${preview.quoteNumber || ''} pour signature`.trim()
            : `Devis ${preview.quoteNumber || ''} par e-mail`.trim(),
        subtitle: savedQuote.title || '',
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
        setDeliveryMessage("Envoi annulé : rien n'a été envoyé au client.");
        return;
      }
      setDeliveryAction(deliveryMode);

      // Pièces jointes supplémentaires : téléversées après confirmation seulement.
      const extraAttachments = [];
      for (const file of decision.files || []) {
        extraAttachments.push({
          filename: file.name,
          uploadId: await uploadQuoteDeliveryFile({ idToken, arrayBuffer: await file.arrayBuffer() }),
        });
      }

      // Téléversements (PDF principal puis PDF de chaque variante), après
      // confirmation seulement.
      const variantsForSend = [];
      if (variantsPayload) {
        for (const { arrayBuffer, ...meta } of variantsPayload) {
          variantsForSend.push({
            ...meta,
            pdfUploadId: await uploadQuoteDeliveryPdf({ idToken, arrayBuffer }),
          });
        }
      }

      const response = await fetch('/api/quote-signatures/send', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          quoteId: savedQuote.id,
          deliveryMode,
          pdfUploadId: await uploadQuoteDeliveryPdf({
            idToken,
            arrayBuffer: pdfDocument.arrayBuffer,
          }),
          pdfInfo,
          ...(variantsPayload ? { variants: variantsForSend } : {}),
          ...(monoVariant?.id ? { sentVariantId: monoVariant.id } : {}),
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

      setDeliveryMessage(
        deliveryMode === 'signature'
          ? 'Le devis a été envoyé au client avec son lien de signature.'
          : 'Le devis a été envoyé au client par email.'
      );
      // Écran de fin : permet de fermer ce devis et d'enchaîner sur le suivant.
      setGenerationSuccess({
        mode: deliveryMode === 'signature' ? 'signature' : 'email',
        clientName:
          savedQuote?.clientName ||
          [clientData?.prenom, clientData?.nom].filter(Boolean).join(' ').trim() ||
          'votre client',
      });
    } catch (error) {
      setDeliveryError(error?.message || "Impossible d'envoyer le devis.");
    } finally {
      setDeliveryAction('');
    }
  };

  const hasQuoteInProgress = Boolean(
    clientData || cartItems.length > 0 || activeQuoteId
  );

  const headerActions = isViewingLockedQuote ? null : (
    <div className="flex items-center gap-2">
      {hasQuoteInProgress && (
        <button
          onClick={handleStartNewQuote}
          className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs sm:text-sm font-semibold text-slate-500 transition-all hover:bg-slate-50 hover:text-slate-900"
          title="Fermer ce devis et en démarrer un nouveau"
        >
          <FilePlus2 size={16} />
          <span className="hidden sm:inline">Nouveau devis</span>
        </button>
      )}
      {firebaseConfigured && user && canSaveCloudQuote && (
        <button
          onClick={() => void handleSaveQuote()}
          disabled={isSavingQuote}
          className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs sm:text-sm font-semibold text-slate-500 transition-all hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 disabled:cursor-not-allowed"
          title="Enregistrer le brouillon"
        >
          {isSavingQuote ? (
            <Loader2 size={16} className="animate-spin text-orange-500" />
          ) : (
            <CloudUpload size={16} className={saveMessage ? 'text-green-500' : ''} />
          )}
          <span className="hidden sm:inline">
            {isSavingQuote ? '...' : saveMessage ? 'Enregistre' : 'Enregistrer'}
          </span>
        </button>
      )}
      {currentStep > 1 && (
        <button
          onClick={handleGoBack}
          className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs sm:text-sm font-semibold text-slate-500 transition-all hover:bg-slate-50 hover:text-slate-900"
        >
          <ArrowLeft size={16} />
          <span className="hidden sm:inline">Retour</span>
        </button>
      )}
    </div>
  );

  const variantBar = (
    <div className="mx-auto w-full max-w-6xl">
      <VariantBar
        variantsMode={variantsMode}
        variants={materializedVariants}
        activeVariantId={activeVariantId}
        maxVariants={MAX_VARIANTS}
        onEnable={handleEnableVariants}
        onSelect={handleSelectVariant}
        onAdd={handleAddVariant}
        onRename={handleRenameVariant}
        onDelete={handleDeleteVariant}
        onReorder={handleReorderVariant}
      />
      {variantNotice && (
        <p className="mb-3 -mt-2 px-1 text-xs font-semibold text-amber-600">{variantNotice}</p>
      )}
    </div>
  );

  return (
    <AppShell
      title="Nouveau Devis"
      actions={headerActions}
    >
      <EmailConfirmationModal
        confirmation={emailConfirmation}
        onConfirm={confirmEmail}
        onCancel={cancelEmail}
      />
      {(quoteLoadError || saveError || (saveMessage && isSavingQuote === false)) && (
        <div className="mx-auto mb-4 max-w-3xl px-4 sm:px-0">
          {quoteLoadError && (
            <div className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-600 border border-red-100">
              {quoteLoadError}
            </div>
          )}
          {saveError && !quoteLoadError && (
            <div className="rounded-xl bg-orange-50 p-3 text-sm font-semibold text-orange-600 border border-orange-100">
              {saveError}
            </div>
          )}
        </div>
      )}

      {isLoadingQuote && (
        <div className="mx-auto mb-8 max-w-6xl rounded-2xl border border-slate-200 bg-white px-5 py-4 text-sm text-slate-500 shadow-sm">
          Chargement du devis cloud...
        </div>
      )}

      {isViewingLockedQuote && (
        <div className="mx-auto mb-8 max-w-xl px-4 sm:px-0">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-700">
              <Lock size={22} />
            </div>
            <h2 className="mt-4 text-lg font-black text-slate-900">Devis signé, non modifiable</h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">
              {lockedSignedQuote.title || 'Ce devis'} a été signé par le client : son contenu est figé.
              Pour le faire évoluer, créez une copie — elle repart en brouillon avec un nouveau numéro,
              variantes comprises.
            </p>
            <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
              <button
                type="button"
                onClick={handleDuplicateLockedQuote}
                disabled={isDuplicatingLocked}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-orange-500 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-orange-600 disabled:opacity-50"
              >
                {isDuplicatingLocked ? <Loader2 size={15} className="animate-spin" /> : <FilePlus2 size={15} />}
                Dupliquer pour modifier
              </button>
              <button
                type="button"
                onClick={() => router.push('/devis')}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
              >
                <FolderOpen size={15} />
                Retour à Mes devis
              </button>
            </div>
          </div>
        </div>
      )}

      {!isViewingLockedQuote && draftRestored && !activeQuoteId && (
        <div className="mx-auto mb-4 max-w-3xl px-4 sm:px-0">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-orange-100 bg-orange-50 px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-orange-700">
              <RotateCcw size={15} className="shrink-0" />
              <span className="truncate">Brouillon récupéré.</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={handleDiscardDraft}
                className="rounded-lg px-3 py-1.5 text-xs font-bold text-orange-700 transition hover:bg-orange-100"
              >
                Effacer et recommencer
              </button>
              <button
                type="button"
                onClick={() => setDraftRestored(false)}
                className="rounded-lg p-1.5 text-orange-400 transition hover:bg-orange-100 hover:text-orange-600"
                aria-label="Masquer"
              >
                <X size={15} />
              </button>
            </div>
          </div>
        </div>
      )}

      {!isViewingLockedQuote && (
      <>
      <div className="mx-auto mb-5 flex max-w-3xl items-center justify-center gap-1 sm:mb-8 sm:gap-2">
        {STEPS.map((step, index) => {
          const Icon = step.icon;
          const isActive = step.number === currentStep;
          const isCompleted = step.number < currentStep;

          return (
            <div key={step.number} className="flex items-center gap-1 sm:gap-2">
              <div
                className={`flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-2 text-xs font-bold transition-all sm:gap-2 sm:px-4 ${
                  isActive
                    ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/30'
                    : isCompleted
                      ? 'bg-green-100 text-green-700'
                      : 'bg-slate-100 text-slate-400'
                }`}
                onClick={() => {
                  if (isCompleted) setCurrentStep(step.number);
                }}
              >
                <Icon size={14} />
                <span className="hidden sm:inline">{step.label}</span>
              </div>
              {index < STEPS.length - 1 && (
                <div className={`h-px w-3 sm:w-6 ${isCompleted ? 'bg-green-300' : 'bg-slate-200'}`} />
              )}
            </div>
          );
        })}
      </div>

      {currentStep === 1 && (
        <ClientForm
          onNext={handleClientNext}
          initialData={clientData}
          reference={quoteReference}
          onReferenceChange={setQuoteReference}
          issueDateOverride={issueDateOverride}
          onIssueDateOverrideChange={setIssueDateOverride}
        />
      )}

      {currentStep === 2 && (
        <>
          {variantBar}
          <div className="mx-auto grid w-full max-w-6xl min-w-0 gap-6 sm:gap-8 lg:grid-cols-5">
            {editingItem && (
              <div className="fixed inset-0 z-40 bg-slate-900/30 backdrop-blur-sm lg:hidden" />
            )}
            <div
              className={`min-w-0 lg:col-span-3 ${
                editingItem
                  ? 'fixed inset-0 z-50 overflow-y-auto bg-white px-4 pb-6 pt-16 lg:static lg:z-auto lg:bg-transparent lg:px-0 lg:pb-0 lg:pt-0'
                  : ''
              }`}
            >
              <ProductSelector
                key={productSelectorEpoch}
                onAddToCart={handleAddToCart}
                cartItems={cartItems}
                editingItem={editingItem}
                onCancelEdit={() => setEditingItem(null)}
              />
            </div>

            <div ref={cartRef} id="cart-section" className="min-w-0 lg:col-span-2">
              <div className="min-w-0 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:self-start lg:overflow-y-auto lg:pr-1">
                {shouldShowPoseSafety && (
                  <div className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 shadow-sm">
                    <div className="flex items-start gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                        <AlertTriangle size={18} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-black text-amber-950">
                          Pose détectée
                        </p>
                        <p className="mt-1 break-words text-xs leading-5 text-amber-900">
                          Il manque : {poseSafety.missing.map((item) => item.label).join(' et ')}.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleDismissPoseSafety}
                        className="rounded-lg p-1.5 text-amber-700 transition hover:bg-amber-100"
                        aria-label="Ne pas ajouter ces services"
                      >
                        <X size={15} />
                      </button>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleAddMissingPoseServices}
                        className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-amber-600 px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-amber-700"
                      >
                        <Plus size={14} />
                        Ajouter au devis
                      </button>
                      <button
                        type="button"
                        onClick={handleDismissPoseSafety}
                        className="inline-flex items-center justify-center rounded-xl border border-amber-200 bg-white px-3 py-2 text-xs font-bold text-amber-800 transition hover:bg-amber-100"
                      >
                        Ne pas ajouter
                      </button>
                    </div>
                  </div>
                )}
                <Cart
                  items={cartItems}
                  tvaRate={tvaRate}
                  setTvaRate={setTvaRate}
                  onRemove={handleRemoveFromCart}
                  onDuplicate={handleDuplicateItem}
                  onEdit={handleEditItem}
                  onUpdateQuantity={handleUpdateQuantity}
                  onReorder={handleReorderItems}
                  onNext={() => setCurrentStep(3)}
                  editingItemId={editingItem?.id}
                />
              </div>
            </div>
          </div>

          {/* Floating cart bar — mobile only, when cart is scrolled out of view */}
          {cartItems.length > 0 && !cartVisible && (
            <div className="fixed bottom-16 left-0 right-0 z-30 px-3 lg:hidden" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
              <button
                type="button"
                onClick={scrollToCart}
                className="flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-xl shadow-slate-900/10"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange-500 text-white">
                    <ShoppingCart size={16} />
                  </div>
                  <div className="text-left">
                    <p className="text-xs font-bold text-slate-900">
                      {cartItems.length} article{cartItems.length > 1 ? 's' : ''}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {cartBarTotals.totalTTC.toFixed(2)} € TTC
                    </p>
                  </div>
                </div>
                <span className="rounded-xl bg-orange-500 px-4 py-2 text-xs font-bold text-white">
                  Voir panier
                </span>
              </button>
            </div>
          )}
        </>
      )}

      {currentStep === 3 && generationSuccess && (
        <QuoteGenerationSuccess
          clientName={generationSuccess.clientName}
          mode={generationSuccess.mode}
          isCloudAvailable={Boolean(firebaseConfigured && user)}
          onCreateNewQuote={resetQuoteState}
          onOpenSavedQuotes={() => router.push('/devis')}
          onReturnToSummary={() => setGenerationSuccess(null)}
        />
      )}

      {currentStep === 3 && !generationSuccess && (
        <>
          {variantBar}
          <QuoteSummary
          clientData={clientData}
          cartItems={cartItems}
          tvaRate={tvaRate}
          setTvaRate={setTvaRate}
          quoteSettings={quoteSettings}
          setQuoteSettings={setQuoteSettings}
          onGoBack={() => setCurrentStep(2)}
          onUpdateItem={handleAddToCart}
          onGeneratePdf={handleGeneratePdf}
          onBuildPreviewPdf={handleBuildPreviewPdf}
          onDownloadAgain={handleGeneratePdf}
          pdfGenerated={pdfGenerated}
          onSendQuote={(clientTypeOverride) =>
            void handleSendQuoteDelivery('email', clientTypeOverride)
          }
          onSendQuoteForSignature={(clientTypeOverride) =>
            void handleSendQuoteDelivery('signature', clientTypeOverride)
          }
          onClientTypeChange={handleClientTypeChange}
          isSendingDelivery={Boolean(deliveryAction)}
          activeDeliveryMode={deliveryAction}
          deliveryMessage={deliveryMessage}
          deliveryError={deliveryError}
          canSendQuoteDirectly={canSendQuoteDirectly}
          directSendHint={directSendHint}
          poseSafety={shouldShowPoseSafety ? poseSafety : null}
          onAddMissingPoseServices={handleAddMissingPoseServices}
          onDismissPoseSafety={handleDismissPoseSafety}
          companyInsurance={companyInsurance}
        />
        </>
      )}
      </>
      )}
    </AppShell>
  );
}




