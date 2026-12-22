# API VNumber — socle cible

> ℹ️ **Document partiel.** Cette description couvre le socle NestJS actuel (auth, admin, customer, wallet, top-up payments, catalogues, tarification, health).
> Le plan d’exécution est `docs/MVP_PLAN.md`. Les parcours commandes, réconciliation des webhooks, Instant et Rent ne sont pas encore implémentés.

Cette application NestJS est le backend cible. Il ne reste plus d’application historique `backend/` + `frontend/` depuis M1-01.

## Prérequis

- Node.js 24 ou une version prise en charge par les versions de NestJS et Next.js déclarées.
- npm et accès au registre npm pour installer les dépendances.
- PostgreSQL et Redis locaux avant les tests d’intégration base de données. Les conteneurs de développement sont définis par docker compose up -d postgres redis.
- DATABASE_URL et REDIS_URL de développement dans le fichier .env local à la racine. Ajoutez ces valeurs à un .env existant au lieu de l’écraser ; ne collez pas d’identifiants de production.

## Installer et lancer

Depuis la racine du dépôt :

1. Installer les workspaces avec npm install.
2. Valider le schéma avec `npm run prisma:validate --workspace @vnumber/api`.
3. Appliquer une migration locale avec `docker compose up api-migrate`.
4. Démarrer l’API avec `docker compose up -d api-target` ; sa route de santé est GET http://localhost:3000/api/v1/health.
5. Exécuter les tests de contrat et de santé avec `docker compose up api-test`.

Les commandes Prisma de développement doivent être exécutées uniquement contre une base locale. Les migrations versionnées sont dans prisma/migrations et ont été appliquées à la base PostgreSQL de développement.

## Authentification disponible en développement

- `POST /api/v1/auth/register` crée un compte client en attente et envoie un lien de confirmation via Brevo.
- `POST /api/v1/auth/verify-email` consomme une seule fois le jeton de confirmation (expiration de 24 heures).
- `POST /api/v1/auth/resend-verification` renvoie une confirmation sans révéler si l’adresse existe.
- `POST /api/v1/auth/request-password-reset` demande un lien sans révéler si l’adresse existe.
- `POST /api/v1/auth/reset-password` change le mot de passe et révoque toutes les sessions.
- `POST /api/v1/auth/login` ouvre une session opaque dans un cookie HttpOnly, SameSite=Lax ; la base ne conserve que son empreinte.
- `GET /api/v1/auth/me` retourne le profil et les appartenances de la session.
- `POST /api/v1/auth/select-customer` valide l’appartenance à l’espace client et répond 404 pour tout espace que l’utilisateur ne peut pas voir ; il ne permet donc pas d’énumérer des identifiants.
- `POST /api/v1/auth/logout` révoque la session côté serveur.

Les mutations exigent l’origine configurée par `WEB_ORIGIN`. Cette vérification est appliquée globalement à toute mutation authentifiée par `MutationOriginGuard` ; les routes publiques conservent leur `OriginGuard` explicite. Les limites de tentative d’authentification sont appliquées en fenêtres persistées dans PostgreSQL et indexées par empreintes de données. Les échecs et blocages d’authentification sont journalisés. Les rôles globaux (Super Admin, Administrateur, Support) sont protégés par MFA TOTP ; la première connexion exige l’enrôlement et les nouveaux codes de récupération ne sont affichés qu’une fois. Configurer `MFA_ENCRYPTION_KEY` avec une clé aléatoire de 32 octets encodée en Base64 avant toute connexion admin ; la MFA échoue fermée si la clé manque. L’envoi réel de courriels n’a pas été validé avec des identifiants Brevo ; sans cette configuration, l’inscription échoue volontairement sans créer de compte. Les tests substituent l’appel HTTP Brevo par une réponse locale simulée.

Pour créer une clé locale, exécuter `node -p "require('node:crypto').randomBytes(32).toString('base64')"`, puis placer le résultat dans `.env` sous `MFA_ENCRYPTION_KEY`. Garder la même clé sauvegardée de façon sûre : la remplacer rendra les secrets TOTP actuellement chiffrés illisibles.

## Administration disponible en développement

- `GET /api/v1/admin/dashboard` : comptes, numéros, locations et encaissements confirmés agrégés par devise. Les totaux proviennent des écritures en base et ne signifient pas que des paiements réels sont connectés.
- `GET /api/v1/admin/customers?search=...&page=1&pageSize=25` : recherche paginée d’espaces clients, utilisateurs membres et volumes de gestion ; les contenus SMS ne sont pas renvoyés.
- `PATCH /api/v1/admin/customers/:customerId/status` avec `{ "status": "SUSPENDED" | "ACTIVE" }` : suspend ou réactive l’espace client. ADMIN et SUPER_ADMIN peuvent modifier ; SUPPORT est en lecture seule. Chaque intervention écrit une entrée `AuditLog`.
- `PATCH /api/v1/admin/users/:userId/status` avec `{ "status": "SUSPENDED" | "ACTIVE" }` : suspend/réactive un utilisateur et révoque toutes ses sessions en cas de suspension. Un compte non vérifié ne peut pas être activé ainsi ; seul un SUPER_ADMIN peut modifier un autre SUPER_ADMIN et le dernier SUPER_ADMIN actif est protégé.

Les routes exigent une session authentifiée et une MFA administrateur confirmée. Cette tranche ne fournit pas encore la gestion des numéros, documents, paiements ni tickets.

`GET /api/v1/admin/integrations/status` expose le mode (`mock`, `sandbox`, `live`), l’état des ventes, les devises et, pour chaque fournisseur, uniquement les **noms** de variables présentes ou manquantes. Aucune valeur de clé, de jeton ou d’URL de connexion n’est renvoyée. `POST /api/v1/admin/integrations/:name/test` exige ADMIN ou SUPER_ADMIN et l’origine autorisée ; en mode `mock`, il confirme la configuration sans appeler de fournisseur.

## Configuration et intégrations

Le fichier `.env.example` est la référence des variables. Les valeurs de bac à sable et de production restent côté serveur ; elles ne doivent jamais être copiées dans l’interface, un journal ou un ticket.

- `INTEGRATION_MODE=mock` démarre sans aucune clé fournisseur et n’effectue aucun appel externe.
- `INTEGRATION_MODE=sandbox` permet de développer avec des identifiants partiels ; les noms manquants apparaissent dans l’écran admin sans bloquer le démarrage.
- La production valide strictement son environnement : les clés de chiffrement et, en mode `live`, les variables des fournisseurs requis doivent être présentes. Le message d’erreur ne cite que les noms de variables.
- `SALES_ENABLED` contrôle l’ouverture des ventes ; il ne peut pas être actif en mode `mock` dans un environnement de production.

Les intégrations CinetPay, Stripe, PVACodes, DIDWW, Brevo et le stockage documentaire sont déclarées dans `src/config/integrations.ts`. Le test de connexion réel sera ajouté avec chaque adaptateur, lorsque les identifiants de bac à sable seront disponibles.

## Adaptateurs mock

En `INTEGRATION_MODE=mock`, `MockIntegrationsModule` fournit six contrats sans clé ni appel externe : numéros Instant, numéros Rent, paiement, courriel, stockage local et taux FX manuels. Aucun adaptateur mock n’est importé en `sandbox` ou `live`.

- Les données sont déterministes : France, Belgique et Allemagne ; applications et numéros fixes ; taux EUR/XAF, EUR/USD et USD/XAF fixes.
- Chaque scénario est sélectionnable par opération (`scenario`) ou par `MOCK_SCENARIO` : `success`, `no-code`, `timeout`, `out-of-stock`, `provider-error`, `payment-failure`, `payment-pending`, `provisioning-failure`.
- `MockPaymentAdapter#setScenario` force les intentions suivantes ; les webhooks mock acceptent l’en-tête `x-mock-signature: invalid` pour tester le rejet.
- `LocalStorageAdapter` écrit sous `STORAGE_LOCAL_PATH` ou dans le répertoire temporaire système, valide les clés et refuse toute traversée de répertoire.
- `ManualFxAdapter` échoue fermé (`MissingFxRateError`) si une paire n’existe pas : aucun taux n’est inventé.

Les tests `apps/api/test/mock-integrations.test.ts` couvrent chaque scénario, la déterminisme des fixtures, le remboursement partiel, la validation des webhooks et le refus des clés de stockage dangereuses.

Pour attribuer un rôle global au premier administrateur, créer et vérifier son compte normalement, puis exécuter depuis le conteneur API : `docker compose exec api node --import tsx scripts/grant-admin.ts admin@example.com SUPER_ADMIN`. La commande refuse les comptes absents, suspendus ou non vérifiés, crée un événement d’audit et exige la MFA à la prochaine connexion. Limiter l’accès à cette commande aux opérateurs autorisés.

`GET /api/v1/admin/countries` expose les trois marchés et leurs validations. `PATCH /api/v1/admin/countries/:countryCode` permet uniquement à SUPER_ADMIN d’enregistrer les validations commerciales, réglementaires et de capacités, les documents, règles SMS/voix et prix. Un marché ne peut être publié qu’avec les trois dates d’approbation, une référence commerciale et une tarification mensuelle.

## Espace client

`GET /api/v1/customer/dashboard` exige une session dont l’espace client actif est valide. Il retourne les numéros, notifications non lues et paiements récents de cet espace uniquement. Les contenus de SMS ne sont pas inclus. La page `/account` affiche ces données et permet de sélectionner un espace actif déjà associé au compte ; aucune donnée de démonstration n’est utilisée.

## Portefeuille et grand livre

- Un portefeuille existe par couple `(customerId, currency)`. Les devises ne sont jamais converties ni additionnées : un solde EUR et un solde USD restent deux lignes distinctes.
- `GET /api/v1/wallet` retourne tous les portefeuilles de l’espace actif ; `GET /api/v1/wallet?currency=EUR` retourne un seul portefeuille (ou un solde nul non persisté s’il n’existe pas encore).
- `GET /api/v1/wallet/ledger?currency=EUR&limit=25&cursor=<uuid>` retourne les écritures de l’espace actif, de la plus récente à la plus ancienne, avec pagination par curseur.
- `WalletService` expose `topUp`, `reserve`, `capture`, `release`, `refund` et `adjust`. Ces opérations ne sont pas encore routées publiquement : les paiements (M2-03 et suivants) les appellent côté serveur.
- Chaque mouvement s’exécute dans une transaction PostgreSQL qui verrouille la ligne du portefeuille (`SELECT … FOR UPDATE`), vérifie les invariants, incrémente `version` et ajoute une écriture immuable dans `WalletLedger`. Le solde affiché est un cache ; `reconcile()` recalcule le solde à partir du grand livre et signale toute divergence.
- Chaque mouvement exige une clé d’idempotence unique par opération. Rejouer la même clé avec les mêmes paramètres renvoie le résultat initial ; la rejouer avec un montant, une devise, un type ou une référence différents est rejeté.
- Les montants sont manipulés en centimes entiers (`BigInt`) et non en nombres flottants ; un montant nul, négatif, à plus de deux décimales ou hors plafond est refusé.
- `apps/api/test/wallet-ledger.test.ts` couvre la séquence exacte des mouvements, l’idempotence, les refus (solde insuffisant, devise inconnue, clé réutilisée), la séparation des devises, une séquence aléatoire de 120 mouvements sans solde négatif, et la pagination.

## Paiements et rechargement

- `GET /api/v1/payments/methods?currency=EUR` retourne uniquement les prestataires activés pour cette devise et configurés pour le mode courant. En `mock`, seul `mock-payment` apparaît ; en `sandbox`/`live`, CinetPay n’apparaît que pour XAF.
- `POST /api/v1/payments/top-up` avec `{ "provider", "currency", "amount", "phone"?, "idempotencyKey"? }` crée un paiement `TOP_UP` local puis une intention chez le prestataire. Le montant est normalisé en centimes entiers ; une devise sans décimale (XAF) refuse les fractions. CinetPay exige un numéro camerounais.
- `POST /api/v1/payments/:paymentId/verify` interroge le prestataire côté serveur. Le portefeuille n’est crédité que si la référence, le montant et la devise confirmés correspondent exactement au paiement local. L’appel est idempotent : une deuxième vérification renvoie `credited: false` sans recréditer.
- `GET /api/v1/payments/:paymentId` ne lit que l’état local et n’appelle jamais le prestataire.
- Le retour navigateur (`?payment=return&paymentId=…`) n’est jamais une preuve de paiement ; les paramètres d’URL sont ignorés. Les webhooks signés et la réconciliation arrivent en M2-05.
- Chaque création, crédit et échec écrit une entrée `AuditLog` (`PAYMENT_TOPUP_CREATED`, `PAYMENT_TOPUP_CREDITED`, `PAYMENT_TOPUP_FAILED`) sans contenu de paiement sensible.
- `CinetPayAdapter` est porté depuis l’ancien backend : identifiants dans le corps JSON, `data.payment_url` à l’initialisation, `data.status` à la vérification. Le remboursement CinetPay n’est pas encore vérifié et répond 501. Voir `docs/PROVIDER_NOTES.md` §3 et le bloqueur B-006.
- La page `/account` affiche les soldes par devise et les moyens de paiement disponibles pour la devise sélectionnée. Le formulaire de recharge complet arrive avec M2-06.

## Tarification, FX et devis

- `POST /api/v1/pricing/quote` calcule un prix côté serveur. Le corps est `{ "product": "INSTANT", "catalogItemId": "<uuid>", "currency": "EUR" }` ou `{ "product": "RENTAL", "providerNumberId": "<uuid>", "currency": "EUR", "termMonths": 1 }`.
- Le prix vient uniquement d’une `PriceRule` activée (`product`, pays, provider, devise, marge, frais fixes, marge minimale, arrondi, taxe) et d’un `FxRate` manuel. Aucun prix client n’est accepté : le montant est toujours recalculé.
- Le devis contient le coût fournisseur natif, le taux FX utilisé, la décomposition (marge, frais, taxe) et le total TTC. Le total est le prix affiché et facturé.
- Un `expectedTotal` facultatif permet au navigateur de signaler le prix qu’il a affiché. S’il diffère du calcul serveur, la requête est refusée en `409` ; un prix absent, expiré ou mal configuré échoue fermé (`404`/`503`), jamais avec un taux inventé.
- `instantOrderPricing()` et `rentalOrderPricing()` produisent les valeurs `Order`/`OrderItem` et un instantané `priceSnapshot` (coût fournisseur, FX, règle, prix) à conserver dans `Order.metadata`. M4 branchera ces helpers sur la création de commande.
- Les devises sans décimale (XAF) restent entières ; les modes d’arrondi sous-unitaires y sont refusés. Les tests `apps/api/test/pricing.test.ts` couvrent marge, frais, taxe, arrondis, conversion FX, marge minimale, devise XAF, taux manquant et prix falsifié.

## Catalogue Instant public

- `GET /api/v1/catalog/instant/countries?currency=EUR` retourne les pays qui possèdent au moins un service activé et tarifé dans la devise demandée, avec le nombre de services et le prix TTC le plus bas.
- `GET /api/v1/catalog/instant/services?country=FR&currency=EUR` retourne les services de ce pays, triés par prix TTC. Un pays sans inventaire activé et tarifé répond `404`.
- `GET /api/v1/catalog/instant/quote?catalogItemId=<uuid>&currency=EUR` retourne le devis serveur complet ; `expectedTotal` est facultatif et un total différent répond `409`.
- Les trois routes sont publiques, en lecture seule et limitées à 120 requêtes par minute et par client. Le compteur est en mémoire, par processus : il freine les boucles et le scraping occasionnel, pas un attaquant distribué.
- Seules les lignes `ProviderCatalogItem` activées avec une `PriceRule` activée sont visibles. Le coût fournisseur, la marge et le taux FX ne sont jamais renvoyés au navigateur ; un service sans règle ou sans taux est masqué au lieu d’afficher un prix inventé.
- Les règles de prix sont propres à chaque couple pays/provider/devise. Le seed de développement crée des règles indicatives pour FR/BE/DE en EUR, USD et XAF ; elles doivent être remplacées depuis l’administration avant toute vente réelle.
- La page `/numbers` consomme ces routes et ouvre l’étape de revue `/checkout`. Cette étape n’enregistre aucune commande et ne débite rien : le paiement à la commande arrive en M4.

## Isolation des espaces clients

- Le client actif vient exclusivement de la session (`Session.activeCustomerId`). Aucun paramètre de requête, corps ou route ne peut le remplacer.
- `TenantContext` (`src/common/tenant.ts`) fournit le filtre `customerId` à toute requête client et `assertOwned()` transforme une ressource d’un autre espace en 404.
- `ActiveCustomerGuard` renvoie 403 lorsqu’aucun espace n’est sélectionné, avant même d’entrer dans le service.
- Une ressource appartenant à un autre espace renvoie 404, jamais 403 ni 200, pour ne pas confirmer son existence.
- `apps/api/test/tenant-isolation.test.ts` crée deux espaces, vérifie que chaque tableau de bord ne contient que ses propres notifications et paiements, que `?customerId=` est ignoré, qu’une sélection croisée renvoie 404, et qu’une session expirée, révoquée ou falsifiée renvoie 401.

Toute nouvelle route client doit réutiliser `CurrentAuth`, `requireTenant` et `TenantContext`, et ajouter un cas croisé dans cette suite.

## Catalogue

Le catalogue mobile Vonage, les forfaits SMS/voix, l’adaptateur fournisseur et les modèles d’abonnement et de consommation associés ont été supprimés en M1-02. Le catalogue Instant (PVACodes) et Rent (DIDWW) est reconstruit en M3 sur des capacités fournisseur vérifiées.

La garde de session est globale : une nouvelle route NestJS est protégée par défaut et doit être explicitement marquée publique pour être accessible sans cookie.

Les modules location, catalogue, SMS, appels, paiement et gestion documentaire ne sont pas encore implémentés. Une réponse HTTP 200 sur le point santé ne prouve aucune de ces fonctions.
