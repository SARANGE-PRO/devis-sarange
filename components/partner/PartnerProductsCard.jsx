'use client';

import { Plus, Trash2 } from 'lucide-react';

import { euro } from '@/components/partner/partner-fetch';
import {
  PARTNER_DOOR_FILLINGS,
  PARTNER_GLAZINGS,
  PARTNER_PRODUCT_TYPES,
  PARTNER_VOLET_POSE_TYPES,
  getPartnerProductType,
  partnerProductColors,
} from '@/lib/partner/partner-products.mjs';

/**
 * Fenêtres, portes-fenêtres, coulissants, portes d'entrée et volets roulants
 * hors solaire dans le devis partenaire : prix de l'application du bureau
 * (−20 %), calculé par le serveur. Section volontairement discrète, sous les
 * volets solaires.
 */

const inputClass =
  'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 focus:border-[#0F172A] focus:outline-none disabled:bg-slate-100';
const labelClass = 'block text-xs font-semibold uppercase tracking-wide text-slate-500';

const GROUPS = [...new Set(PARTNER_PRODUCT_TYPES.map((type) => type.group))];

let productSequence = 0;
export const newPartnerProduct = (productId = 'fenetre-2v') => {
  productSequence += 1;
  return {
    id: `p${Date.now().toString(36)}${productSequence}`,
    productId,
    widthMm: '',
    heightMm: '',
    quantity: 1,
    color: 'blanc',
    unitPriceHt: '',
    glazing: 'VI-01',
    doorFilling: 'vitree',
    ob: false,
    vent: false,
    lockingHandle: false,
    poseType: '',
    room: '',
    siteNote: '',
  };
};

/** Saisie enregistrée → état de l'écran. */
export const partnerProductsFromInput = (products = []) =>
  (Array.isArray(products) ? products : []).map((product) => ({
    ...newPartnerProduct(product.productId),
    ...product,
    widthMm: product.widthMm || '',
    heightMm: product.heightMm || '',
    quantity: product.quantity || 1,
  }));

/** Prix HT saisi (virgule acceptée) ; 0 si vide ou illisible. */
const typedPrice = (value) => Math.max(0, Number(String(value ?? '').replace(',', '.')) || 0);

/** État de l'écran → saisie envoyée au serveur. */
export const partnerProductsToInput = (products = []) =>
  products.map(({ unitPriceHt, ...product }) => ({
    ...product,
    ...(typedPrice(unitPriceHt) ? { unitPriceHt: typedPrice(unitPriceHt) } : {}),
    widthMm: Number(product.widthMm) || 0,
    heightMm: Number(product.heightMm) || 0,
    quantity: Number(product.quantity) || 0,
  }));

function Field({ label, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className={labelClass}>{label}</span>
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

function Check({ checked, onChange, children }) {
  return (
    <label className="flex items-center gap-2 text-sm text-slate-700">
      <input type="checkbox" className="h-5 w-5" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {children}
    </label>
  );
}

const LINE_ERRORS = {
  quantity: 'Quantité manquante.',
  dimensions: 'Saisissez les cotes.',
  'out-of-grid': 'Hors grille : faites une demande à SARANGE.',
  'no-price': 'Pas de prix à ces cotes : faites une demande à SARANGE.',
};

export default function PartnerProductsCard({ products, onChange, lines, withPose, clientScreen }) {
  const linesById = new Map((lines || []).map((line) => [line.id, line]));
  const update = (id, patch) => onChange(products.map((product) => (product.id === id ? { ...product, ...patch } : product)));
  const remove = (id) => onChange(products.filter((product) => product.id !== id));
  const add = () => onChange([...products, newPartnerProduct(products[products.length - 1]?.productId)]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-slate-900">Fenêtres, portes et autres volets</h2>
      </div>
      <p className="mb-3 text-xs text-slate-500">
        PVC blanc ou bicolore blanc / gris 7016 (volets : blanc, 7016 ou chêne doré). Autre teinte, aluminium ou forme spéciale : demande à SARANGE.
      </p>

      <div className="space-y-3">
        {products.map((product, index) => {
          const type = getPartnerProductType(product.productId) || PARTNER_PRODUCT_TYPES[0];
          const colors = partnerProductColors(type.id);
          const glazed = !type.volet && (!type.door || product.doorFilling === 'vitree');
          const line = linesById.get(product.id);
          return (
            <div key={product.id} className="rounded-xl border border-slate-200 p-3">
              <div className="mb-2 flex items-center gap-2">
                <select className={`${inputClass} font-semibold`} value={type.id}
                  onChange={(event) => {
                    const next = getPartnerProductType(event.target.value);
                    const nextColors = partnerProductColors(next.id);
                    update(product.id, {
                      productId: next.id,
                      unitPriceHt: '',
                      color: nextColors.some((color) => color.id === product.color) ? product.color : nextColors[0].id,
                      ob: next.ob ? product.ob : false,
                      vent: next.vent ? product.vent : false,
                      lockingHandle: next.lock ? product.lockingHandle : false,
                    });
                  }}>
                  {GROUPS.map((group) => (
                    <optgroup key={group} label={group}>
                      {PARTNER_PRODUCT_TYPES.filter((entry) => entry.group === group).map((entry) => (
                        <option key={entry.id} value={entry.id}>{entry.label}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <button type="button" onClick={() => remove(product.id)} title="Retirer ce produit"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500">
                  <Trash2 size={16} />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Field label="Pièce" className="col-span-3">
                  <input className={inputClass} maxLength={60} placeholder={`Produit ${index + 1} — ex. Salon`}
                    value={product.room} onChange={(event) => update(product.id, { room: event.target.value })} />
                </Field>
                <Field label="Largeur (mm)">
                  <input className={inputClass} type="number" inputMode="numeric" value={product.widthMm}
                    onChange={(event) => update(product.id, { widthMm: event.target.value })} />
                </Field>
                <Field label="Hauteur (mm)">
                  <input className={inputClass} type="number" inputMode="numeric" value={product.heightMm}
                    onChange={(event) => update(product.id, { heightMm: event.target.value })} />
                </Field>
                <Field label="Quantité">
                  <input className={inputClass} type="number" inputMode="numeric" min={1} value={product.quantity}
                    onChange={(event) => update(product.id, { quantity: event.target.value })} />
                </Field>
                <Field label="Teinte" className="col-span-3 md:col-span-1">
                  <select className={inputClass} value={product.color} onChange={(event) => update(product.id, { color: event.target.value })}>
                    {colors.map((color) => <option key={color.id} value={color.id}>{color.label}</option>)}
                  </select>
                </Field>
                <Field label="Prix HT / unité" className="col-span-3 md:col-span-1">
                  <input className={inputClass} type="number" inputMode="decimal" min={0} step="0.01"
                    placeholder={line && !line.error ? String(line.publicUnitHt) : 'Prix SARANGE'}
                    value={product.unitPriceHt} onChange={(event) => update(product.id, { unitPriceHt: event.target.value })} />
                </Field>
                {type.door ? (
                  <Field label="Porte" className="col-span-3 md:col-span-1">
                    <select className={inputClass} value={product.doorFilling} onChange={(event) => update(product.id, { doorFilling: event.target.value })}>
                      {PARTNER_DOOR_FILLINGS.map((filling) => <option key={filling.id} value={filling.id}>{filling.label}</option>)}
                    </select>
                  </Field>
                ) : null}
                {glazed ? (
                  <Field label="Vitrage" className="col-span-3 md:col-span-1">
                    <select className={inputClass} value={product.glazing} onChange={(event) => update(product.id, { glazing: event.target.value })}>
                      {PARTNER_GLAZINGS.map((glazing) => <option key={glazing.code} value={glazing.code}>{glazing.label}</option>)}
                    </select>
                  </Field>
                ) : null}
                {type.volet ? (
                  <Field label="Type de pose" className="col-span-3 md:col-span-1">
                    <select className={inputClass} value={product.poseType} onChange={(event) => update(product.id, { poseType: event.target.value })}>
                      <option value="">À préciser</option>
                      {Object.entries(PARTNER_VOLET_POSE_TYPES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </select>
                  </Field>
                ) : null}
              </div>
              {type.ob || type.vent || type.lock ? (
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                  {type.ob ? <Check checked={product.ob} onChange={(value) => update(product.id, { ob: value })}>Oscillo-battant</Check> : null}
                  {type.vent ? <Check checked={product.vent} onChange={(value) => update(product.id, { vent: value })}>Grille de ventilation</Check> : null}
                  {type.lock ? <Check checked={product.lockingHandle} onChange={(value) => update(product.id, { lockingHandle: value })}>Poignée à clé</Check> : null}
                </div>
              ) : null}
              {!clientScreen ? (
                <Field label="Cotes et remarques pour SARANGE (hors devis)" className="mt-2">
                  <input className={inputClass} maxLength={400} placeholder="ex. dépose de l'ancienne fenêtre bois, appui à reprendre"
                    value={product.siteNote} onChange={(event) => update(product.id, { siteNote: event.target.value })} />
                </Field>
              ) : null}
              {!clientScreen && line && !line.error && typedPrice(product.unitPriceHt) > 0 && typedPrice(product.unitPriceHt) < line.publicUnitHt ? (
                <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800">
                  Prix minimum : {euro(line.publicUnitHt)} HT. Pour baisser, utilisez la remise.
                </p>
              ) : null}
              {line ? (
                line.error ? (
                  <p className="mt-2 rounded-lg bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">{LINE_ERRORS[line.error] || LINE_ERRORS['no-price']}</p>
                ) : (
                  <p className="mt-2 text-xs text-slate-500">
                    <strong className="text-slate-800">{euro(line.unitHt)} HT</strong>
                    {line.quantity > 1 ? ` × ${line.quantity} = ${euro(line.totalHt)} HT` : ''}
                    {withPose && line.poseUnitHt ? ` · pose ${euro(line.poseUnitHt)} HT${line.quantity > 1 ? ' chacun' : ''}` : ''}
                  </p>
                )
              ) : null}
            </div>
          );
        })}
      </div>
      <button type="button" onClick={add}
        className="mt-3 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 text-sm font-semibold text-slate-600">
        <Plus size={16} /> Ajouter une fenêtre, une porte ou un volet
      </button>
    </section>
  );
}
