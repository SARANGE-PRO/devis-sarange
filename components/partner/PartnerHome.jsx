'use client';

import { useCallback, useEffect, useState } from 'react';
import { FilePlus2, Loader2, LogOut, Sun, UserRound, Wallet } from 'lucide-react';

import FirebaseAuthCard from '@/components/FirebaseAuthCard';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import PartnerQuoteEditor from '@/components/partner/PartnerQuoteEditor';
import PartnerCommissions from '@/components/partner/PartnerCommissions';
import PartnerOfficeQuotes from '@/components/partner/PartnerOfficeQuotes';
import PartnerProfile from '@/components/partner/PartnerProfile';
import PartnerQuoteList from '@/components/partner/PartnerQuoteList';
import PartnerRequests from '@/components/partner/PartnerRequests';
import { partnerFetch } from '@/components/partner/partner-fetch';
import { highlightedPartnerRequests } from '@/lib/partner/partner-request.mjs';

/**
 * Espace partenaire : accès réservé aux comptes partenaires (et aux
 * administrateurs). Liste des devis du partenaire, écran de devis complet
 * (calcul serveur), envoi pour signature et signature sur place.
 */

function PartnerWorkspace({ user, isAdmin }) {
  const [view, setView] = useState({ mode: 'list', quoteId: '' });
  const [quotes, setQuotes] = useState([]);
  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [requests, setRequests] = useState([]);
  const [requestsState, setRequestsState] = useState({ loading: true, error: '' });

  // Demandes de devis complémentaire : chargées à part, sans bloquer la liste.
  const refreshRequests = useCallback(async () => {
    setRequestsState((current) => ({ ...current, loading: true }));
    try {
      const data = await partnerFetch(user, '/api/partner/requests');
      setRequests(data.requests || []);
      setRequestsState({ loading: false, error: '' });
    } catch (loadError) {
      setRequestsState({ loading: false, error: loadError.message });
    }
  }, [user]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await partnerFetch(user, '/api/partner/quotes');
      setQuotes(data.quotes || []);
      setCatalog(data.catalog || null);
      setError('');
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    // Chargement initial de la liste (appel réseau, état mis à jour à la réponse).
    void refresh();
    void refreshRequests();
  }, [refresh, refreshRequests]);

  const backToList = () => {
    setView({ mode: 'list', quoteId: '' });
    void refresh();
    void refreshRequests();
  };

  if (view.mode === 'edit') {
    return (
      <PartnerQuoteEditor
        key={view.quoteId || 'new'}
        user={user}
        catalog={catalog}
        quoteId={view.quoteId}
        onClose={backToList}
        onOpenQuote={(quoteId) => setView({ mode: 'edit', quoteId })}
      />
    );
  }

  if (view.mode === 'profile') {
    return <PartnerProfile user={user} onClose={() => setView({ mode: 'list', quoteId: '' })} />;
  }

  if (view.mode === 'commissions') {
    return <PartnerCommissions quotes={quotes} requests={requests} onClose={() => setView({ mode: 'list', quoteId: '' })} />;
  }

  if (view.mode === 'requests') {
    return (
      <PartnerRequests key={view.requestId || 'all'} user={user} initialOpenId={view.requestId} requests={requests} loading={requestsState.loading} error={requestsState.error}
        onRefresh={() => void refreshRequests()} onClose={() => setView({ mode: 'list', quoteId: '' })} />
    );
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2 sm:justify-end">
        <button type="button" onClick={() => setView({ mode: 'requests', quoteId: '' })}
          title="Aluminium, teinte exceptionnelle, autre produit : SARANGE fait le devis."
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-orange-300 bg-orange-50 px-3 text-sm font-semibold text-orange-800">
          <FilePlus2 size={15} /> Demandes à SARANGE{requests.length ? ` (${requests.length})` : ''}
        </button>
        <button type="button" onClick={() => setView({ mode: 'commissions', quoteId: '' })}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-sm font-semibold text-emerald-800">
          <Wallet size={15} /> Mes commissions
        </button>
        <button type="button" onClick={() => setView({ mode: 'profile', quoteId: '' })}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600">
          <UserRound size={15} /> Mon profil et mes e-mails
        </button>
      </div>
      {requestsState.error ? (
        <p className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">Demandes à SARANGE : {requestsState.error}</p>
      ) : null}
      <PartnerOfficeQuotes user={user} requests={highlightedPartnerRequests(requests)}
        onOpen={(requestId) => setView({ mode: 'requests', quoteId: '', requestId })} />
      <PartnerQuoteList
      user={user}
      quotes={quotes}
      loading={loading}
      error={error}
      showPartnerName={isAdmin}
      onRefresh={() => { void refresh(); void refreshRequests(); }}
      onNew={() => setView({ mode: 'edit', quoteId: '' })}
      onOpen={(quoteId) => setView({ mode: 'edit', quoteId })}
      />
    </>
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
      <div className="mx-auto max-w-3xl p-4 md:p-6">
        {access.isAdmin && user ? <ModelPublishCard user={user} /> : null}
        {access.isAdmin && !access.isPartner ? (
          <p className="mb-4 rounded-lg bg-slate-100 p-3 text-sm text-slate-600">
            Ci-dessous, l&apos;espace tel que le partenaire le voit (avec tous les devis partenaires). Les devis
            créés ici arrivent aussi dans « Mes devis ».
          </p>
        ) : null}
        {user ? <PartnerWorkspace user={user} isAdmin={access.isAdmin === true} /> : null}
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
