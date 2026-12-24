export type LegalDoc = {
  slug: string;
  title: string;
  intro: string;
  sections: Array<{ heading: string; body: string[] }>;
};

export const LEGAL_DOCS: LegalDoc[] = [
  {
    slug: 'cgv',
    title: 'Conditions générales de vente',
    intro:
      'Les présentes conditions régissent la vente de numéros temporaires (VNumber Instant) et de locations de numéros (VNumber Rent) sur la plateforme VNumber.',
    sections: [
      {
        heading: '1. Objet et périmètre',
        body: [
          'VNumber propose deux produits : VNumber Instant, un numéro temporaire destiné à recevoir un code SMS à usage unique, facturé à la livraison du code ; et VNumber Rent, la location d\'un numéro mobile avec réception SMS selon les capacités indiquées sur la fiche du numéro, facturée par période.',
          'Le service est fourni « en l\'état » pendant la phase de lancement. Les disponibilités de pays, d\'applications et de numéros dépendent des capacités techniques confirmées et peuvent évoluer sans préavis.',
        ],
      },
      {
        heading: '2. Prix et paiement',
        body: [
          'Les prix sont affichés en euros, francs CFA ou dollars US, toutes taxes comprises lorsque la TVA s\'applique. Le paiement s\'effectue par crédit du portefeuille VNumber ou par carte lors de la commande, selon le parcours proposé.',
          'Toute commande implique l\'acceptation des présentes conditions. Un reçu ou une facture est disponible dans votre espace client.',
        ],
      },
      {
        heading: '3. Livraison et exécution',
        body: [
          'VNumber Instant : le numéro est réservé immédiatement après paiement. Si aucun code SMS n\'arrive dans le délai affiché, la capture est annulée et les fonds sont remboursés automatiquement sur votre portefeuille.',
          'VNumber Rent : l\'activation démarre après paiement et, le cas échéant, validation des documents KYC requis par le pays du numéro. Le délai d\'activation est indiqué avant la commande.',
        ],
      },
      {
        heading: '4. Utilisation autorisée',
        body: [
          'Les numéros sont fournis pour recevoir des codes de vérification relatifs à des comptes que vous êtes autorisé à créer, et pour recevoir des SMS légitimes. La revente de numéros, la création massive de comptes, le spam, la fraude et les usages interdits par les présentes conditions ou par la loi sont prohibés.',
          'Le non-respect entraîne la suspension du compte sans remboursement des périodes en cours, conformément à la politique d\'utilisation acceptable.',
        ],
      },
      {
        heading: '5. Responsabilité',
        body: [
          'VNumber s\'appuie sur des services techniques tiers pour fournir les numéros et traiter les paiements. En cas d\'indisponibilité technique, la commande est remboursée. La responsabilité de VNumber est limitée au montant payé pour la commande concernée.',
        ],
      },
    ],
  },
  {
    slug: 'confidentialite',
    title: 'Politique de confidentialité',
    intro:
      'Cette politique décrit les données personnelles traitées par VNumber, leurs finalités et vos droits.',
    sections: [
      {
        heading: '1. Données traitées',
        body: [
          'Compte : nom, adresse e-mail, mot de passe (stocké uniquement sous forme de hachage), authentification à deux facteurs le cas échéant.',
          'Facturation : profil de facturation que vous saisissez (nom, adresse, TVA intracommunautaire) et les mentions reprises sur vos factures.',
          'Commandes : historique des commandes, paiements et mouvements de portefeuille, nécessaires à la comptabilité et au support.',
          'Vérifications KYC : lorsque le pays du numéro l\'exige, les pièces justificatives que vous téléversez sont chiffrées au repos et accessibles uniquement aux agents habilités.',
        ],
      },
      {
        heading: '2. Finalités et bases légales',
        body: [
          'Exécution du contrat (fournir les numéros et codes achetés), intérêt légitime (sécurité, prévention de la fraude, limitation des abus) et obligation légale (facturation, conservation comptable).',
        ],
      },
      {
        heading: '3. Partage',
        body: [
          'Vos données ne sont pas vendues. Elles sont partagées uniquement avec les prestataires techniques strictement nécessaires à l\'exécution du service : traitement des paiements, attribution des numéros, envoi des e-mails transactionnels et hébergement.',
        ],
      },
      {
        heading: '4. Vos droits',
        body: [
          'Accès, rectification, suppression, portabilité et opposition : écrivez au support depuis votre espace client. Les données de facturation soumises à une obligation légale de conservation ne peuvent pas être supprimées avant l\'échéance.',
        ],
      },
    ],
  },
  {
    slug: 'cookies',
    title: 'Politique cookies',
    intro: 'VNumber utilise le strict minimum de cookies pour fonctionner.',
    sections: [
      {
        heading: '1. Cookies indispensables',
        body: [
          'Un seul cookie de session (`vnumber_session`) est déposé lors de la connexion. Il est strictement nécessaire au fonctionnement du service : HttpOnly, SameSite=Lax, limité au chemin de l\'API et supprimé à la déconnexion.',
        ],
      },
      {
        heading: '2. Cookies absents',
        body: [
          'Pendant la phase de lancement, VNumber ne dépose aucun cookie publicitaire, aucun cookie de mesure d\'audience tierce et n\'utilise aucun traceur tiers. Aucun bandeau de consentement n\'est donc nécessaire.',
          'Si de la mesure d\'audience était ajoutée ultérieurement, cette page serait mise à jour et un consentement préalable serait recueilli.',
        ],
      },
    ],
  },
  {
    slug: 'mentions-legales',
    title: 'Mentions légales',
    intro: 'Éditeur, hébergement et contact du service VNumber.',
    sections: [
      {
        heading: '1. Éditeur',
        body: [
          'VNumber est édité et exploité par son opérateur. Les coordonnées complètes de l\'éditeur (dénomination, forme juridique, siège, numéro d\'enregistrement et TVA) sont renseignées ici avant l\'ouverture des ventes.',
        ],
      },
      {
        heading: '2. Hébergement',
        body: [
          'Le service est hébergé sur une infrastructure cloud dont l\'identité et le lieu sont précisés ici avant l\'ouverture des ventes.',
        ],
      },
      {
        heading: '3. Contact et réclamation',
        body: [
          'Le support est joignable depuis votre espace client (onglet Assistance). Une réclamation relative à une facture ou à un remboursement est traitée dans un délai de 30 jours.',
        ],
      },
    ],
  },
  {
    slug: 'remboursements',
    title: 'Politique de remboursement et d\'annulation',
    intro: 'Quand et comment vous êtes remboursé, et comment annuler une location.',
    sections: [
      {
        heading: '1. VNumber Instant',
        body: [
          'Si aucun code SMS n\'arrive dans le délai affiché, la capture est annulée automatiquement et le montant est remboursé sur votre portefeuille, sans démarche de votre part.',
          'Si un code est livré, la vente est définitive : un numéro dont le code a été reçu ne peut pas être remboursé.',
        ],
      },
      {
        heading: '2. VNumber Rent',
        body: [
          'Une location peut être annulée à tout moment depuis votre espace client. Le numéro reste actif jusqu\'à la fin de la période payée ; la période en cours n\'est pas remboursée et la reconduction est désactivée.',
          'Si l\'activation échoue pour une cause imputable au service, la commande est remboursée intégralement.',
        ],
      },
      {
        heading: '3. Crédits de portefeuille',
        body: [
          'Les recharges de portefeuille utilisées pour une commande sont remboursées avec la commande. Un crédit de portefeuille non utilisé peut être remboursé sur demande au support, déduction faite des bonus éventuels.',
        ],
      },
      {
        heading: '4. Suspension pour abus',
        body: [
          'En cas de suspension pour violation de la politique d\'utilisation acceptable, les périodes en cours ne sont pas remboursées, conformément aux conditions générales de vente.',
        ],
      },
    ],
  },
  {
    slug: 'utilisation-acceptable',
    title: 'Politique d\'utilisation acceptable',
    intro: 'Ce que vous pouvez faire avec un numéro VNumber — et ce qui est interdit.',
    sections: [
      {
        heading: '1. Usages autorisés',
        body: [
          'Recevoir des codes de vérification ponctuels pour des comptes que vous avez le droit de créer, et recevoir des SMS légitimes sur un numéro loué.',
        ],
      },
      {
        heading: '2. Usages interdits',
        body: [
          'Création massive de comptes, spam, fraude, usurpation d\'identité, contournement de sanctions, hameçonnage, plateformes adultes ou de paris là où la loi ou les conditions du service l\'interdisent, revente de numéros, toute activité illégale.',
        ],
      },
      {
        heading: '3. Contrôles et sanctions',
        body: [
          'Des garde-fous automatiques s\'appliquent : limites de vitesse de commande, plafonds quotidiens, liste de blocage de pays et d\'applications, revue manuelle au-delà des seuils. Un compte signalé peut être suspendu et ses numéros libérés.',
        ],
      },
    ],
  },
  {
    slug: 'conservation-donnees',
    title: 'Durées de conservation des données',
    intro: 'Combien de temps chaque catégorie de données est conservée.',
    sections: [
      {
        heading: '1. Compte et sessions',
        body: [
          'Le compte est conservé tant qu\'il est actif et supprimé sur demande après clôture. Les sessions expirées sont purgées automatiquement.',
        ],
      },
      {
        heading: '2. Codes SMS',
        body: [
          'Les codes reçus sont chiffrés, visibles uniquement par vous pendant une durée limitée, puis supprimés par un purge automatique. Le contenu des SMS n\'est jamais utilisé à d\'autres fins.',
        ],
      },
      {
        heading: '3. Factures et paiements',
        body: [
          'Les factures et écritures de portefeuille sont conservées pendant la durée légale de conservation comptable applicable (10 ans en droit belge pour les pièces comptables).',
        ],
      },
      {
        heading: '4. Documents KYC',
        body: [
          'Les pièces justificatives sont chiffrées et conservées le temps de la validité de la vérification, puis supprimées. Les agents qui les consultent laissent une trace d\'audit.',
        ],
      },
    ],
  },
];

export function findLegalDoc(slug: string): LegalDoc | undefined {
  return LEGAL_DOCS.find((doc) => doc.slug === slug);
}
