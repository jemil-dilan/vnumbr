# Évaluation préliminaire de la téléphonie publique

> ⚠️ **DOCUMENT SUPERSEDED — ne pas utiliser pour implémenter.**
> Analyse provisoire du 25 novembre 2026, antérieure au choix DIDWW/PVACodes.
> Voir `docs/PROVIDER_NOTES.md` pour les contrats vérifiés et `docs/DECISIONS.md` pour les décisions.
> Conservé uniquement comme contexte historique.

**Vérifié le 25 novembre 2026.** Analyse provisoire pour un lancement incluant le Cameroun, déduit du contexte du projet. Si le marché de lancement diffère, il faudra refaire les vérifications pour le pays concerné.

## Audit du dépôt

- La cible utilise NestJS, Prisma et PostgreSQL. Les modèles `PhoneNumber`, `NumberAssignment`, `Subscription`, `SmsMessage`, `Call`, `UsageRecord` et `ProviderWebhook` existent.
- `NumberAssignment` peut représenter le profil téléphonique : il relie un espace client à un numéro, porte son état et rattache appels, SMS et abonnements.
- Les états prévus couvrent actif, suspendu, expiré et attente de paiement. Les modèles de données ne rendent cependant pas ces fonctions opérationnelles : aucune API d’appel/SMS et aucun webhook télécom ne sont implémentés ; aucun contrôle de forfait n’est appliqué avant une communication.
- L’adaptateur Vonage présent ne fait que rechercher l’inventaire des numéros. Il ne passe pas d’appel et n’envoie pas de SMS.
- Le catalogue API ne liste actuellement que la France, la Belgique et l’Allemagne. Le Cameroun n’est pas activé.

## Fournisseurs pour le Cameroun

| Fournisseur | Appels PSTN | SMS vers téléphones classiques | SMS entrant / bidirectionnel | Numéros et distribution | Tarif public constaté |
| --- | --- | --- | --- | --- | --- |
| **Twilio** | Émission annoncée à 0,4100 USD/min vers les fixes et 0,7873 USD/min vers les mobiles camerounais. La page SIP indique qu’il n’y a pas de numéro vocal Twilio local au Cameroun. Un numéro d’un autre pays pour l’entrant impliquerait un appel international pour le correspondant, si sa capacité et sa joignabilité sont confirmées. | 0,317 USD par segment sortant vers le Cameroun, hors frais opérateur possibles. | **Non** pour le SMS à deux voies au Cameroun selon les règles Twilio : ne couvre pas la réception des SMS et les échanges P2P demandés. | Numéros internationaux annoncés « à partir de » 1,15 USD/mois, sans garantie que ce tarif corresponde à un numéro vocal adapté. Les conditions permettent de fournir les services aux utilisateurs finaux d’un produit logiciel, mais pas de les revendre seuls ; le client reste responsable de ses utilisateurs. | [Voice Cameroun](https://www.twilio.com/en-us/voice/pricing/cm), [SMS Cameroun](https://www.twilio.com/en-us/sms/pricing/cm), [règles SMS Cameroun](https://www.twilio.com/en-us/guidelines/cm/sms), [conditions Twilio](https://www.twilio.com/en-us/legal/tos). |
| **Vonage** | Le Cameroun n’apparaît pas dans la matrice officielle des numéros vocaux. Vonage suggère pour les pays absents un numéro étranger, avec réception entrante « best effort » et appel international. Aucun tarif vocal actuel spécifique au Cameroun n’a été confirmé publiquement. | Les règles pays imposent des contraintes d’expéditeur et interdisent explicitement le trafic P2P au Cameroun. Incompatible avec les SMS personnels vers/depuis des correspondants classiques. | Aucun numéro local bidirectionnel confirmé ; le P2P est interdit par les règles SMS camerounaises de Vonage. | La matrice vocale n’inclut pas le Cameroun. Les règles de redistribution des numéros dépendent du pays et de leur type. | Les prix exacts passent par le [Pricing API Vonage](https://developer.vonage.com/en/api/pricing.v2), authentifié par compte ; les prix « à partir de » ne constituent pas un tarif Cameroun confirmé. Sources : [capacités vocales](https://api.support.vonage.com/hc/en-us/articles/115011761808-Voice-Numbers-Features-Overview), [restrictions SMS Cameroun](https://api.support.vonage.com/hc/en-us/articles/204017303-Cameroon-SMS-Features-and-Restrictions), [achat de numéros](https://developer.vonage.com/en/dashboard/build/phone-numbers/buy-numbers). |
| **Infobip** | Voice et numéros entrants/sortants proposés de façon générale ; disponibilité dépendant du pays, du réseau et de la réglementation. Aucune confirmation publique suffisante pour un numéro camerounais adapté à ce service. | API SMS vers les téléphones classiques ; les exigences d’expéditeur et la couverture camerounaises doivent être confirmées avec le fournisseur. | Pas de confirmation publique suffisante pour un numéro camerounais bidirectionnel dans ce scénario. | Sa description de service prévoit des numéros loués à Infobip puis sous-loués au client. Cela ne confirme pas que VNumber puisse ensuite les attribuer à chacun de ses abonnés : obtenir cette autorisation par écrit. | Les tarifs varient selon destination, réseau et remises ; le montant camerounais doit être obtenu via compte/devis. Sources : [tarifs Infobip](https://www.infobip.com/pricing), [commande et disponibilité des numéros](https://www.infobip.com/docs/resources-and-numbers/get-started-with-resources-and-numbers), [description de service](https://www.infobip.com/policies/service-description). |

Ces prix sont des valeurs publiques susceptibles de changer. Ils ne comprennent pas nécessairement tous les frais réseau, taxes, location, enregistrement d’expéditeur, minimums et frais d’appels entrants. Un forfait client ne peut pas être construit de manière fiable sans devis écrit et coût par destination/réseau.

### Contraintes SMS vérifiées

- Twilio déclare que le SMS à deux voies n’est pas pris en charge au Cameroun. Ses consignes recommandent un expéditeur alphanumérique préenregistré ; le délai d’enregistrement international indiqué est d’environ trois semaines. Les contenus promotionnels ne sont pas admis dans cet enregistrement ; MTN exige le préenregistrement de l’expéditeur alphanumérique. Le prix de 0,317 USD est par segment sortant.
- Vonage interdit le trafic P2P au Cameroun. Il écarte donc cet usage, même si l’API peut acheminer certains SMS applicatifs.
- Un expéditeur alphanumérique sert à l’envoi ; ce n’est pas un numéro de téléphone recevant les appels et les réponses SMS.

## Réglementation à vérifier avant lancement au Cameroun

La loi camerounaise n° 2010/013 prévoit pour les réseaux et la fourniture de services un régime d’autorisation ou de déclaration (art. 7). Elle cite notamment la revente de trafic téléphonique et la fourniture au public de services à valeur ajoutée parmi les activités soumises à déclaration préalable (art. 15), ainsi que l’identification des abonnés et terminaux à la souscription (art. 55). L’ART décrit aussi les conventions d’interconnexion et leur visa.

Ces éléments ne classent pas à eux seuls le montage précis « application + fournisseur international + numéro sous-loué + appels/SMS grand public ». Avant une vente commerciale, demander l’avis d’un professionnel juridique camerounais et une position écrite de l’ART sur le régime applicable, la revente/sous-allocation, l’identification KYC, les données et CDR, l’interconnexion et les obligations de service. Sources : [loi n° 2010/013 sur le site de l’ART](https://www.art.cm/fr/content/loi-n%C2%B02010013-du-21-decembre-2010-regissant-les-communications-electroniques-au-cameroun), [interconnexion et accès aux réseaux](https://art.cm/fr/node/119).

## Architecture cible, sans fournisseur activé

```text
Application mobile
  ├─ appels sortants ──> OutboundCallsModule ──> règles + réservation d’usage ──> Provider Adapter
  ├─ SMS sortants ────> OutboundSmsModule ─────> règles + réservation d’usage ──> Provider Adapter
  └─ événements entrants <── ProviderWebhookModule (signature vérifiée + idempotence)
                                ├─ InboundCallsModule ──> profil + état d’appel + push iOS/Android
                                ├─ InboundSmsModule ─────> profil + historique SMS
                                └─ UsageBillingModule ──> quotas et facturation réelle

NumberManagementModule <── profils, attribution et capacités vérifiées par direction
SubscriptionModule     <── forfaits, paiements confirmés, périodes et états de service
PublicTelephonyModule  <── autorisations communes et disponibilité publique
```

1. Valider le pays de lancement et le régime réglementaire.
2. Développer `UsageBillingModule` : états effectifs, réservation atomique des quotas et idempotence.
3. Développer `NumberManagementModule` : capacités séparées appels/SMS, entrant/sortant ; aucune capacité non vérifiée ne sera affichée.
4. Construire les modules d’appels et SMS sortants derrière un port d’adaptateur. Sans fournisseur réel, ils doivent répondre « service indisponible » sans prétendre avoir acheminé de communication.
5. Ajouter la réception, les notifications d’appel natives et les webhooks après validation des signatures et du routage par numéro.
6. Intégrer un fournisseur après confirmation écrite de ses tarifs, capacités, exigences KYC et droits d’allocation aux utilisateurs finaux.

## Questions à faire confirmer par écrit au fournisseur

Disponibilité d’un numéro local ou caractère international de la solution ; réception depuis MTN, Orange et Camtel ; terminaison sortante fixe/mobile ; SMS-MO/MT et autorisation P2P ; identifiant d’expéditeur et enregistrement ; tarifs par réseau, numéro, appel entrant/sortant et SMS ; minimums, dépôts, taxes et devise ; KYC de chaque utilisateur ; droit de sous-allouer/présenter les numéros dans l’application ; portabilité, restitution et délais de provisioning ; gestion des urgences et réclamations ; SDK voix mobile, APNs/FCM et SLA ; signatures des webhooks, anti-fraude et suspension.

**Décision provisoire : aucune source publique consultée ne confirme à elle seule un fournisseur couvrant au Cameroun l’ensemble demandé (numéros attribuables, appels PSTN entrants/sortants, SMS P2P entrant/sortant et distribution aux abonnés). Aucune intégration ni commande de numéro n’est engagée.**
