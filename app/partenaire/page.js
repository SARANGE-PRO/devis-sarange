import PartnerHome from '@/components/partner/PartnerHome';

// Manifeste propre à l'espace partenaire : installé sur l'écran d'accueil
// (PWA), il s'ouvre sur /partenaire et non sur l'application du bureau.
export const metadata = {
  title: 'Espace partenaire — SARANGE',
  description: 'Espace partenaire SARANGE : chiffrage des volets roulants solaires.',
  manifest: '/partenaire.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'SARANGE Devis',
    statusBarStyle: 'default',
  },
};

export default function PartnerPage() {
  return <PartnerHome />;
}
