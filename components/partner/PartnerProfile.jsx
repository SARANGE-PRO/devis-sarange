'use client';

import { useEffect, useState } from 'react';
import { ArrowLeft, Loader2, RotateCcw, Save } from 'lucide-react';

import { partnerFetch } from '@/components/partner/partner-fetch';
import { PARTNER_PROFILE_LIMITS } from '@/lib/partner/partner-profile.mjs';

const inputClass =
  'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 focus:border-[#0F172A] focus:outline-none';

/**
 * « Mon profil » : ce que le partenaire personnalise dans les e-mails envoyés
 * à ses clients (nom affiché, téléphone, message d'envoi par défaut).
 */
export default function PartnerProfile({ user, onClose }) {
  const [form, setForm] = useState(null);
  const [defaults, setDefaults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const apply = (data) => {
    setDefaults(data.defaults);
    setForm({
      displayName: data.profile.displayName || '',
      phone: data.profile.phone || '',
      message: data.profile.message || data.defaults.message,
    });
  };

  useEffect(() => {
    let cancelled = false;
    partnerFetch(user, '/api/partner/profile')
      .then((data) => !cancelled && apply(data))
      .catch((loadError) => !cancelled && setError(loadError.message));
    return () => {
      cancelled = true;
    };
  }, [user]);

  const update = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }));
    setNotice('');
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      apply(await partnerFetch(user, '/api/partner/profile', { method: 'POST', body: { profile: form } }));
      setNotice('Profil enregistré : il s’applique aux prochains envois.');
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  };

  const shownName = form?.displayName || defaults?.displayName || '';

  return (
    <div className="space-y-4">
      <button type="button" onClick={onClose}
        className="inline-flex h-10 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600">
        <ArrowLeft size={16} /> Mes devis
      </button>
      <div>
        <h1 className="text-xl font-black text-slate-900">Mon profil</h1>
        <p className="text-sm text-slate-500">Ce que vos clients lisent dans les e-mails envoyés en votre nom par SARANGE.</p>
      </div>

      {error ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      {!form ? (
        <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Chargement…</p>
      ) : (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <label className="block text-sm font-semibold text-slate-700">
            Nom affiché
            <input className={`${inputClass} mt-1`} maxLength={PARTNER_PROFILE_LIMITS.displayName}
              placeholder={defaults?.displayName || 'Prénom Nom'} value={form.displayName}
              onChange={(event) => update('displayName', event.target.value)} />
            <span className="mt-1 block text-xs font-normal text-slate-500">
              Expéditeur : « SARANGE – votre conseiller {shownName} ». Laissé vide : le nom de votre compte Google.
            </span>
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Téléphone
            <input className={`${inputClass} mt-1`} type="tel" inputMode="tel" maxLength={PARTNER_PROFILE_LIMITS.phone}
              placeholder="06 12 34 56 78" value={form.phone} onChange={(event) => update('phone', event.target.value)} />
            <span className="mt-1 block text-xs font-normal text-slate-500">
              Ajouté à « Votre conseiller » dans les e-mails, et donné au client dans les relances.
            </span>
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Message d&apos;envoi du devis
            <textarea className={`${inputClass} mt-1 min-h-40`} maxLength={PARTNER_PROFILE_LIMITS.message}
              value={form.message} onChange={(event) => update('message', event.target.value)} />
            <span className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs font-normal text-slate-500">
              Proposé à chaque envoi, modifiable avant d&apos;envoyer. La salutation, le bouton de signature et la signature SARANGE sont ajoutés automatiquement.
              <button type="button" onClick={() => update('message', defaults?.message || '')}
                className="inline-flex items-center gap-1 font-semibold text-slate-600 underline">
                <RotateCcw size={12} /> Message par défaut
              </button>
            </span>
          </label>
          {notice ? <p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{notice}</p> : null}
          <button type="button" onClick={() => void save()} disabled={busy}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#0F172A] text-sm font-bold text-white disabled:opacity-40">
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Enregistrer mon profil
          </button>
        </section>
      )}
    </div>
  );
}
