# Processus d'achat d'un numéro temporaire

*De la recherche du numéro à la réception du code, étape par étape, avec l'API utilisée à chaque étape.*

---

## 1. Vue d'ensemble

Trois acteurs interviennent :

* **Le client :** Il s'est inscrit sur le site, il choisit un pays et une application, il paie et il reçoit son numéro puis son code.
* **Le site (son serveur) :** Il affiche les choix, encaisse le paiement, commande le numéro et montre le code au client.
* **Le fournisseur de numéros :** Il possède les numéros, les attribue et renvoie le code SMS reçu. Le site lui parle uniquement par son API.

> **Note de sécurité :** Le client ne parle jamais au fournisseur. Tout passe par le serveur du site, qui garde la clé API secrète.

---

## 2. Le parcours complet et l'API de chaque étape

| Étape | Ce que fait le client | Ce que fait le site | API utilisée |
| :--- | :--- | :--- | :--- |
| **1. Inscription** | Crée son compte (e-mail, mot de passe, téléphone, adresse). | Enregistre et identifie l'utilisateur. | Aucune (fait par le site) |
| **2. Choix du pays** | Choisit France, Allemagne, etc. | Affiche la liste des pays disponibles. | Obtenir les pays |
| **3. Choix de l'application** | Choisit WhatsApp, TikTok, Instagram... | Affiche les applications possibles pour ce pays. | Obtenir les services |
| **4. Prix et stock** | Voit le prix et si le numéro est disponible. | Calcule le prix de vente (prix du fournisseur + marge + frais) et masque ce qui est en rupture. | Consulter prix et stock |
| **5. Paiement** | Paie sur le site (Orange Money, MTN MoMo, carte...). | Attend la confirmation du paiement. Rien n'est commandé avant. | Aucune (moyens de paiement du site) |
| **6. Achat du numéro** | Voit « achat en cours » puis son numéro. | Commande le numéro, enregistre la commande, le numéro et l'heure. | Acheter un numéro temporaire |
| **7. Réception du code** | Saisit le numéro dans l'application, puis attend. | Interroge l'API toutes les quelques secondes. Dès que le code arrive, il l'enregistre et l'affiche. | Récupérer le code SMS |
| **8. Pas de code** | Clique sur « annuler » ou attend la fin du délai. | Annule la commande, met le statut à jour et rembourse selon les règles du site. | Annuler une commande |
| **9. Suivi** | Retrouve ses commandes dans son espace. | Affiche l'historique et les statuts de chaque commande. | Suivi et historique des commandes |
| **Admin** | *N/A* | L'administrateur voit le solde du compte fournisseur et reçoit une alerte quand il est bas. | Consulter le solde |

---

## 3. Les statuts d'une commande

Le site doit garder le statut de chaque commande pour savoir quoi faire et quoi afficher :

| Statut | Signification | Action suivante |
| :--- | :--- | :--- |
| **En attente de paiement** | Le client a choisi mais n'a pas encore payé. | Attendre le paiement. |
| **Payée** | Paiement confirmé. | Commander le numéro. |
| **Numéro attribué** | Le client a son numéro. | Attendre le code. |
| **Code reçu** | Le code est affiché au client. | Commande terminée. |
| **Annulée ou expirée** | Aucun code dans le délai. | Annuler chez le fournisseur et rembourser. |

---

## 4. Le parcours de l'argent

* **Encaissement :** Le client paie le site, avec les moyens de paiement mis en place sur le site. L'argent arrive chez le propriétaire du site.
* **Approvisionnement :** Le site paie le fournisseur en rechargeant son solde de temps en temps. À chaque achat, le fournisseur débite ce solde du prix du numéro.
* **Marge :** La marge reste au propriétaire du site. *Exemple : le client paie 8, le numéro coûte 1, il reste 7 avant frais de paiement, frais de recharge et taux de change.*
* **Gestion du solde :** Un solde vide fait échouer les achats : prévoir une alerte de solde bas dans l'espace admin.

---

## 5. Règles importantes

* **Paiement préalable :** Toujours encaisser avant d'acheter le numéro chez le fournisseur.
* **Usage unique :** Le numéro sert à recevoir un code, pas à garder le compte ensuite. Le site doit l'expliquer clairement au client.
* **Stock variable :** Un pays ou une application peut manquer à un moment donné. Le site doit gérer ce cas.
* **Pas de garantie :** Une application peut refuser un numéro temporaire. Le client doit être prévenu.
* **Clé API secrète :** Uniquement dans un fichier de configuration du serveur, jamais dans le code visible du site.
* **Délai maximum d'attente du code :** Le site doit annuler automatiquement quand il est dépassé.

> *Note technique : Les noms exacts des actions de l'API suivent la documentation du fournisseur. Ils seront ajustés lors de l'intégration.*