# VNumber — analyse, architecture cible et feuille de route

> ⚠️ **DOCUMENT SUPERSEDED — ne pas utiliser pour implémenter.**
> Cette analyse date du 17 novembre 2026 et décrit l’état du dépôt avant la refonte.
> La source de vérité est : `docs/DECISIONS.md` > `docs/MVP_PLAN.md` > `docs/PROVIDER_NOTES.md`.
> Conservé uniquement comme contexte historique.

État du document : proposition de démarrage, 17 novembre 2026. Ce document décrit ce qui existe dans le dépôt et ce qu’il reste à construire. Il ne constitue pas une preuve de conformité réglementaire ni de disponibilité commerciale des numéros.

## 1. État actuel du dépôt

- Interface : page unique HTML/CSS/JavaScript servie par Nginx, sans Next.js ni TypeScript.
- API : serveur HTTP Node.js écrit à la main, découpé en quelques routes et services, sans NestJS.
- Données : SQLite synchrone avec schéma créé au démarrage dans le code. Il n’y a ni PostgreSQL, ni Prisma, ni migrations versionnées, ni isolation tenant par politique de base de données.
- Fournisseur télécom : adaptateur Vonage direct pour recherche de numéros, achat/libération et SMS. La route de catalogue impose SMS et voix et ne filtre pas explicitement le type mobile ; cela ne satisfait pas la règle « mobile uniquement ». La location côté client retourne volontairement une réponse 503. Les appels du navigateur et l’attribution client ne sont pas livrés.
- Paiement : service CinetPay Mobile Money en XAF, documenté pour le Cameroun. Il ne constitue pas l’intégration de paiement par carte et Mobile Money pour les marchés européens du cahier des charges. Le code comporte aussi des références à des abonnements Stripe, mais aucun adaptateur Stripe n’est présent dans les fichiers du dépôt.
- Produit : des écrans sont des exemples de démonstration, certains messages sont explicitement qualifiés d’exemples de maquette et des actions sont désactivées. Ils ne doivent pas être confondus avec des opérations réellement effectuées.
- WhatsApp : l’ancien backend contient un répondeur à règles avec des réponses écrites dans answerVnumber. Je n’ai trouvé aucune dépendance ni appel d’IA générative ; cette fonction ne figure pas dans le périmètre produit cible.
- Déploiement : le Compose historique sert le site sur le port 8082 et l’API Node/SQLite. Il provisionne maintenant PostgreSQL 17 et Redis 7 dans des conteneurs de développement liés à 127.0.0.1, avec volumes persistants. L’ancienne API et le nouveau workspace NestJS ne sont pas encore connectés à ces services ; TLS et hébergement cloud restent à mettre en place.
- Vérification : la CLI Prisma valide le schéma ; les migrations architecture, authentification et MFA ont été appliquées à PostgreSQL local. Les builds NestJS et Next.js passent. Les tests du contrat de données, du endpoint de santé, de l’authentification, du cycle MFA et des contrôles admin passent dans Docker contre PostgreSQL. L’interface d’administration et les routes API répondent sur les conteneurs de cible ; l’accès API sans session renvoie 401. Le test d’authentification simule l’envoi Brevo ; l’envoi réel reste à vérifier avec le compte du propriétaire. Cela ne valide ni l’envoi réel de courriel, ni la location, les paiements ou les intégrations télécom.
- Phase 1 : première base technique créée dans apps/api et apps/web. Le schéma, les contraintes composites de propriétaire et les migrations versionnées ont été appliqués. Le catalogue reste fermé tant que fournisseur, capacités par pays et droits contractuels ne sont pas validés. L’ancien frontend et l’ancienne API sur le port 8082 restent distincts de la nouvelle cible.
- Phase 2 en cours : les routes d’inscription, confirmation, récupération de mot de passe, connexion, profil, sélection d’espace client et révocation de session sont en place. La page de compte sélectionne uniquement un espace actif auquel l’utilisateur appartient et affiche un tableau de bord calculé depuis les données réelles de cet espace : numéros actifs, forfaits, notifications et paiements récents, sans corps de communication. Le test d’intégration vérifie la persistance de la sélection et que notifications d’un autre espace ne traversent pas la frontière tenant. Les mots de passe sont dérivés par PBKDF2-SHA256, les jetons aléatoires ne sont stockés qu’en SHA-256, le cookie de session est HttpOnly/SameSite=Lax et les mutations contrôlent l’origine. Une garde globale protège les nouvelles routes par défaut. Les limites d’authentification utilisent des fenêtres persistées et atomiques en base, indexées par empreintes. Les rôles globaux sont bloqués jusqu’à l’enrôlement MFA TOTP ; les secrets sont chiffrés avec AES-256-GCM via `MFA_ENCRYPTION_KEY`, les codes de récupération sont à usage unique et la vérification TOTP résiste au rejeu. Le frontend contient les écrans correspondants et retire le jeton de l’URL après usage. Les tests couvrent l’enrôlement, l’accès protégé, TOTP, les codes de récupération et les contrôles d’authentification. Reste à valider le service Brevo réel et à poursuivre les protections de sécurité.
- Phase 3 en cours : première console globale livrée avec agrégats de gestion, recherche paginée des clients, changements d’état des espaces clients, suspension/réactivation d’utilisateurs (révocation de sessions), protection du dernier Super Admin, premières configurations fournisseur/pays et journalisation d’audit. Le rôle Support est en lecture seule ; ADMIN/SUPER_ADMIN gèrent les clients et les utilisateurs ordinaires, seul SUPER_ADMIN modifie un autre SUPER_ADMIN et approuve les marchés/fournisseurs. Les sélecteurs API omettent les contenus de communications. Builds Next/Nest, typecheck et tests d’intégration Postgres passés. La gestion complète des numéros, offres, paiements, documents, assistance et incidents reste à construire.
- Phase 4 en cours : adaptateur de recherche Vonage Numbers API et catalogue web ajoutés. La recherche demande uniquement `mobile-lvn` avec SMS et voix, filtre le type, le pays, le format E.164 et les capacités/directions, puis calcule un prix EUR à partir du coût fournisseur et d’une majoration pays configurée. Les règles exigent une activation, des dates distinctes de validation commerciale/réglementaire/capacités, une référence d’autorisation, un compte fournisseur production et un prix. Sans ces contrôles, chaque marché reste indisponible et aucun numéro ne s’affiche. Recherche seulement : achat, réservation, location, paiement et attribution restent à réaliser.

Les identifiants éventuellement présents dans le fichier local .env ne sont pas reproduits dans cette analyse. Leur présence dans le dépôt ne prouve ni leur validité, ni les droits contractuels associés.

## 2. Architecture cible proposée

Commencer par un monolithe modulaire avec des frontières de modules strictes. Cela permet de livrer une application cohérente avant d’introduire des services distribués. Le frontend, l’API et les dépendances d’infrastructure restent des processus séparés dans Docker Compose.

### Applications et modules

- Web : Next.js, TypeScript et Tailwind CSS. Les pages publiques, l’espace client et la console d’administration sont des zones distinctes protégées par des contrôles d’accès serveur.
- API : NestJS REST versionnée, validation stricte des entrées, authentification par session sécurisée, contrôle d’accès par rôle et appartenance client, limitation de débit et journalisation structurée.
- Domaines NestJS : identité et clients, catalogue, inventaire fournisseur, locations, forfaits et quotas, communications SMS, voix, paiements et factures, documents et règles pays, support, notifications et administration.
- Persistance : PostgreSQL avec Prisma et migrations versionnées. Redis sert au cache et aux tâches asynchrones ; les données commerciales restent dans PostgreSQL.
- Temps réel : WebSocket authentifié pour les notifications d’état. Les événements de téléphonie et SMS sont d’abord validés et enregistrés dans une boîte de réception webhook idempotente, puis traités en tâche de fond.
- Téléphonie : intégrer le SDK WebRTC ou SIP seulement après confirmation par le fournisseur du flux et des capacités utilisables pour le compte et le pays concernés. Aucun appel n’est simulé.
- Exécution locale : Compose pour web, API, PostgreSQL et Redis. En production : images versionnées, secrets gérés hors du dépôt, stockage documentaire privé, HTTPS, sauvegardes testées, supervision et plan de restauration.

### Frontières importantes

- ProviderAdapter est un contrat interne. Les modules métier ne connaissent jamais les URLs ou formats propres à un opérateur. Chaque implémentation mappe ses réponses et erreurs vers les types internes.
- PaymentAdapter sépare création de paiement, vérification serveur, remboursement et événements signés. Une redirection navigateur n’active jamais un achat.
- CountryPolicy centralise type mobile autorisé, pièces demandées, capacités permises, règles de renouvellement et résiliation. Toute décision d’éligibilité dépend d’une configuration revue, datée et traçable.
- Catalogue : une ligne affichée est issue d’une interrogation fournisseur réussie et fraîche, de type mobile explicitement vérifié et de capacités explicitement retournées. En cas de doute ou d’absence de résultat mobile conforme, le pays affiche « Numéros mobiles indisponibles dans ce pays ». Aucun repli fixe/géographique/national n’est autorisé.
- Activation : paiement confirmé côté serveur, documents requis validés, capacité et autorisation contractuelle confirmées, achat fournisseur réussi et association au client. Les étapes sont idempotentes et les échecs restent dans un état explicite à réconcilier.
- Garde d’opération : numéro actif + produit de service actif + quota suffisant + destination autorisée + capacité fournisseur + politique pays. Cette vérification est faite côté serveur avant toute opération.

### Données et isolation multi-tenant

Chaque donnée commerciale porte un customerId propriétaire, directement ou via une relation dont l’accès est contrôlé. Les API filtrent par client issu de la session, jamais par un identifiant client librement fourni par le navigateur. Ajouter des clés étrangères composites et des contraintes d’unicité qui empêchent de relier une ressource à un autre client. Utiliser PostgreSQL Row-Level Security comme seconde barrière après conception et tests des contextes transactionnels Prisma.

Modèles initiaux à prévoir : Customer, User, Role, Permission, Provider, ProviderAccount, ProviderNumber, PhoneNumber, NumberAssignment, RentalSubscription, SmsPlan, VoicePlan, Subscription, SmsMessage, Call, UsageRecord, Transaction, Invoice, PaymentWebhook, ProviderWebhook, CustomerDocument, CountryRule, Notification, SupportTicket et AuditLog. Les rôles globaux et rôles liés à un client doivent être distincts. Les contenus des communications ne sont pas exposés par les vues ordinaires d’administration.

Les événements de paiement et fournisseur doivent conserver une clé d’idempotence, leur statut de traitement, les dates de réception/traitement et un minimum de données personnelles. Chiffrer les pièces d’identité et contrôler leur accès séparément. La conservation et suppression des données doivent être déterminées avant lancement.

## 3. Dépendances externes et décisions ouvertes

### Télécom

- Vonage est déjà appelé par le code. Sa documentation décrit un filtre de recherche par type mobile et capacités SMS/VOICE, ainsi qu’un SDK Client pour WebRTC. Cela ne confirme pas que des numéros mobiles sont disponibles dans chacun des trois pays, que les fonctions nécessaires sont activées pour le compte, ni que le contrat autorise la sous-attribution commerciale aux clients de VNumber. Ces points doivent être confirmés dans le compte et par écrit avec le fournisseur avant affichage ou vente. Références : [recherche de numéros disponibles Vonage](https://developer.vonage.com/en/numbers/code-snippets/search-available), [guide des numéros et capacités](https://developer.vonage.com/en/voice/voice-api/concepts/numbers), [prérequis WebRTC Vonage](https://developer.vonage.com/en/voice/voice-api/guides/in-app-calling/prerequisites).
- L’API officielle de recherche Vonage accepte `type=mobile-lvn`, des filtres de fonctionnalités et renvoie le coût mensuel, le prix initial, les capacités et des limitations. Cette forme est utilisée pour l’adaptateur de lecture seule. Les restrictions documentées ne remplacent ni les réglages du compte réel, ni la validation écrite des droits de revente.
- Pour SMS, confirmer séparément les capacités entrantes/sortantes, la livraison, les restrictions A2P/P2P par pays et la conformité du flux envisagé. Aucune promesse OTP ou contournement des contrôles tiers ne sera intégrée.
- Pour voix, confirmer réception, émission, présentation du CLI, destination, enregistrement éventuel (désactivé par défaut), webhooks et raccordement WebRTC/SIP.

### Paiement

- Un prestataire carte et un prestataire Mobile Money doivent être choisis selon le pays réel de l’entité marchande, les devises de facturation, les pays d’encaissement et les produits numériques autorisés. Le CinetPay configuré dans le projet vise actuellement un flux XAF/Cameroun et ne valide pas le besoin européen.
- Prévoir une interface de paiement indépendante du prestataire et n’implémenter que les méthodes dont la disponibilité, les webhooks signés, la vérification de statut et les remboursements sont documentés et testables pour l’entité marchande.

### Autres services

- Courriel transactionnel : Brevo est référencé pour vérification d’adresse et récupération. Confirmer domaine expéditeur, secrets, délivrabilité et URLs HTTPS.
- Hébergement : choisir région cloud, PostgreSQL managé, Redis, stockage objet privé, gestion de secrets, sauvegardes, journaux et supervision.
- Réglementation : faire valider les règles par pays par le fournisseur et un conseil compétent, notamment attribution, justificatifs, SMS commerciaux, appels, vie privée, conservation, facturation et résiliation. Aucune mise en production avant validation écrite.
- Domaine et TLS : nom de domaine, certificats HTTPS et URL publique requise par les callbacks.

### Configuration actuelle à vérifier hors dépôt

Avant les intégrations réelles, vérifier dans les consoles des fournisseurs : clés sandbox/production, état du compte, fonctions activées par pays, droits de sous-location, URLs webhook, secret de signature, numéros déjà détenus, tarifs, plafond de dépense et procédure d’incident. Ne pas coller de secrets dans le dépôt ou dans les échanges.

## 4. Feuille de route et critères de sortie

Une phase suivante ne commence qu’après validation des critères et tests de la phase courante. Les tests portent sur de vrais composants en sandbox lorsqu’ils existent ; une simulation locale est toujours étiquetée comme telle.

### Phase 1 — Architecture et base de données

- Installer les espaces web Next.js et API NestJS, la configuration TypeScript, Compose PostgreSQL/Redis et Prisma.
- Écrire le schéma initial, les enums de statut, relations, contraintes, index et migrations.
- Définir le contexte client, les rôles, l’audit, la boîte de réception webhook et la configuration pays.
- Cartographier les données SQLite historiques, sauvegarder le volume, classifier les lignes de démonstration et préparer une migration contrôlée des seules données réelles vers PostgreSQL avec comptes et volumes réconciliés.
- Sortie : migration reproductible depuis une base vide, contrôles de relations et d’isolation testés, plan et essai de conversion des données historiques, documentation d’installation et .env.example sans secrets.

### Phase 2 — Authentification et espace client

- Inscription, connexion, vérification courriel, récupération de compte, sessions sécurisées, rôles et profil.
- Sortie : tests d’accès positifs/négatifs et tentative d’accès inter-client rejetée par l’API et la base.

### Phase 3 — Console administrateur

- Rôles Super Admin, Administrateur et Support, comptes clients, suspension, vues de gestion, journaux d’audit et accès aux données sensibles limité. Une première version existe : tableau de bord, recherche client et changement de statut audité ; poursuivre les autres sections de gestion.
- Sortie : actions sensibles journalisées, autorisations testées, aucun accès général aux corps de communications.

### Phase 4 — Inventaire et location de numéros

- Catalogue en direct, synchronisation, filtre pays/prix/type/capacités, réservation concurrente, transitions de statut et parcours documents.
- Sortie : aucun numéro non mobile ou périmé vendu ; tests de concurrence, de disponibilité vide et de fournisseur indisponible.

### Phase 5 — Forfaits et droits d’usage

- Première tranche livrée : offres SMS et appels distinctes dans l’administration, routes API protégées par rôle, prix EUR, quotas, validité et publication uniquement des offres activées. Chaque création/modification est auditée ; l’interface publique affiche les offres sans faux bouton de souscription. Les achats, les droits d’utilisation, quotas consommables, renouvellements et expirations restent à construire.
- Produits location, SMS et voix indépendants, quotas, validité, renouvellement, suspension et expiration.
- Sortie : tests bloquant service absent, expiré, quota vide, numéro inactif, destination interdite ou capacité absente.

### Phase 6 — Adaptateur télécom et environnement sandbox

- Contrat ProviderAdapter, adaptateur documenté, événements idempotents et synchronisation des consommations.
- Sortie : parcours sandbox réellement vérifiés et preuves de capacités/droits contractuels enregistrées. Tant que cela manque, pays indisponible.

### Phase 7 — SMS

- Boîte de réception, conversations, envoi, statuts, notifications, consentement et contrôles anti-abus.
- Sortie : réception webhook et SMS sortant confirmés par le fournisseur de test, quotas et restrictions vérifiés.

### Phase 8 — Appels

- Historique, notifications et parcours WebRTC/SIP supporté par le fournisseur.
- Sortie : appel entrant et sortant réussis en environnement de test, vérification des droits avant chaque appel, aucun enregistrement par défaut.

### Phase 9 — Paiements, factures et renouvellements

- Adaptateurs carte/Mobile Money retenus, paiements distincts, vérification de webhook, remboursements, factures et relances.
- Sortie : scénarios succès/échec, falsification, rejeu, remboursement et renouvellement testés en sandbox ; aucune activation depuis le navigateur.

### Phase 10 — Sécurité et préparation au déploiement

- Limitation de débit globale, secrets, sauvegardes restaurées en exercice, observabilité, rétention/suppression, HTTPS, CI et revue des contrôles réglementaires. MFA administrateur (TOTP) mise en place ; sa configuration par clé reste obligatoire.
- Sortie : tests de sécurité et de restauration passés, revue des autorisations commerciales et réglementaires signée, puis seulement décision de mise en production.

## 5. Politique de vérité produit

- Une intégration configurée n’est pas une fonctionnalité validée.
- Un numéro n’apparaît que si le fournisseur confirme actuellement son type mobile, sa disponibilité et ses capacités requises.
- Un paiement n’est réussi qu’après confirmation côté serveur par le prestataire.
- Un SMS ou appel n’est annoncé comme opérationnel qu’après test réel dans l’environnement fournisseur approprié.
- Les données de démonstration doivent être clairement étiquetées et retirées des parcours présentés comme réels.
- Le travail peut supprimer les mentions d’assistant ou fonctionnalités d’IA de l’interface si elles ne font pas partie du produit. Il ne doit pas fabriquer une déclaration d’auteur ou aider à dissimuler l’usage d’outils dans le cadre scolaire ; respecter les règles de déclaration de l’établissement.
