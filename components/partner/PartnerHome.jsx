'use client';

import { useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2, LogOut, Sun } from 'lucide-react';

import FirebaseAuthCard from '@/components/FirebaseAuthCard';
import { useFirebaseAuth } from '@/components/FirebaseProvider';

/**
 * Espace partenaire — étape 1 : accès réservé aux comptes partenaires (et aux
 * administrateurs) et chiffrage rapide d'un volet, calculé par le serveur
 * (/api/partner/pricing). L'écran de devis complet arrive à l'étape 2.
 */

const euro = (value) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(Number(value) || 0);

const percent = (value) => `${(Number(value) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %`;

const DEFAULT_FORM = {
  widthMm: 1200,
  heightMm: 1400,
  quantity: 1,
  color: 'blanc',
  withPose: false,
  vatRate: 20,
  discountPercent: 0,
};

function QuickQuote({ user }) {
  const [form, setForm] = useState(DEFAULT_FORM);
  const [confirmations, setConfirmations] = useState({ first: false, second: false });
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showGain, setShowGain] = useState(true);

  const update = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }));
    if (key === 'discountPercent') setConfirmations({ first: false, second: false });
  };

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/partner/pricing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            dossier: {
              withPose: form.withPose,
              vatRate: form.withPose ? form.vatRate : 20,
              discountPercent: form.discountPercent,
              forcedDiscountConfirmed: confirmations.first && confirmations.second,
              volets: [
                { widthMm: form.widthMm, heightMm: form.heightMm, quantity: form.quantity, color: form.color },
              ],
            },
          }),
        });
        const payload = await response.json();
        if (cancelled) return;
        if (!response.ok) throw new Error(payload?.error || 'Calcul impossible.');
        setResult(payload);
        setError('');
      } catch (requestError) {
        if (!cancelled) setError(requestError.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [form, confirmations, user]);

  const line = result?.lines?.[0];
  const partner = result?.partner;
  const inputClass =
    'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus:border-[#0F172A] focus:outline-none';

  return (
    <div className="grid gap-5 md:grid-cols-2">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-4 text-base font-bold text-slate-900">Chiffrage rapide</h2>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-sm font-medium text-slate-700">
            Largeur tableau (mm)
            <input type="number" inputMode="numeric" className={inputClass} value={form.widthMm}
              onChange={(event) => update('widthMm', Number(event.target.value))} />
          </label>
          <label className="text-sm font-medium text-slate-700">
            Hauteur tableau (mm)
            <input type="number" inputMode="numeric" className={inputClass} value={form.heightMm}
              onChange={(event) => update('heightMm', Number(event.target.value))} />
          </label>
          <label className="text-sm font-medium text-slate-700">
            Quantité
            <input type="number" inputMode="numeric" min={1} className={inputClass} value={form.quantity}
              onChange={(event) => update('quantity', Number(event.target.value))} />
          </label>
          <label className="text-sm font-medium text-slate-700">
            Teinte
            <select className={inputClass} value={form.color} onChange={(event) => update('color', event.target.value)}>
              <option value="blanc">Blanc</option>
              <option value="ral-7016">Gris anthracite RAL 7016</option>
              <option value="autre">Autre teinte (prix à confirmer)</option>
            </select>
          </label>
          <label className="col-span-2 flex items-center gap-2 text-sm font-medium text-slate-700">
            <input type="checkbox" checked={form.withPose} onChange={(event) => update('withPose', event.target.checked)} />
            Avec pose (Île-de-France)
          </label>
          {form.withPose ? (
            <label className="text-sm font-medium text-slate-700">
              TVA
              <select className={inputClass} value={form.vatRate} onChange={(event) => update('vatRate', Number(event.target.value))}>
                <option value={20}>20 %</option>
                <option value={10}>10 %</option>
                <option value={5.5}>5,5 %</option>
              </select>
            </label>
          ) : null}
          <label className="text-sm font-medium text-slate-700">
            Remise (%)
            <input type="number" inputMode="decimal" min={0} max={100} step={0.5} className={inputClass}
              value={form.discountPercent} onChange={(event) => update('discountPercent', Number(event.target.value))} />
          </label>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">Prix client</h2>
          <div className="flex items-center gap-2">
            {loading ? <Loader2 size={16} className="animate-spin text-slate-400" /> : null}
            <button type="button" onClick={() => setShowGain((value) => !value)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-600"
              title={showGain ? 'Cacher mes montants (écran client)' : 'Afficher mes montants'}>
              {showGain ? <EyeOff size={14} /> : <Eye size={14} />}
              {showGain ? 'Écran client' : 'Mes montants'}
            </button>
          </div>
        </div>

        {error ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}

        {result && !error ? (
          <div className="space-y-3 text-sm">
            {line && !line.error ? (
              <p className="text-slate-600">
                Taille fabriquée {line.gridWidth} × {line.gridHeight} mm · coffre {line.coffreMm} mm · moteur solaire {line.motorNm} Nm
              </p>
            ) : null}
            <dl className="space-y-1">
              <div className="flex justify-between"><dt>Fourniture{result.pose ? ' et pose' : ''} HT</dt><dd>{euro(result.totals.beforeDiscountHt)}</dd></div>
              {result.pose ? (
                <div className="flex justify-between text-slate-500"><dt>dont pose ({result.pose.quantity} × {euro(result.pose.perVoletHt)})</dt><dd>{euro(result.pose.totalHt)}</dd></div>
              ) : null}
              {result.totals.discountHt > 0 ? (
                <div className="flex justify-between"><dt>Remise {percent(result.totals.discountPercent)}</dt><dd>− {euro(result.totals.discountHt)}</dd></div>
              ) : null}
              <div className="flex justify-between font-semibold"><dt>Total HT</dt><dd>{euro(result.totals.ht)}</dd></div>
              <div className="flex justify-between"><dt>TVA {percent(result.totals.vatRate)}</dt><dd>{euro(result.totals.vat)}</dd></div>
              <div className="flex justify-between text-lg font-bold"><dt>Total TTC</dt><dd>{euro(result.totals.ttc)}</dd></div>
            </dl>

            {showGain && partner ? (
              <div className="rounded-xl bg-emerald-50 p-3 text-emerald-900">
                <p className="text-base font-bold">Vous gagnez {euro(partner.amount)}</p>
                <p className="text-xs">
                  {percent(partner.rate * 100)} du HT · remise possible sans confirmation : {percent(partner.maxDiscountPercent)}
                </p>
              </div>
            ) : null}

            {partner?.forced && !partner.blocked ? (
              <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900">
                <p className="font-semibold">
                  Cette remise dépasse le maximum : elle est prise sur votre part. Vous gagnerez {euro(partner.amount)} au lieu de {euro(partner.standardAmount)}.
                </p>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={confirmations.first}
                    onChange={(event) => setConfirmations({ first: event.target.checked, second: false })} />
                  Je confirme prendre cette remise sur ma part.
                </label>
                <label className={`flex items-center gap-2 ${confirmations.first ? '' : 'opacity-40'}`}>
                  <input type="checkbox" disabled={!confirmations.first} checked={confirmations.second}
                    onChange={(event) => setConfirmations((current) => ({ ...current, second: event.target.checked }))} />
                  Je confirme une seconde fois : {euro(partner.amount)} pour moi sur ce dossier.
                </label>
              </div>
            ) : null}

            {result.status.issues.filter((issue) => issue.code !== 'discount-needs-confirmation').map((issue) => (
              <p key={`${issue.code}-${issue.lineId || ''}`} className="rounded-lg bg-red-50 p-2 text-red-700">{issue.message}</p>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}

/**
 * Administrateurs uniquement : état du modèle confidentiel publié et
 * publication d'une nouvelle version (fichier MATCOM/matcom-model.private.json
 * produit par scripts/partner/extract-matcom.py). Le contenu du modèle n'est
 * jamais relu ni affiché ici, seulement sa version.
 */
function ModelPublishCard({ user }) {
  const [status, setStatus] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const call = async (method, body) => {
    const token = await user.getIdToken();
    const response = await fetch('/api/partner/model', {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error || 'Erreur serveur.');
    return payload;
  };

  useEffect(() => {
    let cancelled = false;
    call('GET')
      .then((payload) => !cancelled && setStatus(payload))
      .catch((error) => !cancelled && setMessage(error.message));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const publish = async (file) => {
    if (!file) return;
    setBusy(true);
    setMessage('');
    try {
      const model = JSON.parse(await file.text());
      const payload = await call('POST', model);
      setStatus(payload);
      setMessage(`Modèle ${payload.version} publié (${payload.sizes} tailles).`);
    } catch (error) {
      setMessage(`Publication refusée : ${error.message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mb-5 rounded-2xl border border-orange-200 bg-orange-50 p-4 text-sm text-slate-800">
      <p className="font-bold">Modèle de prix confidentiel (administrateurs)</p>
      <p className="mt-1 text-slate-600">
        {status?.published
          ? `Version ${status.version} publiée${status.publishedAt ? ` le ${new Date(status.publishedAt).toLocaleString('fr-FR')}` : ''}${status.publishedBy ? ` par ${status.publishedBy}` : ''} · ${status.sizes} tailles.`
          : status
            ? 'Aucun modèle publié : l’espace partenaire ne peut pas encore chiffrer.'
            : 'Lecture de l’état…'}
      </p>
      <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#0F172A] px-3 py-2 font-semibold text-white">
        {busy ? <Loader2 size={14} className="animate-spin" /> : null}
        Publier MATCOM/matcom-model.private.json
        <input type="file" accept="application/json,.json" className="hidden" disabled={busy}
          onChange={(event) => { void publish(event.target.files?.[0]); event.target.value = ''; }} />
      </label>
      {message ? <p className="mt-2 font-medium">{message}</p> : null}
    </section>
  );
}

export default function PartnerHome() {
  const { user, initializing, isConfigured, access, signOut } = useFirebaseAuth();

  if (initializing) return null;

  const header = (
    <header className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-4">
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0F172A] text-amber-300"><Sun size={18} /></span>
        <div>
          <p className="text-sm font-black tracking-wide text-slate-900">SARANGE</p>
          <p className="text-xs text-slate-500">Espace partenaire · volets roulants solaires</p>
        </div>
      </div>
      {user ? (
        <button type="button" onClick={() => void signOut()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600">
          <LogOut size={14} /> Déconnexion
        </button>
      ) : null}
    </header>
  );

  let content;
  if (isConfigured && !user) {
    content = (
      <div className="mx-auto mt-10 max-w-xl">
        <FirebaseAuthCard title="Espace partenaire" subtitle="Connectez-vous avec le compte Google que SARANGE a enregistré." />
      </div>
    );
  } else if (!access.isPartner && !access.isAdmin) {
    content = (
      <p className="mx-auto mt-10 max-w-xl rounded-2xl bg-white p-6 text-slate-700 shadow-sm">
        Cet espace est réservé aux partenaires de SARANGE. Demandez à SARANGE d&apos;enregistrer votre compte.
      </p>
    );
  } else {
    content = (
      <div className="mx-auto max-w-5xl p-4 md:p-6">
        {access.isAdmin && user ? <ModelPublishCard user={user} /> : null}
        {access.isAdmin && !access.isPartner ? (
          <p className="mb-4 rounded-lg bg-slate-100 p-3 text-sm text-slate-600">
            Ci-dessous, l&apos;espace tel que le partenaire le voit.
          </p>
        ) : null}
        {user ? <QuickQuote user={user} /> : null}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {header}
      {content}
    </div>
  );
}
