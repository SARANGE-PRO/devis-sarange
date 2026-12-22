'use client';

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  ChevronDown,
  CreditCard,
  Handshake,
  Hourglass,
} from 'lucide-react';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import {
  buildPaymentTermsSentence,
  getDeliveryDelayLabel,
  getDeliveryDelayOptions,
  getPaymentMilestones,
  getPaymentPlanValidation,
  getPaymentTriggerOptions,
  getStandardDepositOptions,
  getValidityLabel,
  getValidityMonthsOptions,
  hasDeliveryServiceLine,
  isCustomValidity,
  MAX_VALIDITY_DAYS,
  MAX_VALIDITY_MONTHS,
  normalizeQuoteSettings,
} from '@/lib/quote-settings.mjs';
import {
  CONTRACT_TYPES,
  getContractTypeLabel,
  detectContractType,
  resolveContractType,
  resolveLineNature,
} from '@/lib/line-nature.mjs';

const currencyFormatter = new Intl.NumberFormat('fr-FR', {
  style: 'currency',
  currency: 'EUR',
});

const SCHEDULE_STEPS = [
  { percentKey: 'customSignaturePercent', triggerIdKey: 'customStep1TriggerId', triggerTextKey: 'customStep1TriggerText', label: 'Échéance 1 (acompte)' },
  { percentKey: 'customOpeningPercent', triggerIdKey: 'customStep2TriggerId', triggerTextKey: 'customStep2TriggerText', label: 'Échéance 2' },
  { percentKey: 'customBalancePercent', triggerIdKey: 'customStep3TriggerId', triggerTextKey: 'customStep3TriggerText', label: 'Échéance 3 (solde)' },
];

// Corrections manuelles exceptionnelles de la nature d'une ligne pour la
// ventilation fabrication / chantier (et l'export Sage, même source de vérité).
const NATURE_OVERRIDE_OPTIONS = [
  { value: '', label: 'Auto' },
  { value: 'fourniture', label: 'Fourniture (fabrication)' },
  { value: 'metrage', label: 'Métrage (fabrication)' },
  { value: 'pose', label: 'Pose (chantier)' },
  { value: 'livraison', label: 'Livraison (chantier)' },
  { value: 'recyclage', label: 'Recyclage (chantier)' },
];

// Saisie « 1 234,56 » / « 1234.56 » → nombre au centime, vide ou invalide → null.
const parseCommissionInput = (raw) => {
  const text = String(raw ?? '').replace(/[€\s  ]/g, '').replace(',', '.');
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : null;
};

/**
 * Commission de la vente Ange : montant libre en euros HT, sans aucun calcul
 * (l'utilisateur la détermine comme il l'entend), enregistré à la sortie du
 * champ et reporté tel quel dans le dossier /commissions.
 */
function VenteAngeCommissionField({ value, onCommit }) {
  const current = typeof value === 'number' ? String(value).replace('.', ',') : '';
  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-emerald-200/70 pt-3 sm:flex-row sm:items-end sm:gap-4">
      <label className="block sm:w-48">
        <span className="text-xs font-bold uppercase tracking-widest text-emerald-700">
          Commission (€ HT)
        </span>
        <div className="mt-1 flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-3 py-2 focus-within:border-emerald-400">
          <input
            key={`vente-ange-commission:${current}`}
            type="text"
            inputMode="decimal"
            defaultValue={current}
            placeholder="0,00"
            onBlur={(event) => {
              const raw = event.target.value.trim();
              if (raw === current) return;
              onCommit(parseCommissionInput(raw));
            }}
            className="w-full bg-transparent text-right text-base font-semibold text-slate-900 outline-none placeholder:text-slate-300 sm:text-sm"
          />
          <span className="shrink-0 text-sm text-slate-400">€</span>
        </div>
      </label>
      <p className="text-xs text-slate-500 sm:pb-2">
        Montant libre, sans calcul : il apparaît tel quel dans la colonne Commission du suivi,
        où il reste modifiable.
      </p>
    </div>
  );
}

/**
 * Validité de l'offre « Autre » : nombre libre en mois (1 à 24) ou en jours
 * (1 à 365). Chaque saisie valide est enregistrée aussitôt (aperçu à jour) ;
 * à la sortie du champ, la saisie reprend la valeur retenue (vide → valeur
 * précédente, dépassement → maximum).
 */
function ValidityCustomField({ validityMonths, validityDays, onCommit }) {
  const unit = validityDays ? 'days' : 'months';
  const [draft, setDraft] = useState(String(validityDays || validityMonths));
  const max = unit === 'days' ? MAX_VALIDITY_DAYS : MAX_VALIDITY_MONTHS;

  const commit = (rawValue, nextUnit) => {
    const parsed = Math.round(Number(String(rawValue).replace(',', '.')));
    if (!Number.isFinite(parsed) || parsed < 1) return null;
    const value = Math.min(parsed, nextUnit === 'days' ? MAX_VALIDITY_DAYS : MAX_VALIDITY_MONTHS);
    onCommit(
      nextUnit === 'days'
        ? { validityDays: value }
        : { validityMonths: value, validityDays: null }
    );
    return value;
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        step={1}
        value={draft}
        aria-label="Durée de validité de l'offre"
        onChange={(event) => {
          setDraft(event.target.value);
          commit(event.target.value, unit);
        }}
        onBlur={() => setDraft(String(validityDays || validityMonths))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className="w-24 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
      />
      <select
        value={unit}
        aria-label="Unité de la durée de validité"
        onChange={(event) => {
          // Champ vidé : on garde le nombre déjà retenu en changeant d'unité.
          const source = Number(draft) >= 1 ? draft : validityDays || validityMonths;
          const value = commit(source, event.target.value);
          if (value) setDraft(String(value));
        }}
        className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
      >
        <option value="months">mois</option>
        <option value="days">jours</option>
      </select>
      <span className="text-xs text-slate-500">
        {unit === 'days' ? `1 à ${MAX_VALIDITY_DAYS} jours` : `1 à ${MAX_VALIDITY_MONTHS} mois`}
      </span>
    </div>
  );
}

export default function QuoteCommercialTerms({
  quoteSettings,
  onChange,
  totals = null,
  totalTTC = 0,
  cartItems = [],
  onUpdateItem,
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [showNatureOverrides, setShowNatureOverrides] = useState(false);
  // « Autre » ouvert à la main : le champ reste affiché même si la saisie
  // retombe sur 1, 2 ou 3 mois pendant la frappe.
  const [validityCustomOpen, setValidityCustomOpen] = useState(false);
  // « Vente Ange » : case réservée aux administrateurs (suivi /commissions).
  const { access } = useFirebaseAuth();
  const isAdmin = access?.isAdmin === true;
  const settings = normalizeQuoteSettings(quoteSettings);
  const effectiveTotalTTC = totals?.totalTTC ?? totalTTC;
  const planValidation = getPaymentPlanValidation(settings, totals, cartItems);
  const milestones = getPaymentMilestones(settings, effectiveTotalTTC, totals?.breakdown);
  const deliveryDelayOptions = getDeliveryDelayOptions();
  const standardDepositOptions = getStandardDepositOptions();
  const validityMonthsOptions = getValidityMonthsOptions();
  const triggerOptions = getPaymentTriggerOptions();
  const paymentSentence = buildPaymentTermsSentence(settings);
  const deliveryLabel = getDeliveryDelayLabel(settings);
  const validityLabel = getValidityLabel(settings);
  const showCustomValidity = validityCustomOpen || isCustomValidity(settings);

  const detectedContractType = detectContractType(cartItems);
  const contractType = resolveContractType(cartItems, settings.contractTypeOverride);
  const hasChantier = Boolean(totals?.breakdown?.hasChantier);
  const fabricationPoseAvailable =
    contractType === CONTRACT_TYPES.AVEC_POSE && hasChantier;
  // Le mode « 100 % à la commande » n'est proposé que si le devis contient le
  // service Livraison (jamais appliqué d'office : choix explicite ici).
  const fullPrepaidAvailable = hasDeliveryServiceLine(cartItems);

  const paymentSummary =
    settings.paymentMode === 'schedule'
      ? `Échéancier ${settings.customSignaturePercent}% / ${settings.customOpeningPercent}% / ${settings.customBalancePercent}%`
      : settings.paymentMode === 'fabricationPose'
        ? 'Échéancier fabrication / pose'
        : settings.paymentMode === 'fullPrepaid'
          ? '100% à la commande'
          : `Acompte ${settings.standardDepositPercent}% · Solde ${100 - settings.standardDepositPercent}%`;

  const updateSettings = (patch) => {
    if (!onChange) return;
    onChange(normalizeQuoteSettings({ ...settings, ...patch }));
  };

  // Dès qu'une pose apparaît dans le devis, l'échéancier fabrication/pose
  // devient le choix par défaut (au lieu de l'acompte standard) : la plupart
  // des devis avec pose restaient sur "standard" faute d'y penser. Ne réagit
  // qu'à la TRANSITION indisponible -> disponible (pas à chaque changement
  // de paymentMode) pour ne jamais écraser un choix explicite de
  // l'utilisateur — s'il repasse en "standard" alors que la pose est
  // toujours là, ce choix reste respecté tant qu'il ne retire/rajoute pas
  // la pose.
  useEffect(() => {
    if (fabricationPoseAvailable && settings.paymentMode === 'standard') {
      updateSettings({ paymentMode: 'fabricationPose' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fabricationPoseAvailable]);

  return (
    <div className="border-t border-slate-100">
      <button
        type="button"
        onClick={() => setIsExpanded((current) => !current)}
        className="flex w-full items-center justify-between gap-4 p-5 text-left transition-colors hover:bg-slate-50 sm:p-8"
      >
        <div className="flex min-w-0 items-start gap-3">
          <div className="rounded-xl bg-orange-50 p-2.5 text-orange-500">
            <CreditCard size={18} />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold uppercase tracking-widest text-slate-500">
              Conditions commerciales
            </h3>
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              <span className="rounded-full border border-slate-200 bg-white px-3 py-1 font-semibold text-slate-700">
                {paymentSummary}
              </span>
              <span className="rounded-full border border-slate-200 bg-white px-3 py-1 font-semibold text-slate-700">
                {getContractTypeLabel(contractType)}
              </span>
              <span className="rounded-full border border-slate-200 bg-white px-3 py-1 font-semibold text-slate-700">
                Délai {deliveryLabel}
              </span>
              <span className="rounded-full border border-slate-200 bg-white px-3 py-1 font-semibold text-slate-700">
                Validité {validityLabel}
              </span>
              {settings.commissionMode === 'amount' && settings.commissionAmount > 0 && (
                <span className="rounded-full border border-orange-200 bg-orange-50 px-3 py-1 font-semibold text-orange-700">
                  Commission {settings.commissionAmount}&nbsp;€
                </span>
              )}
              {settings.commissionMode !== 'amount' && settings.commissionPercent > 0 && (
                <span className="rounded-full border border-orange-200 bg-orange-50 px-3 py-1 font-semibold text-orange-700">
                  Commission {settings.commissionPercent}%
                </span>
              )}
              {isAdmin && settings.venteAnge && (
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 font-semibold text-emerald-700">
                  Vente Ange
                  {settings.venteAngeCommission !== null &&
                    ` · commission ${settings.venteAngeCommission.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`}
                </span>
              )}
            </div>
          </div>
        </div>
        <ChevronDown
          size={18}
          className={`shrink-0 text-slate-400 transition-transform ${
            isExpanded ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isExpanded && (
        <div className="px-5 pb-5 sm:px-8 sm:pb-8">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <div className="space-y-5">
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="grid gap-3 md:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => updateSettings({ paymentMode: 'standard' })}
                    className={`rounded-2xl border-2 p-4 text-left transition-all ${
                      settings.paymentMode === 'standard'
                        ? 'border-orange-500 bg-white shadow-sm'
                        : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <p className="text-sm font-bold text-slate-900">Acompte standard</p>
                    <p className="mt-1 text-xs text-slate-500">
                      2 étapes automatiques
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSettings({ paymentMode: 'schedule' })}
                    className={`rounded-2xl border-2 p-4 text-left transition-all ${
                      settings.paymentMode === 'schedule'
                        ? 'border-orange-500 bg-white shadow-sm'
                        : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <p className="text-sm font-bold text-slate-900">
                      Échéancier personnalisé
                    </p>
                    <p className="mt-1 text-xs text-slate-500">3 étapes à 100%</p>
                  </button>
                  <button
                    type="button"
                    disabled={!fabricationPoseAvailable}
                    onClick={() => updateSettings({ paymentMode: 'fabricationPose' })}
                    title={
                      fabricationPoseAvailable
                        ? undefined
                        : 'Disponible uniquement lorsque le devis contient une pose'
                    }
                    className={`rounded-2xl border-2 p-4 text-left transition-all ${
                      settings.paymentMode === 'fabricationPose'
                        ? 'border-orange-500 bg-white shadow-sm'
                        : !fabricationPoseAvailable
                          ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                          : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <p className="text-sm font-bold text-slate-900">
                      Fabrication / pose
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {fabricationPoseAvailable
                        ? '50% · solde fabrication · pose'
                        : 'Nécessite une pose au devis'}
                    </p>
                  </button>
                  <button
                    type="button"
                    disabled={!fullPrepaidAvailable}
                    onClick={() => updateSettings({ paymentMode: 'fullPrepaid' })}
                    title={
                      fullPrepaidAvailable
                        ? undefined
                        : 'Disponible uniquement lorsque le devis contient le service Livraison'
                    }
                    className={`rounded-2xl border-2 p-4 text-left transition-all ${
                      settings.paymentMode === 'fullPrepaid'
                        ? 'border-orange-500 bg-white shadow-sm'
                        : !fullPrepaidAvailable
                          ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                          : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <p className="text-sm font-bold text-slate-900">
                      100% à la commande
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {fullPrepaidAvailable
                        ? 'Totalité réglée à la commande'
                        : 'Nécessite le service Livraison'}
                    </p>
                  </button>
                </div>

                {settings.paymentMode === 'standard' && (
                  <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                    <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
                      Acompte à la commande
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {standardDepositOptions.map((percent) => {
                        const balancePercent = 100 - percent;
                        const isActive = settings.standardDepositPercent === percent;

                        return (
                          <button
                            key={percent}
                            type="button"
                            onClick={() =>
                              updateSettings({ standardDepositPercent: percent })
                            }
                            className={`rounded-xl border px-3 py-3 text-sm font-bold transition-all ${
                              isActive
                                ? 'border-orange-500 bg-orange-500 text-white shadow-sm'
                                : 'border-slate-200 bg-white text-slate-600 hover:border-orange-300'
                            }`}
                          >
                            <span className="block">{percent}%</span>
                            <span
                              className={`mt-1 block text-[10px] ${
                                isActive ? 'text-orange-100' : 'text-slate-400'
                              }`}
                            >
                              Solde {balancePercent}%
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {settings.paymentMode === 'schedule' && (
                  <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4">
                    <div className="space-y-3">
                      {SCHEDULE_STEPS.map((step) => (
                        <div
                          key={step.percentKey}
                          className="grid gap-3 rounded-xl border border-slate-100 bg-slate-50/60 p-3 md:grid-cols-[110px_minmax(0,1fr)]"
                        >
                          <label className="block">
                            <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                              {step.label}
                            </span>
                            <div className="relative">
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step={1}
                                value={settings[step.percentKey]}
                                onChange={(event) =>
                                  updateSettings({
                                    [step.percentKey]:
                                      Number.parseFloat(event.target.value) || 0,
                                  })
                                }
                                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 pr-8 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                              />
                              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                                %
                              </span>
                            </div>
                          </label>
                          <div className="min-w-0">
                            <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                              Déclencheur d&apos;exigibilité
                            </span>
                            <select
                              value={settings[step.triggerIdKey]}
                              onChange={(event) =>
                                updateSettings({ [step.triggerIdKey]: event.target.value })
                              }
                              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                            >
                              {triggerOptions.map((option) => (
                                <option key={option.id} value={option.id}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                            {settings[step.triggerIdKey] === 'autre' && (
                              <input
                                type="text"
                                value={settings[step.triggerTextKey]}
                                onChange={(event) =>
                                  updateSettings({
                                    [step.triggerTextKey]: event.target.value,
                                  })
                                }
                                placeholder="Ex : À la fin du lot menuiseries du bâtiment A"
                                className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                              />
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {settings.paymentMode === 'fabricationPose' && (
                  <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4">
                    {totals?.breakdown && (
                      <div className="grid grid-cols-2 gap-3">
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                            Fabrication &amp; fournitures TTC
                          </p>
                          <p className="mt-1 text-sm font-black text-slate-900">
                            {currencyFormatter.format(totals.breakdown.fabrication.totalTTC)}
                          </p>
                        </div>
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                            Prestations chantier TTC
                          </p>
                          <p className="mt-1 text-sm font-black text-slate-900">
                            {currencyFormatter.format(totals.breakdown.chantier.totalTTC)}
                          </p>
                        </div>
                      </div>
                    )}

                    {Array.isArray(cartItems) && cartItems.length > 0 && onUpdateItem && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowNatureOverrides((current) => !current)}
                          className="text-xs font-bold text-slate-500 underline decoration-dotted underline-offset-2 hover:text-orange-600"
                        >
                          {showNatureOverrides
                            ? 'Masquer la correction de ventilation'
                            : 'Corriger la ventilation d’une ligne (exceptionnel)'}
                        </button>

                        {showNatureOverrides && (
                          <div className="mt-3 space-y-2">
                            {cartItems.map((item) => (
                              <div
                                key={item.id}
                                className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2"
                              >
                                <span className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-600">
                                  {item.productLabel || item.productId}
                                </span>
                                <select
                                  value={item.natureOverride || ''}
                                  onChange={(event) =>
                                    onUpdateItem({
                                      ...item,
                                      natureOverride: event.target.value || undefined,
                                    })
                                  }
                                  className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700 outline-none focus:border-orange-500"
                                >
                                  {NATURE_OVERRIDE_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>
                                      {option.value === ''
                                        ? `Auto (${resolveLineNature({ ...item, natureOverride: undefined })})`
                                        : option.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {settings.paymentMode === 'fullPrepaid' && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-500">
                    La totalité du montant TTC est exigible à la commande (aucun
                    approvisionnement ni lancement en fabrication avant encaissement).
                    Ce mode n&apos;est proposé que lorsque le devis comporte le service
                    Livraison.
                  </div>
                )}

                {!planValidation.isValid && (
                  <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                    <div className="flex items-start gap-2">
                      <AlertCircle size={16} className="mt-0.5 shrink-0" />
                      <div className="space-y-1">
                        {planValidation.errors.map((error) => (
                          <p key={error} className="text-xs font-semibold">
                            {error}
                          </p>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Correction manuelle exceptionnelle du type de contrat détecté. */}
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-semibold">Type de contrat :</span>
                  <select
                    value={settings.contractTypeOverride}
                    onChange={(event) =>
                      updateSettings({ contractTypeOverride: event.target.value })
                    }
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700 outline-none focus:border-orange-500"
                  >
                    <option value="auto">
                      Auto — {getContractTypeLabel(detectedContractType)}
                    </option>
                    <option value={CONTRACT_TYPES.FOURNITURE_SEULE}>
                      Forcer : Fourniture seule
                    </option>
                    <option value={CONTRACT_TYPES.AVEC_POSE}>
                      Forcer : Fourniture avec pose
                    </option>
                  </select>
                  {settings.contractTypeOverride !== 'auto' && (
                    <span className="rounded-full border border-orange-200 bg-orange-50 px-2 py-0.5 font-bold text-orange-600">
                      Correction manuelle active
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-start gap-3">
                  <div className="rounded-xl bg-white p-2 text-slate-500 shadow-sm">
                    <CalendarClock size={16} />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      Délai de livraison
                    </p>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
                  <select
                    value={settings.deliveryDelayPreset}
                    onChange={(event) =>
                      updateSettings({
                        deliveryDelayPreset: event.target.value,
                        deliveryDelayMode:
                          settings.deliveryDelayMode === 'custom'
                            ? 'custom'
                            : 'preset',
                      })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                  >
                    {deliveryDelayOptions.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      updateSettings({
                        deliveryDelayMode:
                          settings.deliveryDelayMode === 'custom'
                            ? 'preset'
                            : 'custom',
                      })
                    }
                    className={`rounded-xl border px-4 py-3 text-sm font-bold transition-all ${
                      settings.deliveryDelayMode === 'custom'
                        ? 'border-orange-500 bg-orange-500 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-orange-300'
                    }`}
                  >
                    {settings.deliveryDelayMode === 'custom'
                      ? 'Standard'
                      : 'Personnaliser'}
                  </button>
                </div>

                {settings.deliveryDelayMode === 'custom' && (
                  <input
                    type="text"
                    value={settings.deliveryDelayCustom}
                    onChange={(event) =>
                      updateSettings({
                        deliveryDelayCustom: event.target.value,
                        deliveryDelayMode: 'custom',
                      })
                    }
                    placeholder="Ex : Livraison prévue mi-juillet"
                    className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                  />
                )}
              </div>

              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-start gap-3">
                  <div className="rounded-xl bg-white p-2 text-slate-500 shadow-sm">
                    <Hourglass size={16} />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      Validité de l&apos;offre
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Durée pendant laquelle les prix du devis restent fermes.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2">
                  {validityMonthsOptions.map((months) => {
                    const isActive =
                      !showCustomValidity && settings.validityMonths === months;

                    return (
                      <button
                        key={months}
                        type="button"
                        onClick={() => {
                          setValidityCustomOpen(false);
                          updateSettings({ validityMonths: months, validityDays: null });
                        }}
                        className={`rounded-xl border px-3 py-3 text-sm font-bold transition-all ${
                          isActive
                            ? 'border-orange-500 bg-orange-500 text-white shadow-sm'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-orange-300'
                        }`}
                      >
                        <span className="block">{months} mois</span>
                        {months === 1 && (
                          <span
                            className={`mt-1 block text-[10px] ${
                              isActive ? 'text-orange-100' : 'text-slate-400'
                            }`}
                          >
                            Par défaut
                          </span>
                        )}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setValidityCustomOpen(true)}
                    className={`rounded-xl border px-3 py-3 text-sm font-bold transition-all ${
                      showCustomValidity
                        ? 'border-orange-500 bg-orange-500 text-white shadow-sm'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-orange-300'
                    }`}
                  >
                    <span className="block">Autre</span>
                    {showCustomValidity && (
                      <span className="mt-1 block text-[10px] text-orange-100">
                        {validityLabel}
                      </span>
                    )}
                  </button>
                </div>

                {showCustomValidity && (
                  <ValidityCustomField
                    validityMonths={settings.validityMonths}
                    validityDays={settings.validityDays}
                    onCommit={updateSettings}
                  />
                )}
              </div>

              <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <input
                  type="checkbox"
                  checked={settings.showSuggestedOptions}
                  onChange={(event) =>
                    updateSettings({ showSuggestedOptions: event.target.checked })
                  }
                  className="mt-1 accent-orange-500"
                />
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    Suggérer l&apos;oscillo-battant, la grille de ventilation et la box domotique
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Sous chaque fenêtre qui ne les a pas : « En option (non inclus) :
                    oscillo-battant +XX € HT », au prix remisé de la ligne. OB proposé
                    jusqu&apos;à 2000 mm de haut.
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Volets solaires : box domotique GAPOSA RollAppX proposée une seule
                    fois, sous le premier volet solaire, au prix remisé de ce volet. Rien
                    si la box est déjà au devis. Volets radio : motorisation Somfy
                    (+150 € HT) proposée sous chaque volet radio, au prix remisé du volet.
                  </p>
                </div>
              </label>

              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-start gap-3">
                  <div className="rounded-xl bg-white p-2 text-slate-500 shadow-sm">
                    <Handshake size={16} />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      Commission / apporteur d&apos;affaires
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Répartie dans les menuiseries (hors pose). Invisible pour le client.
                    </p>
                  </div>
                </div>

                <div>
                  <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                    Mode de saisie
                  </span>
                  <div className="grid max-w-[180px] grid-cols-2 gap-2">
                    {[
                      { id: 'percent', label: '%' },
                      { id: 'amount', label: '€' },
                    ].map((option) => {
                      const isActive = (settings.commissionMode || 'percent') === option.id;

                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => updateSettings({ commissionMode: option.id })}
                          className={`rounded-xl border px-3 py-2 text-sm font-bold transition-all ${
                            isActive
                              ? 'border-orange-500 bg-orange-500 text-white shadow-sm'
                              : 'border-slate-200 bg-white text-slate-600 hover:border-orange-300'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {settings.commissionMode === 'amount' ? (
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                      Montant de commission
                    </span>
                    <div className="relative max-w-[180px]">
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={settings.commissionAmount || 0}
                        onChange={(event) =>
                          updateSettings({
                            commissionAmount: Number.parseFloat(event.target.value) || 0,
                          })
                        }
                        className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 pr-10 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                      />
                      <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                        €
                      </span>
                    </div>
                  </label>
                ) : (
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                      Pourcentage de commission
                    </span>
                    <div className="relative max-w-[180px]">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        value={settings.commissionPercent || 0}
                        onChange={(event) =>
                          updateSettings({
                            commissionPercent: Number.parseFloat(event.target.value) || 0,
                          })
                        }
                        className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 pr-10 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                      />
                      <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                        %
                      </span>
                    </div>
                  </label>
                )}

                {settings.commissionMode === 'amount' && settings.commissionAmount > 0 && (
                  <p className="rounded-xl border border-orange-200 bg-orange-50 px-3 py-2 text-xs font-semibold text-orange-700">
                    Commission de {settings.commissionAmount}&nbsp;€ répartie au prorata dans
                    le prix des menuiseries. Le total du devis augmente d&apos;autant ; la
                    pose reste inchangée.
                  </p>
                )}
                {settings.commissionMode !== 'amount' && settings.commissionPercent > 0 && (
                  <p className="rounded-xl border border-orange-200 bg-orange-50 px-3 py-2 text-xs font-semibold text-orange-700">
                    Commission de {settings.commissionPercent}% répartie au prorata dans le
                    prix des menuiseries. Le total du devis augmente d&apos;autant ; la pose
                    reste inchangée.
                  </p>
                )}
              </div>

              {/* Suivi interne des ventes Ange (administrateurs) : une ligne dans la
                  page /commissions, synchronisée à chaque enregistrement du devis.
                  Aucun effet sur le devis, le PDF ou les e-mails. */}
              {isAdmin && (
                <div
                  className={`rounded-2xl border p-4 transition-colors ${
                    settings.venteAnge
                      ? 'border-emerald-200 bg-emerald-50'
                      : 'border-slate-200 bg-slate-50'
                  }`}
                >
                  <label className="flex cursor-pointer items-start gap-3">
                    <input
                      type="checkbox"
                      checked={settings.venteAnge}
                      onChange={(event) => updateSettings({ venteAnge: event.target.checked })}
                      className="mt-1 accent-emerald-600"
                    />
                    <div>
                      <p className="text-sm font-bold text-slate-900">Vente Ange</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        À l&apos;enregistrement du devis, une ligne est ajoutée au suivi des
                        commissions (icône €) avec le nom du client, le statut, le prix de
                        vente HT et la commission ci-dessous. Le prix SARANGE se renseigne
                        là-bas. Le statut passe en « Devis envoyé » au PDF ou à
                        l&apos;envoi, puis en « Vendu » à la signature.
                      </p>
                    </div>
                  </label>
                  {settings.venteAnge && (
                    <VenteAngeCommissionField
                      value={settings.venteAngeCommission}
                      onCommit={(amount) => updateSettings({ venteAngeCommission: amount })}
                    />
                  )}
                </div>
              )}
            </div>

            <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
                  Aperçu du devis
                </p>
                <p className="mt-2 text-sm font-semibold leading-relaxed text-slate-700">
                  {paymentSentence}
                </p>
                <p className="mt-2 text-sm text-slate-500">
                  Délai affiché :{' '}
                  <span className="font-bold text-slate-900">{deliveryLabel}</span>
                </p>
                <p className="mt-1 text-sm text-slate-500">
                  Validité de l&apos;offre :{' '}
                  <span className="font-bold text-slate-900">{validityLabel}</span>
                </p>
              </div>

              <div className="overflow-hidden rounded-2xl border border-slate-200">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-slate-900 text-white">
                    <tr>
                      <th className="px-3 py-2 font-bold">Étape</th>
                      <th className="px-3 py-2 font-bold">%</th>
                      <th className="px-3 py-2 font-bold">Montant TTC</th>
                      <th className="px-3 py-2 font-bold">Échéance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {milestones.map((milestone) => (
                      <tr key={milestone.id}>
                        <td className="px-3 py-2 font-semibold text-slate-800">
                          {milestone.label}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {milestone.percent}%
                        </td>
                        <td
                          className={`px-3 py-2 font-bold ${
                            milestone.amountTTC < 0 ? 'text-red-600' : 'text-slate-900'
                          }`}
                        >
                          {currencyFormatter.format(milestone.amountTTC)}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {milestone.dueLabel}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {!planValidation.isValid && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-700">
                  Le devis PDF reste bloqué tant que l&apos;échéancier n&apos;est pas
                  valide (voir les points signalés à gauche).
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
