import Link from 'next/link';
import { PublicShell } from '@/components/shells/public-shell';
import { LandingCta } from '@/components/landing-cta';
import { FadeIn, ScaleIn } from '@/components/animations';

const steps = [
  { number: '01', title: 'Choisissez votre pays', copy: 'Parcourez les marchés proposés et consultez les informations affichées pour chaque numéro.' },
  { number: '02', title: 'Vérifiez les options', copy: 'Comparez les capacités SMS entrantes, le tarif mensuel et les éventuels justificatifs.' },
  { number: '03', title: 'Gérez votre espace', copy: 'Retrouvez au même endroit les informations de votre compte et, lorsque le service sera disponible, vos lignes.' },
];

export default function HomePage() {
  return (
    <PublicShell>
      <main className="landing-page">
      <div className="launch-strip"><span className="launch-dot" /> NUMÉROS TEMPORAIRES & LOCATION MOBILE <span className="strip-divider">·</span> Recevez vos codes de vérification instantly</div>

      <section className="landing-hero">
        <FadeIn className="hero-copy-block" y={12}>
          <p className="landing-kicker"><span>FR</span><span>BE</span><span>DE</span> FRANCE · BELGIQUE · ALLEMAGNE · +200 PAYS</p>
          <h1>Recevez vos codes<br /><em>instantly.</em><br />Sans carte SIM.</h1>
          <p className="landing-lede">Des numéros temporaires pour recevoir vos codes OTP, ou louez un numéro mobile avec SMS entrants. Paiement à la réception du code.</p>
          <div className="hero-buttons">
            <LandingCta className="site-cta site-cta-large" />
            <a className="text-cta" href="#parcours">Comment ça marche <span aria-hidden="true">→</span></a>
          </div>
          <p className="hero-footnote"><span className="pulse-dot" /> Pas de code, pas de frais. Remboursement automatique.</p>
        </FadeIn>

        <ScaleIn className="hero-visual" delay={0.15} aria-label="Aperçu illustratif de l’espace VNumber" role="img">
          <div className="visual-orbit orbit-one" /><div className="visual-orbit orbit-two" />
          <div className="visual-spark spark-one">✳</div><div className="visual-spark spark-two">✳</div>
          <div className="phone-frame">
            <div className="phone-notch" />
            <div className="phone-screen">
              <div className="phone-topline"><span className="mini-logo">V</span><span className="phone-greeting">VOTRE ESPACE PERSONNEL</span><span className="phone-avatar">V</span></div>
              <div className="phone-welcome"><span>ESPACE CLIENT</span><strong>Vue<br />d’ensemble</strong></div>
              <div className="phone-number-card"><div className="number-card-label"><span className="number-card-icon">i</span><span>NUMÉRO ACTIF</span></div><strong>+33 6 12 34 56 78</strong><small>WhatsApp · Code reçu</small></div>
              <div className="phone-summary"><div><span>Solde</span><strong>25,00 €</strong></div><div><span>Commandes</span><strong>3</strong></div><div><span>Messages</span><strong>2</strong></div></div>
              <div className="phone-section"><strong>Messages récents</strong><span>Votre code WhatsApp : 123456</span></div>
            </div>
          </div>
          <span className="visual-caption">APERÇU DE L’ESPACE CLIENT · ILLUSTRATION</span>
        </ScaleIn>
      </section>

      <section className="proof-bar" aria-label="Principes de VNumber">
        <div><span className="proof-icon">01</span><span><strong>Clair dès le départ</strong><small>Prix et capacités visibles</small></span></div>
        <div><span className="proof-icon">02</span><span><strong>Un espace central</strong><small>Compte et services réunis</small></span></div>
        <div><span className="proof-icon">03</span><span><strong>Vérifié avant lancement</strong><small>Disponibilité confirmée par pays</small></span></div>
      </section>

      <section className="benefits-section" id="avantages">
        <div className="section-heading">
          <p className="section-kicker">PENSÉ POUR VOUS</p>
          <h2>Une identité mobile<br /><em>qui vous ressemble.</em></h2>
          <p>Une expérience conçue pour séparer vos usages et garder l’essentiel à portée de main.</p>
        </div>
        <div className="benefit-grid">
          <article className="benefit-card benefit-card-dark"><span className="benefit-index">01 / PRIVÉ</span><div className="benefit-art art-privacy"><span className="privacy-ring">V</span><i>✳</i></div><h3>Gardez vos usages distincts</h3><p>Gérez votre identité personnelle et professionnelle plus sereinement, depuis un même compte.</p></article>
          <article className="benefit-card"><span className="benefit-index">02 / INTERNATIONAL</span><div className="benefit-art art-globe"><span className="globe">◎</span><span className="globe-tag tag-fr">FR</span><span className="globe-tag tag-be">BE</span><span className="globe-tag tag-de">DE</span></div><h3>Voyez au-delà des frontières</h3><p>Consultez les marchés prévus et leurs conditions avant qu’une ligne soit proposée.</p></article>
          <article className="benefit-card"><span className="benefit-index">03 / MAÎTRISE</span><div className="benefit-art art-control"><span className="control-line" /><span className="control-knob" /><span className="control-line short" /><span className="control-knob second" /></div><h3>Comprenez chaque option</h3><p>Capacités, prix, durée et justificatifs : les détails doivent être lisibles avant toute décision.</p></article>
        </div>
      </section>

      <section className="steps-section" id="parcours">
        <div className="steps-intro"><p className="section-kicker">SIMPLE ET TRANSPARENT</p><h2>Votre parcours,<br /><em>sans détour.</em></h2><p>Voici comment l’expérience VNumber est pensée. Les étapes commerciales seront activées après validation des règles locales et des disponibilités.</p></div>
        <div className="steps-list">{steps.map((step) => <article className="step-row" key={step.number}><span className="step-number">{step.number}</span><div><h3>{step.title}</h3><p>{step.copy}</p></div><span className="step-arrow" aria-hidden="true">↗</span></article>)}</div>
      </section>

      <section className="closing-cta"><div><p className="section-kicker">L’AVENTURE COMMENCE ICI</p><h2>Créez votre espace<br />VNumber dès aujourd’hui.</h2><p>Inscription gratuite. Une vérification de votre adresse e-mail est nécessaire.</p></div><LandingCta className="closing-button" /><span className="closing-decoration" aria-hidden="true">V</span></section>
      </main>
    </PublicShell>
  );
}
