'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  Eye,
  Layers,
  EyeOff,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquare,
  PenLine,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';

import AddressAutocomplete from '@/components/AddressAutocomplete';
import { euro, formatDate, getPartnerStatus, partnerFetch, percent } from '@/components/partner/partner-fetch';
import { DEFAULT_COMPANY_INSURANCE } from '@/lib/company-insurance.mjs';
import PartnerPhotos from '@/components/partner/PartnerPhotos';
import PartnerProductsCard, {
  partnerProductsFromInput,
  partnerProductsToInput,
} from '@/components/partner/PartnerProductsCard';
import { describePartnerFollowUp } from '@/lib/partner/partner-follow-up.mjs';
import { buildSigningShareLinks, buildSigningShareText } from '@/lib/partner/partner-share.mjs';
import { buildPartnerDrawingItem } from '@/lib/partner/partner-volet-drawing.mjs';
import { PARTNER_MAX_VARIANTS, partnerVariantLetter, partnerVariantName } from '@/lib/partner/partner-variants.mjs';
import { uploadQuoteDeliveryPdf } from '@/lib/quote-delivery-upload';

/**
 * Écran de devis du partenaire, pensé pour le téléphone, chez le client :
 * fiche client, volets solaires (cotes tableau), puis fenêtres, portes et
 * autres volets (prix du bureau −20 %), pose, évacuation, accessoires, remise.
 * Les prix sont calculés par le serveur à chaque modification ; le devis est
 * enregistré dans « Mes devis » de SARANGE, puis envoyé au client avec son
 * lien de signature, ou signé tout de suite sur cet appareil.
 *
 * « Écran client » masque tout ce qui concerne le partenaire (gain, remise
 * possible) pour montrer l'écran au client.
 */

const COLORS = [
  { id: 'blanc', label: 'Blanc' },
  { id: 'ral-7016', label: 'Gris anthracite RAL 7016' },
  { id: 'chene-dore', label: 'Chêne doré' },
  { id: 'autre', label: 'Autre teinte (prix à confirmer)' },
];

const POSE_TYPES = [
  { id: '', label: 'À préciser' },
  { id: 'facade', label: 'En façade' },
  { id: 'sous-linteau', label: 'Sous linteau' },
  { id: 'sous-linteau-inverse', label: 'Sous linteau inversé' },
];

const EMPTY_CLIENT = {
  clientType: 'PARTICULIER',
  civilite: '',
  prenom: '',
  nom: '',
  telephone: '',
  email: '',
  adresse: '',
  codePostal: '',
  ville: '',
  memeAdresseChantier: true,
  adresseChantier: '',
  codePostalChantier: '',
  villeChantier: '',
};

let voletSequence = 0;
const newVolet = () => {
  voletSequence += 1;
  return {
    id: `v${Date.now().toString(36)}${voletSequence}`,
    widthMm: '',
    heightMm: '',
    quantity: 1,
    color: 'blanc',
    unitPriceHt: '',
  };
};

/* ── Variantes : saisie propre à chaque variante (le client est commun) ── */

const snapshotFromInput = (input = {}) => {
  const dossier = input.dossier || {};
  return {
    withPose: dossier.withPose === true,
    vatRate: [5.5, 10].includes(dossier.vatRate) ? dossier.vatRate : 20,
    discountPercent: dossier.discountPercent ? String(dossier.discountPercent) : '',
    volets: (dossier.volets || []).map((volet) => ({
      id: volet.id,
      widthMm: volet.widthMm || '',
      heightMm: volet.heightMm || '',
      quantity: volet.quantity || 1,
      color: volet.color || 'blanc',
      unitPriceHt: volet.unitPriceHt || '',
    })),
    products: partnerProductsFromInput(dossier.products),
    accessories: Object.fromEntries((dossier.accessories || []).map((entry) => [entry.id, entry.quantity])),
    details: { volets: {}, removeOldShutters: false, note: '', ...(input.details || {}) },
    confirmations: dossier.forcedDiscountConfirmed ? { first: true, second: true } : { first: false, second: false },
  };
};

/** Saisie envoyée au serveur pour une variante (aucun prix n'est calculé ici). */
const toPricingInput = (snapshot) => ({
  dossier: {
    withPose: snapshot.withPose,
    vatRate: snapshot.withPose ? snapshot.vatRate : 20,
    discountPercent: Number(String(snapshot.discountPercent).replace(',', '.')) || 0,
    forcedDiscountConfirmed: snapshot.confirmations.first && snapshot.confirmations.second,
    // Volet solaire laissé vide (ni largeur ni hauteur) : ignoré, pour un
    // devis de fenêtres seules.
    volets: snapshot.volets.filter((volet) => volet.widthMm || volet.heightMm).map((volet) => ({
      id: volet.id,
      widthMm: Number(volet.widthMm) || 0,
      heightMm: Number(volet.heightMm) || 0,
      quantity: Number(volet.quantity) || 0,
      color: volet.color,
      ...(Number(String(volet.unitPriceHt).replace(',', '.')) > 0
        ? { unitPriceHt: Number(String(volet.unitPriceHt).replace(',', '.')) }
        : {}),
    })),
    products: partnerProductsToInput(snapshot.products || []),
    accessories: Object.entries(snapshot.accessories)
      .filter(([, quantity]) => Number(quantity) > 0)
      .map(([id, quantity]) => ({ id, quantity: Number(quantity) })),
  },
  details: snapshot.details,
});

let variantSequence = 0;
const newVariantId = () => {
  variantSequence += 1;
  return `var-${Date.now().toString(36).slice(-6)}${variantSequence}`;
};

const inputClass =
  'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 focus:border-[#0F172A] focus:outline-none disabled:bg-slate-100';
const labelClass = 'block text-xs font-semibold uppercase tracking-wide text-slate-500';

function Card({ title, children, aside }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-slate-900">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Field({ label, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className={labelClass}>{label}</span>
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

/** PDF du devis tel qu'enregistré (même générateur que le bureau). */
const buildPdf = async (saved) => {
  const { buildMultiVariantQuotePdfDocument, buildQuotePdfDocument, renderMenuiserieToDataURL } = await import(
    '@/lib/pdf-generator'
  );
  const payload = saved.quote.payload;
  // Schéma de chaque volet, dessiné comme au bureau, pour ce PDF seulement
  // (rien n'est ajouté au devis enregistré).
  const withDrawings = (items = []) =>
    items.map((item) => {
      const drawingItem = item.customImage ? null : buildPartnerDrawingItem(item);
      const drawing = drawingItem ? renderMenuiserieToDataURL(drawingItem) : null;
      return drawing?.dataUrl ? { ...item, customImage: drawing.dataUrl } : item;
    });
  const options = {
    quoteNumber: saved.quote.quoteNumber,
    issueDate: saved.quote.quoteIssuedAt,
    reference: payload.reference || '',
    cgvSnapshot: payload.cgvSnapshot || undefined,
    insurance: DEFAULT_COMPANY_INSURANCE,
  };
  const multi = payload.variantsMode === true && (payload.variants || []).length > 1;
  // Variantes : PDF comparatif (envoyé au client) et PDF signable de chacune.
  const pdf = multi
    ? await buildMultiVariantQuotePdfDocument(
        payload.clientData,
        payload.variants.map((variant) => ({ ...variant, cartItems: withDrawings(variant.cartItems) })),
        options
      )
    : await buildQuotePdfDocument(payload.clientData, withDrawings(payload.cartItems), payload.tvaRate, payload.quoteSettings, options);
  return {
    variantDocuments: multi ? pdf.variantDocuments || [] : null,
    arrayBuffer: pdf.arrayBuffer,
    pdfInfo: {
      filename: pdf.filename,
      quoteNumber: pdf.quoteNumber,
      issueDate: pdf.issueDate,
      totalHT: pdf.totals?.totalHT || 0,
      totalTTC: pdf.totals?.totalTTC || 0,
      quantityWithPose: pdf.totals?.quantityWithPose || 0,
      tvaRate: pdf.tvaRate,
      paymentMilestones: pdf.paymentMilestones || null,
      signatureAnchors: pdf.signatureAnchors,
    },
  };
};

/** Lien de signature à transmettre aussi par SMS ou WhatsApp. */
function ShareSigningLink({ signingUrl, client, quoteNumber, advisorName }) {
  const text = buildSigningShareText({ clientFirstName: client.prenom, quoteNumber, signingUrl, advisorName });
  const links = buildSigningShareLinks({ phone: client.telephone, text });
  return (
    <div className="flex flex-wrap gap-2">
      <a href={links.sms} className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700">
        <MessageSquare size={16} /> SMS
      </a>
      <a href={links.whatsapp} target="_blank" rel="noopener noreferrer"
        className="inline-flex h-10 items-center gap-2 rounded-xl border border-emerald-300 bg-white px-4 text-sm font-semibold text-emerald-800">
        <MessageCircle size={16} /> WhatsApp
      </a>
    </div>
  );
}

export default function PartnerQuoteEditor({ user, catalog, quoteId: initialQuoteId = '', onClose, onOpenQuote }) {
  const [quoteId, setQuoteId] = useState(initialQuoteId);
  const [loadingQuote, setLoadingQuote] = useState(Boolean(initialQuoteId));
  const [quoteState, setQuoteState] = useState(null);
  const [dirty, setDirty] = useState(false);

  const [client, setClient] = useState(EMPTY_CLIENT);
  const [withPose, setWithPose] = useState(false);
  const [vatRate, setVatRate] = useState(10);
  const [discountPercent, setDiscountPercent] = useState('');
  const [volets, setVolets] = useState(() => [newVolet()]);
  const [products, setProducts] = useState([]);
  const [details, setDetails] = useState({ volets: {}, removeOldShutters: false, note: '' });
  const [accessories, setAccessories] = useState({});
  const [confirmations, setConfirmations] = useState({ first: false, second: false });
  // Variantes : la variante affichée vit dans les états ci-dessus ; les autres
  // gardent leur saisie dans `snapshot`. Une seule variante = devis classique.
  const [variantList, setVariantList] = useState([{ id: 'var-1', name: '', snapshot: null }]);
  const [activeVariantId, setActiveVariantId] = useState('var-1');

  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [clientScreen, setClientScreen] = useState(false);

  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingSend, setPendingSend] = useState('');
  const [sendMessage, setSendMessage] = useState('');
  const [defaultSendMessage, setDefaultSendMessage] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [advisorName, setAdvisorName] = useState('');
  const [sent, setSent] = useState(null);
  const topRef = useRef(null);

  // ── Réouverture d'un devis enregistré ────────────────────────────────────
  useEffect(() => {
    if (!initialQuoteId) return undefined;
    let cancelled = false;
    partnerFetch(user, `/api/partner/quotes?id=${encodeURIComponent(initialQuoteId)}`)
      .then((data) => {
        if (cancelled) return;
        setClient({ ...EMPTY_CLIENT, ...(data.client || {}) });
        const list = Array.isArray(data.variants) && data.variants.length > 1
          ? data.variants.map((variant) => ({ id: variant.id, name: variant.name || '', snapshot: snapshotFromInput(variant.input) }))
          : [{ id: 'var-1', name: '', snapshot: snapshotFromInput(data.input) }];
        // Devis signé : on ouvre la variante choisie par le client.
        const active = list.find((variant) => variant.id === data.selectedVariantId) || list[0];
        setVariantList(list);
        setActiveVariantId(active.id);
        applySnapshot(active.snapshot);
        setQuoteState(data);
      })
      .catch((loadError) => !cancelled && setError(loadError.message))
      .finally(() => !cancelled && setLoadingQuote(false));
    return () => {
      cancelled = true;
    };
  }, [initialQuoteId, user]);

  // Message d'envoi proposé : celui du profil, sinon le message par défaut.
  useEffect(() => {
    let cancelled = false;
    partnerFetch(user, '/api/partner/profile')
      .then((data) => {
        if (cancelled) return;
        const message = data.profile?.message || data.defaults?.message || '';
        setDefaultSendMessage(message);
        setSendMessage(message);
        setAdvisorName(data.profile?.displayName || data.defaults?.displayName || '');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [user]);

  function applySnapshot(snapshot) {
    setWithPose(snapshot.withPose);
    setVatRate(snapshot.vatRate);
    setDiscountPercent(snapshot.discountPercent);
    setVolets(snapshot.volets.length || snapshot.products?.length ? snapshot.volets : [newVolet()]);
    setProducts(snapshot.products || []);
    setAccessories(snapshot.accessories);
    setDetails(snapshot.details);
    setConfirmations(snapshot.confirmations);
  }
  const captureSnapshot = () => ({ withPose, vatRate, discountPercent, volets, products, accessories, details, confirmations });

  const locked = quoteState?.status === 'signed';
  const touch = () => {
    setDirty(true);
    setNotice('');
    setSent(null);
  };

  // ── Saisie envoyée au serveur (aucun prix n'est calculé ici) ──────────────
  const pricingInput = useMemo(
    () => toPricingInput({ withPose, vatRate, discountPercent, confirmations, volets, products, accessories, details }),
    [withPose, vatRate, discountPercent, confirmations, volets, products, accessories, details]
  );

  useEffect(() => {
    if (loadingQuote) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      try {
        const data = await partnerFetch(user, '/api/partner/quotes', {
          method: 'POST',
          body: { action: 'preview', quoteId, input: pricingInput },
        });
        if (cancelled) return;
        setPreview(data);
        setPreviewError('');
      } catch (requestError) {
        if (!cancelled) setPreviewError(requestError.message);
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pricingInput, loadingQuote, user, quoteId]);

  const pricing = preview?.pricing || null;
  const linesById = useMemo(
    () => new Map((pricing?.lines || []).map((line) => [line.id, line])),
    [pricing]
  );
  const partner = pricing?.partner;
  const issues = (pricing?.status?.issues || []).filter((issue) => issue.code !== 'discount-needs-confirmation');

  // ── Modifications ────────────────────────────────────────────────────────
  const updateClient = (key, value) => {
    setClient((current) => ({ ...current, [key]: value }));
    touch();
  };
  const updateVolet = (id, key, value) => {
    setVolets((current) => current.map((volet) => (volet.id === id ? { ...volet, [key]: value } : volet)));
    touch();
  };
  const updateDetail = (id, key, value) => {
    setDetails((current) => ({
      ...current,
      volets: { ...current.volets, [id]: { ...(current.volets?.[id] || {}), [key]: value } },
    }));
    touch();
  };
  const removeVolet = (id) => {
    // Le dernier volet solaire peut partir quand le devis a d'autres produits.
    setVolets((current) => (current.length > 1 || products.length ? current.filter((volet) => volet.id !== id) : current));
    touch();
  };
  const changeProducts = (next) => {
    setProducts(next);
    setConfirmations({ first: false, second: false });
    touch();
  };
  const changeDiscount = (value) => {
    setDiscountPercent(value);
    setConfirmations({ first: false, second: false });
    touch();
  };

  // ── Variantes ────────────────────────────────────────────────────────────
  const multiVariant = variantList.length > 1;
  const activeIndex = Math.max(0, variantList.findIndex((variant) => variant.id === activeVariantId));
  const activeName = partnerVariantName(variantList[activeIndex], activeIndex);

  const switchVariant = (id) => {
    if (id === activeVariantId) return;
    const target = variantList.find((variant) => variant.id === id);
    if (!target?.snapshot) return;
    const current = captureSnapshot();
    setVariantList((list) => list.map((variant) => (variant.id === activeVariantId ? { ...variant, snapshot: current } : variant)));
    applySnapshot(target.snapshot);
    setActiveVariantId(id);
  };

  /** Nouvelle variante, copie de celle affichée (pose inversée si demandé). */
  const addVariant = ({ togglePose = false } = {}) => {
    if (variantList.length >= PARTNER_MAX_VARIANTS) return;
    const current = captureSnapshot();
    const id = newVariantId();
    const copy = { ...current, withPose: togglePose ? !current.withPose : current.withPose };
    setVariantList((list) => [
      ...list.map((variant) => (variant.id === activeVariantId ? { ...variant, snapshot: current } : variant)),
      { id, name: togglePose ? (copy.withPose ? 'Avec pose' : 'Fourniture seule') : '', snapshot: copy },
    ]);
    applySnapshot(copy);
    setActiveVariantId(id);
    touch();
  };

  const renameVariant = (id, name) => {
    setVariantList((list) => list.map((variant) => (variant.id === id ? { ...variant, name } : variant)));
    touch();
  };

  const removeVariant = (id) => {
    if (variantList.length < 2) return;
    if (!window.confirm('Retirer cette variante du devis ?')) return;
    const rest = variantList.filter((variant) => variant.id !== id);
    if (id === activeVariantId) {
      applySnapshot(rest[0].snapshot);
      setActiveVariantId(rest[0].id);
    }
    setVariantList(rest);
    touch();
  };

  // ── Enregistrement et envoi ──────────────────────────────────────────────
  const buildSaveInput = () =>
    multiVariant
      ? {
          client,
          variants: variantList.map((variant) => ({
            id: variant.id,
            name: variant.name,
            ...(variant.id === activeVariantId ? pricingInput : toPricingInput(variant.snapshot)),
          })),
        }
      : // Une seule variante : dit explicitement au serveur que le devis n'en a
        // plus, pour qu'il retire les anciennes (lib/partner/partner-variants.mjs).
        { ...pricingInput, client, variantsMode: false };

  const save = async () => {
    const saved = await partnerFetch(user, '/api/partner/quotes', {
      method: 'POST',
      body: { action: 'save', quoteId, input: buildSaveInput() },
    });
    setQuoteId(saved.quoteId);
    setQuoteState(saved.state);
    setDirty(false);
    return saved;
  };

  const handleSave = async () => {
    setBusy('save');
    setError('');
    try {
      const saved = await save();
      setNotice(`Devis ${saved.quote.quoteNumber} enregistré.`);
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy('');
    }
  };

  const askSend = (mode) => {
    setError('');
    if (!client.email) {
      setError("Ajoutez l'e-mail du client : le lien de signature lui est envoyé.");
      return;
    }
    // Devis déjà envoyé et inchangé : signer sur place sans renvoyer.
    if (mode === 'sign' && !dirty && quoteState?.signingUrl) {
      window.location.assign(quoteState.signingUrl);
      return;
    }
    setPendingSend(mode);
  };

  const runSend = async (mode) => {
    setPendingSend('');
    setBusy(mode);
    setError('');
    try {
      const saved = await save();
      if (!saved.canSend) throw new Error(saved.issues?.[0]?.message || 'Ce devis ne peut pas encore être envoyé.');
      if (saved.sendIssues?.length) throw new Error(saved.sendIssues[0]);
      const { arrayBuffer, pdfInfo, variantDocuments } = await buildPdf(saved);
      const idToken = await user.getIdToken();
      const upload = (buffer) => uploadQuoteDeliveryPdf({ idToken, arrayBuffer: buffer, endpoint: '/api/partner/upload' });
      const pdfUploadId = await upload(arrayBuffer);
      // Variantes : le PDF signable de chacune (le client signe celle qu'il choisit).
      const variants = [];
      for (const variant of variantDocuments || []) {
        variants.push({
          id: variant.id,
          totalHT: variant.totalHT,
          totalTTC: variant.totalTTC,
          paymentMilestones: variant.paymentMilestones || null,
          filename: variant.filename,
          signatureAnchors: variant.signatureAnchors || null,
          pdfUploadId: await upload(variant.arrayBuffer),
        });
      }
      const result = await partnerFetch(user, '/api/partner/send', {
        method: 'POST',
        body: { quoteId: saved.quoteId, pdfUploadId, pdfInfo, message: sendMessage, ...(variants.length ? { variants } : {}) },
      });
      setQuoteState(result);
      if (mode === 'sign' && result.signingUrl) {
        window.location.assign(result.signingUrl);
        return;
      }
      setSent({ email: client.email, quoteNumber: result.quoteNumber, signingUrl: result.signingUrl });
      topRef.current?.scrollIntoView({ behavior: 'smooth' });
    } catch (sendError) {
      setError(sendError.message);
    } finally {
      setBusy('');
    }
  };

  const handleDuplicate = async () => {
    setBusy('duplicate');
    setError('');
    try {
      const copy = await partnerFetch(user, '/api/partner/quotes', { method: 'POST', body: { action: 'duplicate', quoteId } });
      onOpenQuote?.(copy.quoteId);
    } catch (duplicateError) {
      setError(duplicateError.message);
      setBusy('');
    }
  };

  const handleDelete = async () => {
    setBusy('delete');
    setError('');
    try {
      await partnerFetch(user, '/api/partner/quotes', { method: 'POST', body: { action: 'delete', quoteId } });
      onClose();
    } catch (deleteError) {
      setError(deleteError.message);
      setConfirmDelete(false);
      setBusy('');
    }
  };

  if (loadingQuote) {
    return (
      <div className="flex items-center justify-center gap-2 p-10 text-slate-500">
        <Loader2 className="animate-spin" size={18} /> Ouverture du devis…
      </div>
    );
  }

  const status = quoteState ? getPartnerStatus(quoteState.status) : null;
  const evacuationHt = preview?.evacuation?.amountHt || 0;
  const canSend = Boolean(pricing?.status?.canSend) && !locked && !busy;
  const suppliesHt = pricing
    ? (pricing.lines || []).reduce((sum, line) => sum + (line.totalHt || 0), 0) +
      (pricing.accessories || []).reduce((sum, item) => sum + (item.totalHt || 0), 0) +
      (pricing.products?.suppliesHt || 0)
    : 0;
  const productsPoseHt = pricing?.products?.poseTotalHt || 0;
  const poseHt = (pricing?.pose?.totalHt || 0) + productsPoseHt;
  const hasProducts = products.length > 0;

  return (
    <div className="space-y-4 pb-40" ref={topRef}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onClose}
          className="inline-flex h-10 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600">
          <ArrowLeft size={16} /> Mes devis
        </button>
        <div className="flex items-center gap-2">
          {quoteState?.quoteNumber ? <span className="text-sm font-bold text-slate-700">{quoteState.quoteNumber}</span> : null}
          {status ? <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${status.className}`}>{status.label}</span> : null}
          <button type="button" onClick={() => setClientScreen((value) => !value)}
            className={`inline-flex h-10 items-center gap-1 rounded-xl border px-3 text-sm font-semibold ${clientScreen ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-slate-200 bg-white text-slate-600'}`}
            title={clientScreen ? 'Réafficher mes montants' : 'Masquer mes montants pour montrer l’écran au client'}>
            {clientScreen ? <Eye size={16} /> : <EyeOff size={16} />}
            {clientScreen ? 'Mes montants' : 'Écran client'}
          </button>
        </div>
      </div>

      {sent ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
          <p className="flex items-center gap-2 font-bold"><CheckCircle2 size={18} /> Devis {sent.quoteNumber} envoyé à {sent.email}</p>
          <p className="mt-1 text-sm">Le client a reçu le devis et son lien de signature. Vous et SARANGE en avez une copie.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {sent.signingUrl ? (
              <a href={sent.signingUrl} className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-700 px-4 text-sm font-bold text-white">
                <PenLine size={16} /> Faire signer maintenant
              </a>
            ) : null}
            <button type="button" onClick={onClose} className="inline-flex h-10 items-center rounded-xl border border-emerald-300 bg-white px-4 text-sm font-semibold">
              Retour à mes devis
            </button>
          </div>
          {sent.signingUrl ? (
            <div className="mt-3">
              <p className="mb-2 text-sm">Envoyer aussi le lien par message :</p>
              <ShareSigningLink signingUrl={sent.signingUrl} client={client} quoteNumber={sent.quoteNumber} advisorName={advisorName} />
            </div>
          ) : null}
        </div>
      ) : !dirty && quoteState?.signingUrl ? (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
          <p className="mb-2">Devis envoyé{quoteState.sentAt ? ` le ${formatDate(quoteState.sentAt)}` : ''} : renvoyer le lien de signature par message.</p>
          <ShareSigningLink signingUrl={quoteState.signingUrl} client={client} quoteNumber={quoteState.quoteNumber} advisorName={advisorName} />
        </div>
      ) : null}

      {quoteId && !dirty ? (
        <div className="flex justify-end">
          <button type="button" onClick={() => void handleDuplicate()} disabled={Boolean(busy)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600 disabled:opacity-40">
            {busy === 'duplicate' ? <Loader2 size={15} className="animate-spin" /> : <Copy size={15} />} Dupliquer ce devis
          </button>
        </div>
      ) : null}

      {locked ? (
        <p className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">
          Devis signé{quoteState?.signedAt ? ` le ${formatDate(quoteState.signedAt)}` : ''} : il ne peut plus être modifié. SARANGE prend la suite (acompte, métrage, fabrication).
        </p>
      ) : quoteState && ['sent', 'viewed'].includes(quoteState.status) && dirty ? (
        <p className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Ce devis a déjà été envoyé : en l&apos;enregistrant modifié, l&apos;ancien lien de signature est désactivé et il faudra le renvoyer.
        </p>
      ) : null}

      <fieldset disabled={locked} className="space-y-4">
        {/* ── Client ── */}
        <Card title="Client">
          <div className="mb-3 flex gap-2">
            {[['PARTICULIER', 'Particulier'], ['PROFESSIONNEL', 'Professionnel']].map(([value, label]) => (
              <button key={value} type="button" onClick={() => updateClient('clientType', value)}
                className={`h-10 flex-1 rounded-xl border text-sm font-semibold ${client.clientType === value ? 'border-[#0F172A] bg-[#0F172A] text-white' : 'border-slate-200 bg-white text-slate-600'}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Field label="Civilité">
              <select className={inputClass} value={client.civilite} onChange={(event) => updateClient('civilite', event.target.value)}>
                <option value="">—</option>
                <option value="M">M.</option>
                <option value="MME">Mme</option>
                <option value="MME_M">Mme &amp; M.</option>
              </select>
            </Field>
            <Field label="Prénom">
              <input className={inputClass} autoComplete="off" value={client.prenom} onChange={(event) => updateClient('prenom', event.target.value)} />
            </Field>
            <Field label={client.clientType === 'PROFESSIONNEL' ? 'Société' : 'Nom'} className="col-span-2">
              <input className={inputClass} autoComplete="off" value={client.nom} onChange={(event) => updateClient('nom', event.target.value)} />
            </Field>
            <Field label="Téléphone" className="col-span-2">
              <input className={inputClass} type="tel" inputMode="tel" autoComplete="off" value={client.telephone} onChange={(event) => updateClient('telephone', event.target.value)} />
            </Field>
            <Field label="E-mail (lien de signature)" className="col-span-2">
              <input className={inputClass} type="email" inputMode="email" autoComplete="off" autoCapitalize="none" value={client.email} onChange={(event) => updateClient('email', event.target.value)} />
            </Field>
            <Field label="Adresse" className="col-span-2 md:col-span-4">
              <AddressAutocomplete
                id="partner-client-address"
                value={client.adresse}
                onChange={(value) => updateClient('adresse', value)}
                onSelect={({ adresse, codePostal, ville }) => {
                  setClient((current) => ({
                    ...current,
                    adresse: adresse || current.adresse,
                    codePostal: codePostal || current.codePostal,
                    ville: ville || current.ville,
                  }));
                  touch();
                }}
                placeholder="Numéro et rue, ville…"
              />
            </Field>
            <Field label="Code postal">
              <input className={inputClass} inputMode="numeric" value={client.codePostal} onChange={(event) => updateClient('codePostal', event.target.value)} />
            </Field>
            <Field label="Ville" className="md:col-span-3">
              <input className={inputClass} value={client.ville} onChange={(event) => updateClient('ville', event.target.value)} />
            </Field>
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" className="h-5 w-5" checked={client.memeAdresseChantier}
              onChange={(event) => updateClient('memeAdresseChantier', event.target.checked)} />
            Le chantier est à cette adresse
          </label>
          {!client.memeAdresseChantier ? (
            <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
              <Field label="Adresse du chantier" className="col-span-2 md:col-span-4">
                <AddressAutocomplete
                  id="partner-site-address"
                  value={client.adresseChantier}
                  onChange={(value) => updateClient('adresseChantier', value)}
                  onSelect={({ adresse, codePostal, ville }) => {
                    setClient((current) => ({
                      ...current,
                      adresseChantier: adresse || current.adresseChantier,
                      codePostalChantier: codePostal || current.codePostalChantier,
                      villeChantier: ville || current.villeChantier,
                    }));
                    touch();
                  }}
                  placeholder="Adresse du chantier"
                />
              </Field>
              <Field label="Code postal">
                <input className={inputClass} inputMode="numeric" value={client.codePostalChantier} onChange={(event) => updateClient('codePostalChantier', event.target.value)} />
              </Field>
              <Field label="Ville" className="md:col-span-3">
                <input className={inputClass} value={client.villeChantier} onChange={(event) => updateClient('villeChantier', event.target.value)} />
              </Field>
            </div>
          ) : null}
        </Card>
      </fieldset>

      {/* ── Variantes (au choix du client à la signature) ── */}
      {multiVariant || !locked ? (
        <section className={`rounded-2xl border p-3 ${multiVariant ? 'border-indigo-200 bg-indigo-50/60' : 'border-dashed border-slate-300 bg-white/60'}`}>
          {multiVariant ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Layers size={16} className="text-indigo-700" />
                {variantList.map((variant, index) => (
                  <button key={variant.id} type="button" onClick={() => switchVariant(variant.id)}
                    className={`h-9 max-w-[45%] truncate rounded-lg px-3 text-sm font-semibold ${variant.id === activeVariantId ? 'bg-indigo-700 text-white' : 'border border-indigo-200 bg-white text-indigo-800'}`}>
                    {partnerVariantName(variant, index)}
                    {locked && quoteState?.selectedVariantId === variant.id ? ' ✓' : ''}
                  </button>
                ))}
              </div>
              {!locked ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input className={`${inputClass} h-10 flex-1`} maxLength={60} value={variantList[activeIndex]?.name || ''}
                    placeholder={`Nom de la variante ${partnerVariantLetter(activeIndex)} (ex. Avec pose, Anthracite…)`}
                    onChange={(event) => renameVariant(activeVariantId, event.target.value)} />
                  <button type="button" onClick={() => removeVariant(activeVariantId)} title="Retirer cette variante"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500">
                    <Trash2 size={16} />
                  </button>
                </div>
              ) : null}
              <p className="mt-2 text-xs text-indigo-900">
                {locked
                  ? 'Le client a signé la variante cochée.'
                  : `Vous modifiez « ${activeName} ». Le client recevra un comparatif et signera la variante de son choix.`}
              </p>
            </>
          ) : (
            <p className="flex items-center gap-2 text-sm text-slate-600">
              <Layers size={16} className="text-slate-400" /> Proposer plusieurs options au client ?
            </p>
          )}
          {!locked && variantList.length < PARTNER_MAX_VARIANTS ? (
            <div className="mt-2 flex flex-wrap gap-2 text-sm">
              <button type="button" onClick={() => addVariant({ togglePose: true })}
                className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 font-semibold text-slate-700">
                <Plus size={14} /> Variante {withPose ? 'sans' : 'avec'} pose
              </button>
              <button type="button" onClick={() => addVariant()}
                className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 font-semibold text-slate-700">
                <Copy size={14} /> Copier en nouvelle variante
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      <fieldset disabled={locked} className="space-y-4">
        {/* ── Volets ── */}
        <Card
          title="Volets roulants solaires"
          aside={catalog?.bounds ? (
            <span className="text-xs text-slate-400">Cotes tableau, jusqu&apos;à {catalog.bounds.maxWidth} × {catalog.bounds.maxHeight} mm</span>
          ) : null}
        >
          <div className="space-y-3">
            {volets.map((volet, index) => {
              const line = linesById.get(volet.id);
              const detail = details.volets?.[volet.id] || {};
              return (
                <div key={volet.id} className="rounded-xl border border-slate-200 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <input className={`${inputClass} font-semibold`} placeholder={`Volet ${index + 1} — pièce (ex. Chambre 1)`}
                      value={detail.room || ''} onChange={(event) => updateDetail(volet.id, 'room', event.target.value)} />
                    <button type="button" onClick={() => removeVolet(volet.id)} disabled={volets.length < 2 && !hasProducts}
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 disabled:opacity-30"
                      title="Retirer ce volet">
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <Field label="Largeur (mm)">
                      <input className={inputClass} type="number" inputMode="numeric" value={volet.widthMm}
                        onChange={(event) => updateVolet(volet.id, 'widthMm', event.target.value)} />
                    </Field>
                    <Field label="Hauteur (mm)">
                      <input className={inputClass} type="number" inputMode="numeric" value={volet.heightMm}
                        onChange={(event) => updateVolet(volet.id, 'heightMm', event.target.value)} />
                    </Field>
                    <Field label="Quantité">
                      <input className={inputClass} type="number" inputMode="numeric" min={1} value={volet.quantity}
                        onChange={(event) => updateVolet(volet.id, 'quantity', event.target.value)} />
                    </Field>
                    <Field label="Teinte" className="col-span-3 md:col-span-1">
                      <select className={inputClass} value={volet.color} onChange={(event) => updateVolet(volet.id, 'color', event.target.value)}>
                        {COLORS.map((color) => <option key={color.id} value={color.id}>{color.label}</option>)}
                      </select>
                    </Field>
                    {volet.color === 'autre' ? (
                      <Field label="Teinte demandée (RAL, référence…)" className="col-span-3">
                        <input className={inputClass} maxLength={60} placeholder="ex. RAL 7016 sablé"
                          value={detail.colorName || ''} onChange={(event) => updateDetail(volet.id, 'colorName', event.target.value)} />
                      </Field>
                    ) : null}
                    <Field label="Type de pose" className="col-span-3 md:col-span-1">
                      <select className={inputClass} value={detail.poseType || ''} onChange={(event) => updateDetail(volet.id, 'poseType', event.target.value)}>
                        {POSE_TYPES.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
                      </select>
                    </Field>
                    <Field label="Prix HT / volet" className="col-span-3 md:col-span-1">
                      <input className={inputClass} type="number" inputMode="decimal" step="0.01"
                        placeholder={line && !line.error ? String(line.publicUnitHt) : 'Prix grille'}
                        value={volet.unitPriceHt} onChange={(event) => updateVolet(volet.id, 'unitPriceHt', event.target.value)} />
                    </Field>
                    {!clientScreen ? (
                      <Field label="Cotes et remarques pour SARANGE (hors devis)" className="col-span-3">
                        <input className={inputClass} maxLength={400} placeholder="ex. linteau 15 cm, coffre existant à déposer, 2e étage"
                          value={detail.siteNote || ''} onChange={(event) => updateDetail(volet.id, 'siteNote', event.target.value)} />
                      </Field>
                    ) : null}
                  </div>
                  {line ? (
                    line.error ? (
                      <p className="mt-2 rounded-lg bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">
                        {line.error === 'out-of-grid' ? 'Hors grille : contactez SARANGE.' : 'Quantité manquante.'}
                      </p>
                    ) : (
                      <p className="mt-2 text-xs text-slate-500">
                        {clientScreen ? '' : `Grille ${line.gridWidth} × ${line.gridHeight} · coffre ${line.coffreMm} mm · `}moteur {line.motorNm} Nm ·{' '}
                        <strong className="text-slate-800">{euro(line.unitHt)} HT</strong>
                        {line.quantity > 1 ? ` × ${line.quantity} = ${euro(line.totalHt)} HT` : ''}
                        {line.pricePending ? ' · prix à confirmer par SARANGE' : ''}
                        {!clientScreen && !line.validated ? ' · taille à valider techniquement' : ''}
                      </p>
                    )
                  ) : null}
                </div>
              );
            })}
          </div>
          <button type="button" onClick={() => { setVolets((current) => [...current, newVolet()]); touch(); }}
            className="mt-3 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 text-sm font-semibold text-slate-600">
            <Plus size={16} /> Ajouter un volet
          </button>
        </Card>

        {/* ── Autres produits (prix du bureau −20 %) ── */}
        <PartnerProductsCard products={products} onChange={changeProducts} lines={pricing?.products?.lines}
          withPose={withPose} clientScreen={clientScreen} />

        {/* ── Pose ── */}
        <Card title="Pose">
          <div className="flex gap-2">
            {[[false, 'Fourniture seule'], [true, 'Avec pose (Île-de-France)']].map(([value, label]) => (
              <button key={label} type="button" onClick={() => { setWithPose(value); touch(); }}
                className={`h-11 flex-1 rounded-xl border text-sm font-semibold ${withPose === value ? 'border-[#0F172A] bg-[#0F172A] text-white' : 'border-slate-200 bg-white text-slate-600'}`}>
                {label}
              </button>
            ))}
          </div>
          {withPose ? (
            <div className="mt-3 space-y-3">
              {pricing?.pose ? (
                <p className="text-sm text-slate-600">
                  Pose des volets solaires : {pricing.pose.quantity} × {euro(pricing.pose.perVoletHt)} HT = <strong>{euro(pricing.pose.totalHt)} HT</strong>
                </p>
              ) : null}
              {productsPoseHt ? (
                <p className="text-sm text-slate-600">
                  Pose des autres produits : <strong>{euro(productsPoseHt)} HT</strong>
                </p>
              ) : null}
              {pricing?.pose || productsPoseHt ? (
                <p className="text-xs text-slate-400">Prix de pose dégressif selon le nombre total d&apos;appareils du chantier.</p>
              ) : null}
              <Field label="TVA">
                <select className={inputClass} value={vatRate} onChange={(event) => { setVatRate(Number(event.target.value)); touch(); }}>
                  <option value={5.5}>5,5 % — rénovation énergétique, logement de plus de 2 ans</option>
                  <option value={10}>10 % — logement de plus de 2 ans</option>
                  <option value={20}>20 %</option>
                </select>
              </Field>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" className="h-5 w-5" checked={details.removeOldShutters}
                  onChange={(event) => { setDetails((current) => ({ ...current, removeOldShutters: event.target.checked })); touch(); }} />
                Anciens volets ou menuiseries à déposer et évacuer{details.removeOldShutters && evacuationHt ? ` (${euro(evacuationHt)} HT)` : ''}
              </label>
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-500">
              TVA 20 %. Cotes tableau fournies par le client ; retrait à l&apos;atelier ou livraison sur demande (chiffrée par SARANGE).
            </p>
          )}
        </Card>

        {/* ── Accessoires ── */}
        <Card title="Commandes et domotique">
          <ul className="divide-y divide-slate-100">
            {(catalog?.accessories || []).map((accessory) => {
              const quantity = Number(accessories[accessory.id]) || 0;
              const setQuantity = (value) => {
                setAccessories((current) => ({ ...current, [accessory.id]: Math.max(0, Math.min(99, value)) }));
                touch();
              };
              return (
                <li key={accessory.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-800">{accessory.label}</p>
                    <p className="text-xs text-slate-500">{euro(accessory.publicHt)} HT</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" onClick={() => setQuantity(quantity - 1)} disabled={!quantity}
                      className="h-10 w-10 rounded-xl border border-slate-200 text-lg font-bold text-slate-600 disabled:opacity-30">−</button>
                    <span className="w-8 text-center font-bold">{quantity}</span>
                    <button type="button" onClick={() => setQuantity(quantity + 1)}
                      className="h-10 w-10 rounded-xl border border-slate-200 text-lg font-bold text-slate-600">+</button>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs text-slate-400">Chaque volet est livré avec son émetteur individuel.</p>
        </Card>

        {/* ── Remise ── */}
        <Card title="Remise">
          <Field label="Remise sur le devis (%)">
            <input className={inputClass} type="number" inputMode="decimal" min={0} max={100} step={0.5}
              value={discountPercent} onChange={(event) => changeDiscount(event.target.value)} />
          </Field>
          {!clientScreen && partner?.hasSolar ? (
            <p className="mt-2 text-xs text-slate-500">Volets solaires : remise possible sans toucher à votre part jusqu&apos;à {percent(partner.maxDiscountPercent)}.</p>
          ) : null}
          {!clientScreen && partner?.hasProducts ? (
            <p className="mt-2 text-xs text-slate-500">
              Fenêtres, portes et autres volets : la remise est prise sur votre part (jusqu&apos;à {percent(partner.productsMaxDiscountPercent)}).
            </p>
          ) : null}
          {partner?.forced && !partner.blocked ? (
            clientScreen ? (
              <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Remise à valider par votre conseiller.</p>
            ) : (
              <div className="mt-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="font-semibold">
                  Cette remise dépasse le maximum : elle est prise sur votre part. Vous gagnerez {euro(partner.amount)} au lieu de {euro(partner.standardAmount)}.
                </p>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="h-5 w-5" checked={confirmations.first}
                    onChange={(event) => { setConfirmations({ first: event.target.checked, second: false }); touch(); }} />
                  Je confirme prendre cette remise sur ma part.
                </label>
                <label className={`flex items-center gap-2 ${confirmations.first ? '' : 'opacity-40'}`}>
                  <input type="checkbox" className="h-5 w-5" disabled={!confirmations.first} checked={confirmations.second}
                    onChange={(event) => { setConfirmations((current) => ({ ...current, second: event.target.checked })); touch(); }} />
                  Je confirme une seconde fois : {euro(partner.amount)} pour moi sur ce dossier.
                </label>
              </div>
            )
          ) : null}
        </Card>

        {!clientScreen ? (
          <Card title="Note pour SARANGE">
            <textarea className={`${inputClass} min-h-[80px]`} placeholder="Accès, étage, exposition, contraintes… (n'apparaît pas sur le devis)"
              value={details.note} onChange={(event) => { setDetails((current) => ({ ...current, note: event.target.value })); touch(); }} />
          </Card>
        ) : null}
      </fieldset>

      {/* Photos : possibles aussi après signature (hors du formulaire verrouillé). */}
      {!clientScreen ? (
        <Card title="Photos du chantier">
          <PartnerPhotos user={user} quoteId={quoteId} title="" />
        </Card>
      ) : null}

      {locked ? (
        <Card title="Suivi du chantier">
          <ol className="space-y-2">
            {describePartnerFollowUp(quoteState?.followUp).steps.map((step) => (
              <li key={step.id} className="flex items-center gap-3 text-sm">
                <span className={`flex h-6 w-6 items-center justify-center rounded-full ${step.doneAt ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-400'}`}>
                  <CheckCircle2 size={14} />
                </span>
                <span className={step.doneAt ? 'font-semibold text-slate-900' : 'text-slate-500'}>{step.label}</span>
                {step.doneAt ? <span className="ml-auto text-xs text-slate-500">{formatDate(step.doneAt)}</span> : null}
              </li>
            ))}
          </ol>
          <p className="mt-2 text-xs text-slate-500">Mis à jour par SARANGE.</p>
        </Card>
      ) : null}

      {/* ── Totaux ── */}
      <Card title={multiVariant ? `Total · ${activeName}` : 'Total'} aside={previewLoading ? <Loader2 size={16} className="animate-spin text-slate-400" /> : null}>
        {previewError ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{previewError}</p> : null}
        {pricing ? (
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between"><dt>Fournitures HT</dt><dd>{euro(suppliesHt)}</dd></div>
            {poseHt ? <div className="flex justify-between"><dt>Pose HT</dt><dd>{euro(poseHt)}</dd></div> : null}
            {pricing.totals.discountHt > 0 ? (
              <div className="flex justify-between text-rose-700"><dt>Remise {percent(pricing.totals.discountPercent)}</dt><dd>− {euro(pricing.totals.discountHt)}</dd></div>
            ) : null}
            {pricing.totals.extrasHt > 0 ? <div className="flex justify-between"><dt>Évacuation HT</dt><dd>{euro(pricing.totals.extrasHt)}</dd></div> : null}
            <div className="flex justify-between border-t border-slate-100 pt-1 font-semibold"><dt>Total HT</dt><dd>{euro(pricing.totals.ht)}</dd></div>
            <div className="flex justify-between"><dt>TVA {percent(pricing.totals.vatRate)}</dt><dd>{euro(pricing.totals.vat)}</dd></div>
            <div className="flex justify-between text-xl font-black text-slate-900"><dt>Total TTC</dt><dd>{euro(pricing.totals.ttc)}</dd></div>
          </dl>
        ) : null}
        {!clientScreen && partner ? (
          <div className="mt-3 rounded-xl bg-emerald-50 p-3 text-emerald-900">
            <p className="text-base font-bold">Vous gagnez {euro(partner.amount)}</p>
            <p className="text-xs">{percent(partner.rate * 100)} du HT{pricing?.totals?.extrasHt > 0 ? ' (hors évacuation)' : ''}</p>
          </div>
        ) : null}
        {issues.length ? (
          <ul className="mt-3 space-y-1">
            {issues.map((issue) => (
              <li key={`${issue.code}-${issue.lineId || ''}`} className="rounded-lg bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">{issue.message}</li>
            ))}
          </ul>
        ) : null}
      </Card>

      {error ? <p className="rounded-2xl bg-red-50 p-3 text-sm font-semibold text-red-700">{error}</p> : null}
      {notice ? <p className="rounded-2xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{notice}</p> : null}

      {/* Suppression : discrète, en bas de page, avec confirmation. */}
      {quoteId && !locked ? (
        <div className="pt-4 text-center text-sm">
          {confirmDelete ? (
            <div className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-3 text-red-900">
              <p>
                Supprimer ce devis ?{['sent', 'viewed', 'expired'].includes(quoteState?.status) ? ' Son lien de signature ne fonctionnera plus.' : ''}
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setConfirmDelete(false)}
                  className="h-10 flex-1 rounded-xl border border-slate-200 bg-white font-semibold text-slate-600">Annuler</button>
                <button type="button" onClick={() => void handleDelete()} disabled={Boolean(busy)}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-red-700 font-bold text-white disabled:opacity-40">
                  {busy === 'delete' ? <Loader2 size={16} className="animate-spin" /> : null} Supprimer
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} className="text-slate-400 underline hover:text-red-700">
              Supprimer ce devis
            </button>
          )}
        </div>
      ) : null}

      {/* ── Actions (barre fixe en bas d'écran) ── */}
      {!locked ? (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 p-3 shadow-[0_-4px_16px_rgba(15,23,42,0.08)] backdrop-blur">
          <div className="mx-auto max-w-3xl">
            {pendingSend ? (
              <div className="space-y-2">
                <p className="text-sm text-slate-700">
                  {pendingSend === 'sign'
                    ? `Le devis est envoyé par e-mail à ${client.email} (sa copie), puis la page de signature s’ouvre sur cet appareil pour que le client signe maintenant.`
                    : `Le devis part par e-mail à ${client.email}, depuis SARANGE, avec son lien de signature. Vous et SARANGE recevez une copie.`}
                </p>
                <label className="block text-xs font-semibold text-slate-600">
                  Message au client
                  <textarea value={sendMessage} onChange={(event) => setSendMessage(event.target.value)} maxLength={2000}
                    className="mt-1 max-h-48 min-h-24 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal text-slate-900 focus:border-[#0F172A] focus:outline-none" />
                  <span className="flex justify-between font-normal text-slate-500">
                    Bonjour, bouton de signature et signature SARANGE ajoutés automatiquement.
                    {sendMessage !== defaultSendMessage ? (
                      <button type="button" onClick={() => setSendMessage(defaultSendMessage)} className="underline">Rétablir</button>
                    ) : null}
                  </span>
                </label>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setPendingSend('')}
                    className="h-12 flex-1 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600">Annuler</button>
                  <button type="button" onClick={() => void runSend(pendingSend)}
                    className="h-12 flex-[2] rounded-xl bg-emerald-700 text-sm font-bold text-white">Confirmer</button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void handleSave()} disabled={Boolean(busy)}
                  className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-700 disabled:opacity-40"
                  title="Enregistrer le devis">
                  {busy === 'save' ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                </button>
                <button type="button" onClick={() => askSend('email')} disabled={!canSend}
                  className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-[#0F172A] text-sm font-bold text-[#0F172A] disabled:opacity-40">
                  {busy === 'email' ? <Loader2 size={16} className="animate-spin" /> : <Mail size={16} />}
                  Envoyer
                </button>
                <button type="button" onClick={() => askSend('sign')} disabled={!canSend}
                  className="inline-flex h-12 flex-[1.4] items-center justify-center gap-2 rounded-xl bg-emerald-700 text-sm font-bold text-white disabled:opacity-40">
                  {busy === 'sign' ? <Loader2 size={16} className="animate-spin" /> : <PenLine size={16} />}
                  Faire signer
                </button>
              </div>
            )}
            {pricing && !clientScreen ? (
              <p className="mt-1 text-center text-xs text-slate-500">
                {euro(pricing.totals.ttc)} TTC{partner ? ` · votre gain ${euro(partner.amount)}` : ''}
              </p>
            ) : pricing ? (
              <p className="mt-1 text-center text-xs text-slate-500">{euro(pricing.totals.ttc)} TTC</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
