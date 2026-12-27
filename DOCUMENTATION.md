# Token Dashboard

Documentation complète du projet `token-dashboard`.

## 1. Résumé

Token Dashboard est un tableau de bord local qui transforme les données de consommation de Codex et OpenCode en métriques lisibles :

- nombre de sessions ;
- tokens d'entrée ;
- tokens mis en cache ;
- tokens de sortie ;
- tokens de raisonnement ;
- total de tokens ;
- répartition par modèle, plateforme et projet ;
- coûts estimés ;
- coût payé selon les abonnements configurés ;
- taux de cache et économie estimée ;
- activité par jour et par heure ;
- limites Codex sur cinq heures et sur la semaine ;
- historique des limites Codex ;
- état des sources Codex et OpenCode ;
- tarifs par modèle ;
- solde ADtention lorsqu'il est disponible.

L'application est volontairement locale. Les fichiers de sessions sont lus sur la machine, les données normalisées sont stockées dans SQLite localement et l'interface est servie par un serveur HTTP Node.js écoutant sur `127.0.0.1`.

## 2. Objectif produit

Le projet répond à trois questions :

1. Combien de tokens ont été utilisés ?
2. Où se trouve la consommation et quel coût représente-t-elle ?
3. Quelles plateformes, modèles, projets et périodes expliquent ce résultat ?

Le projet privilégie une lecture rapide, des filtres prévisibles, des calculs explicables et la conservation locale des données.

### Utilisateurs visés

- développeurs utilisant Codex ;
- développeurs utilisant OpenCode ;
- équipes techniques qui veulent suivre leur usage local ;
- utilisateurs qui ne veulent pas envoyer leurs historiques de sessions à un service tiers.

### Positionnement visuel

L'interface cherche une apparence calme, précise et experte. Elle évite les dashboards SaaS génériques, les gradients décoratifs, le glassmorphism, les néons et les animations inutiles.

## 3. Démarrage rapide

### Prérequis

- Node.js `22.13` ou plus récent ;
- Git pour le clonage et la fonction de mise à jour intégrée ;
- Codex installé et utilisé pour disposer de données Codex ;
- OpenCode installé et utilisé pour disposer de données OpenCode.

Le serveur web utilise les API natives de Node.js. Les dépendances npm de développement servent aux applications Tauri et Electron. Utiliser Node.js 24 LTS pour les builds.

### Cloner le projet

```powershell
git clone https://github.com/Noe-Briffa/token-dashboard.git
cd token-dashboard
```

### Windows

Double-cliquer sur `start.bat`.

Le script :

1. se place dans le dossier du projet ;
2. vérifie la présence de Node.js ;
3. lance `node src/server.js --open` ;
4. ouvre le navigateur ;
5. conserve la fenêtre ouverte pour afficher les erreurs éventuelles.

### macOS et Linux

```sh
./start.sh
```

Le script vérifie Node.js puis démarre le serveur avec l'option `--open`.

### Commandes npm

```powershell
npm start
npm run start:open
npm run collect
npm test
```

| Commande | Fonction |
| --- | --- |
| `npm start` | Démarre le serveur sans ouvrir automatiquement le navigateur. |
| `npm run start:open` | Démarre le serveur et ouvre le navigateur. |
| `npm run collect` | Importe Codex dans SQLite sans démarrer l'interface. |
| `npm test` | Lance les tests natifs Node.js. |

### Choisir un port

Par défaut, le serveur utilise un port libre et affiche l'URL choisie.

```powershell
$env:PORT=4318
npm start
```

L'interface est alors accessible à une adresse semblable à :

```text
http://127.0.0.1:4318
```

## 4. Architecture générale

```text
Fichiers Codex ~/.codex/sessions/*.jsonl
                    |
                    v
              collectCodex()
                    |
                    |
Base OpenCode ~/.local/share/opencode/opencode.db
                    |
                    v
             collectOpenCode()
                    |
                    v
          data/usage.sqlite local
                    |
                    v
              src/server.js
                    |
        --------------------------
        |                        |
        v                        v
  API JSON locale        Fichiers public/
                               |
                               v
                         public/app.js
                               |
                               v
                         Dashboard HTML
```

### Technologies

- Node.js en mode ESM ;
- serveur `node:http` natif ;
- SQLite via `node:sqlite` et `DatabaseSync` ;
- HTML, CSS et JavaScript sans framework frontend ;
- graphiques en barres et classements interactifs en HTML et CSS ;
- Git pour la mise à jour optionnelle depuis l'interface ;
- API OpenAI pour les limites Codex ;
- API ADtention pour le solde et les impressions rémunérées.

### Structure des fichiers

```text
token-dashboard/
├── public/
│   ├── index.html       Structure de la page
│   ├── app.js           Chargement API, filtres et rendu
│   └── style.css        Design responsive et thèmes
├── src/
│   ├── server.js        Serveur HTTP, API et requêtes SQLite
│   ├── collector.js     Schéma SQLite et collecteurs
│   └── cli.js           Import Codex en ligne de commande
├── test/
│   ├── collector.test.js
│   └── server-start.test.js
├── data/
│   └── usage.sqlite     Base locale générée, ignorée par Git
├── start.bat            Démarrage Windows
├── start.sh             Démarrage macOS/Linux
├── package.json         Scripts et contrainte Node.js
├── README.md            Guide rapide
├── PRODUCT.md           Intention produit
├── DESIGN.md            Système visuel
└── DOCUMENTATION.md     Ce document
```

## 5. Serveur local

Le serveur est implémenté dans `src/server.js` avec le module natif `node:http`.

### Adresse réseau

Le serveur écoute uniquement sur :

```text
127.0.0.1
```

Cela signifie qu'il n'est pas exposé directement aux autres machines du réseau local. Cette décision constitue la principale frontière de sécurité de l'application.

### Démarrage

Au démarrage :

1. le dossier `data/` est créé s'il n'existe pas ;
2. la base locale `usage.sqlite` est ouverte ;
3. le schéma et les migrations SQLite sont appliqués ;
4. le serveur commence à répondre ;
5. une première collecte est lancée environ une seconde après l'écoute ;
6. le navigateur peut charger l'interface avant la fin de cette collecte initiale.

Cette séquence évite que l'interface reste inaccessible pendant une collecte longue.

### Fichiers statiques servis

- `/` -> `public/index.html` ;
- `/app.js` -> `public/app.js` ;
- `/style.css` -> `public/style.css`.

Toutes les réponses JSON et tous les fichiers statiques utilisent `Cache-Control: no-store` afin d'éviter de conserver une version obsolète du dashboard ou des métriques.

## 6. Collecte Codex

### Source

Codex est lu depuis :

```text
~/.codex/sessions
~/.codex/archived_sessions
```

L'authentification locale est lue depuis :

```text
~/.codex/auth.json
```

La variable `CODEX_HOME` remplace la racine `~/.codex` pour les sessions, les archives et l’authentification.

### Découverte des fichiers

Le collecteur parcourt les dossiers de sessions et d’archives. Il décompresse les fichiers `.jsonl.zst` en flux dans le processus de collecte, avec le même lecteur de lignes que pour les fichiers `.jsonl`. Il ne crée aucune copie décompressée sur disque. Lorsque les deux formes coexistent, le journal en clair est prioritaire. L’application mémorise dans SQLite le chemin, la taille et la date de modification des fichiers. Un fichier modifié pendant une collecte sera relu à la suivante. En l’absence de fichiers ou en cas d’échec de décompression, la dernière collecte réussie reste disponible.

Les relevés des anciennes versions sans compteur d’appels sont conservés si leur fichier a disparu. Le tableau de bord signale les tokens concernés. Un fichier retrouvé, même déplacé dans les archives, remplace ses anciens relevés.

### Parsing JSONL

Le lecteur extrait les horodatages et décode les lignes utiles au calcul. Les lignes invalides sont ignorées afin qu'une ligne corrompue ne rende pas tout le fichier inutilisable.

Le parser cherche notamment :

- `session_meta` pour l'identifiant, le dossier projet, l'origine et l'heure de création ;
- `turn_context` pour le modèle actif ;
- `payload.info.total_token_usage` pour les snapshots de tokens.

### Calcul des deltas

Codex écrit des compteurs cumulés. Le collecteur ne somme donc pas directement tous les snapshots. Il calcule la différence entre deux snapshots successifs pour éviter de compter plusieurs fois les mêmes tokens.

Les catégories suivies sont :

- `input_tokens` ;
- `cached_input_tokens` ;
- `output_tokens` ;
- `reasoning_output_tokens` ;
- `total_tokens`.

Un premier relevé peut inclure le dernier appel dans `last_token_usage`. Il est compté si ce dernier appel correspond au cumul ou si `history_base` indique une reprise. Un premier cumul ambigu sert de référence. Un compteur répété ne crée aucun appel. Si le compteur redémarre, le nouveau cumul constitue l’apport du relevé.

### Découpage temporel

Les deltas sont regroupés par :

- jour calendaire ;
- heure ;
- modèle.

Les jours et heures sont calculés dans le fuseau `Europe/Paris`.

Une session qui change de modèle ou qui traverse plusieurs jours peut donc produire plusieurs lignes normalisées dans la base locale.

### Gestion des reprises et forks

Les fichiers de reprise peuvent commencer par le dernier appel d’un journal précédent. Le collecteur compare l’identifiant du fil, les compteurs cumulés et ceux du dernier appel. Il retire le premier relevé de la reprise uniquement si un autre fichier du même fil se termine sur ces mêmes compteurs à une date antérieure. La comparaison reste valable après redémarrage grâce aux compteurs conservés dans le cache SQLite. Si le retour ou la suppression d’une source change le statut d’une reprise inchangée, le collecteur recalcule la projection. Le nombre de sessions est calculé par identifiant de session distinct, y compris quand une session utilise plusieurs modèles.

Les fichiers sans activité réelle ne créent pas de fausses sessions utiles.

### Plateforme et agent

La plateforme est `codex`. Le fournisseur est lu dans `model_provider`, avec `openai` par défaut. Les relevés distinguent Codex Desktop, Codex CLI et les sous-agents.

### Correction de projet spécifique

Le collecteur contient un override explicite pour un handoff ChatGPT référencé qui ne contient pas les bonnes métadonnées projet. Ce chemin est réattribué au projet ePortfolio.

Cet override est volontairement local au code actuel et ne constitue pas un système général de détection de projet.

## 7. Collecte OpenCode

### Source

OpenCode est lu depuis :

```text
~/.local/share/opencode/opencode.db
```

La base source est ouverte en lecture seule. Le dashboard ne modifie pas la base OpenCode.

Si le fichier est absent, OpenCode apparaît comme `non connecté` et l'application continue de fonctionner avec Codex ou les données déjà présentes.

### Tables lues

Le collecteur lit principalement :

- `session` ;
- `project` ;
- `message` si cette table existe.

Les informations de session incluent notamment :

- identifiant ;
- projet ;
- parent ;
- agent ;
- modèle ;
- coût rapporté ;
- temps de création et de mise à jour ;
- compteurs de tokens.

### Modèles et fournisseurs

OpenCode peut stocker le modèle sous forme de texte simple ou de JSON. Le collecteur tente de récupérer :

- `id` du modèle ;
- `providerID` du fournisseur ;
- variante éventuelle.

En cas de JSON invalide, le texte brut est utilisé comme identifiant de modèle.

### Agrégation des messages

Lorsque la table `message` est disponible, les tokens sont agrégés avec davantage de précision :

- par `modelID` ;
- par fournisseur ;
- par jour Europe/Paris ;
- par heure Europe/Paris.

Les tokens de cache sont lus depuis `tokens.cache.read`.

Le total est pris depuis `tokens.total` lorsqu'il existe. Sinon il est recalculé avec :

```text
Codex : input + output (raisonnement inclus dans la sortie)
OpenCode : input + cache read + output + reasoning
```

Si l'agrégation des messages échoue, le collecteur utilise les compteurs agrégés de la session comme solution de repli.

### Projection locale

La projection OpenCode est reconstruite à chaque collecte :

1. les anciennes lignes `platform='opencode'` sont supprimées ;
2. les sessions actuelles sont importées ;
3. les sessions supprimées de la base source disparaissent aussi du dashboard.

Ce choix évite de conserver des sessions fantômes.

La lecture OpenCode est exécutée dans un processus Node isolé. Le processus traite la base source puis renvoie uniquement la projection au serveur principal ; sa mémoire native est ainsi libérée à la fin de la collecte. Une collecte OpenCode lourde n'est relancée qu'au maximum toutes les cinq minutes, même si l’interface se rafraîchit chaque minute.

## 8. Base SQLite

La base locale est :

```text
Windows: %APPDATA%/ai-usage-monitor/data/usage.sqlite
Autres plateformes et environnement de développement: data/usage.sqlite
```

Elle utilise le mode WAL (`Write-Ahead Logging`) et est ignorée par Git. Les fichiers temporaires SQLite `-wal` et `-shm` peuvent être présents pendant l'exécution.

### Table `sessions`

Cette table contient la projection normalisée des sources.

| Colonne | Rôle |
| --- | --- |
| `id` | Identifiant normalisé unique. |
| `platform` | `codex` ou `opencode`. |
| `provider` | Fournisseur du modèle. |
| `agent` | Agent ayant produit la session. |
| `source_path` | Fichier ou identifiant source. |
| `project` | Projet associé. |
| `model` | Modèle utilisé. |
| `started_at` | Début de la ligne normalisée. |
| `ended_at` | Fin de la ligne normalisée. |
| `duration_seconds` | Durée estimée. |
| `input_tokens` | Tokens d'entrée. |
| `cached_input_tokens` | Tokens d'entrée servis par le cache. |
| `output_tokens` | Tokens de sortie. |
| `reasoning_tokens` | Tokens de raisonnement. |
| `total_tokens` | Total normalisé, écrit mais non lu par les agrégats (legacy conservé pour compatibilité). |
| `estimated_cost_usd` | Ancienne colonne conservée par compatibilité de schéma. |
| `reported_cost_usd` | Coût rapporté par la source lorsqu'il existe. |
| `updated_at` | Heure de mise à jour de la projection. |

### Table `model_pricing`

Cette table contient les prix saisis pour chaque couple plateforme/modèle.

| Colonne | Rôle |
| --- | --- |
| `platform` | Plateforme concernée. |
| `model` | Modèle concerné. |
| `input_usd_per_million` | Prix des tokens d'entrée. |
| `cached_input_usd_per_million` | Prix des tokens d'entrée cache. |
| `output_usd_per_million` | Prix des tokens de sortie. |
| `reasoning_usd_per_million` | Prix des tokens de raisonnement. |
| `provider` | Fournisseur du modèle. |
| `pricing_unit` | Unité, actuellement `per_1M_tokens`. |
| `updated_at` | Dernière modification. |

Des colonnes historiques existent également pour certains anciens formats de tarification.

### Table `limits_history`

Cette table conserve l'historique des quotas Codex :

- date de mesure ;
- plan ;
- pourcentage restant sur cinq heures ;
- pourcentage restant sur la semaine.

Un point est enregistré au maximum toutes les quinze minutes et les points de plus de trente jours sont supprimés.

### Table `app_settings`

Cette table conserve les réglages internes, notamment l'activation du traitement abonnement OpenAI/Codex.

Les valeurs sont stockées en texte et initialisées automatiquement à la création de la base.

### Sauvegarde

Une fois le serveur et l’application arrêtés, sauvegarder tout le dossier de données. Le chemin Windows est `%APPDATA%\ai-usage-monitor\data`. Une nouvelle collecte ne permet pas de retrouver les tarifs, les quotas et les relevés dont les fichiers ont disparu.

## 9. Interface utilisateur

L’interface partage une page HTML entre les versions web et Windows. Le module `public/dashboard.js` gère les formats, les préférences et l’historique. `public/app.js` gère les tableaux, les filtres et les agrégats. Les styles se trouvent dans `public/style.css`.

### Fenêtre et navigation

Sous Windows, le volet s’ouvre près de l’horloge. Le bouton de panneau ajoute un historique compact. La punaise réduit les informations à deux jauges au premier plan. L’analyse se répartit en quatre onglets, Quotas, Activité, Conversations et Réglages. Le navigateur commence directement sur Quotas.

Le menu de l’icône permet de changer de format ou de quitter. Une fermeture masque l’interface. Le serveur local reste disponible et la collecte des journaux est suspendue. La préférence de suivi en arrière-plan autorise les demandes de quota toutes les cinq minutes. Le démarrage automatique, le raccourci global, les notifications et le suivi en arrière-plan sont désactivés par défaut. Les préférences du tableau de bord Windows sont conservées dans le fichier `dashboard.json` du répertoire de configuration Tauri.

### Filtres

Codex est sélectionné à l’ouverture. Choisir OpenCode ou toutes les plateformes déclenche la lecture de la base OpenCode. Les sélecteurs donnent accès à l’agent, à la mesure (tokens totaux, hors cache ou estimation API) et à la période. Les périodes prédéfinies couvrent 1, 7, 14, 30, 90, 180 ou 365 jours. Une plage personnalisée peut couvrir jusqu’à 3 660 jours.

Le seuil initial est zéro. Les graphiques regroupent sous « Autres » les valeurs inférieures au seuil, exprimé en millions de tokens. Le filtre de projet correspond au nom de dossier affiché. Les sélections de projet et de modèle restent visibles jusqu’à leur suppression.

### Métriques principales

Le bandeau de métriques affiche :

- nombre de sessions sur la période (hors lignes sans tokens ni coût rapporté) ;
- total de tokens ;
- taux de prompt cache, séparé entre Codex et OpenCode ;
- modèle principal ;
- estimation API avec indication des tarifs manquants.

Les valeurs sont recalculées à partir de la réponse `/api/data` et du filtre de période courant.

### Prompt cache

Pour Codex, le taux est calculé comme :

```text
cached_input_tokens / input_tokens
```

Pour OpenCode, le taux est calculé comme :

```text
cached_input_tokens / (input_tokens + cached_input_tokens)
```

L'économie estimée utilise la différence entre le prix d'entrée normal et le prix d'entrée cache.

### Classements

Les boutons Modèles, Agents et Projets changent la liste affichée sous le graphique d’activité. La vue combinée propose Plateformes à la place des agents. Chaque ligne affiche un volume et sa part. Cliquer sur la ligne applique le filtre correspondant. Un second clic le retire. Les montants sous le seuil restent inclus dans « Autres ».

Les noms de projet suivent les métadonnées locales de Codex. L’application consulte en lecture seule les racines des projets, le dossier actuel de la session et, si nécessaire, son fil parent. Elle résout les jonctions Windows. Si le rapprochement échoue, elle conserve le chemin historique. Les mêmes libellés servent au classement, aux filtres et aux conversations. Les journaux d’origine restent intacts.

Les couleurs de modèles connus sont stables. Les nouveaux modèles reçoivent une couleur calculée à partir d'un hash stable afin d'éviter que les couleurs changent à chaque rendu.

### Répartition des tokens

Les trois catégories sont l’entrée hors cache, le cache et la sortie. Codex inclut déjà le raisonnement dans sa sortie. OpenCode le compte séparément. Le graphique additionne donc uniquement le raisonnement OpenCode à la sortie, avec le tarif associé.

Elle affiche une barre de proportion pour les tokens et une seconde barre pour le coût du mode sélectionné.

Les infobulles indiquent la valeur absolue et le pourcentage de chaque catégorie.

### Graphique temporel

Le graphique affiche les tokens ou le coût sur la période sélectionnée.

Granularités disponibles :

- jour ;
- semaine ;
- mois.

Les barres sont empilées par modèle. Chaque colonne active conserve sa valeur et sa date. Un défilement horizontal donne accès aux anciennes périodes. La légende, les pastilles au survol et les barres du classement utilisent les mêmes couleurs. Les infobulles affichent le détail des modèles, le total et l'estimation API lorsque les données existent.

Lorsque l'affichage est en tokens, l'estimation API est affichée au-dessus des barres. Lorsque l'affichage est en coût, le nombre de tokens est affiché au-dessus.

### Heatmap d'activité

La heatmap représente `7 x 24`, soit 168 cellules :

- lignes : lundi à dimanche ;
- colonnes : heures de `00 h` à `23 h` ;
- fuseau : Europe/Paris.

Elle affiche :

- tokens par cellule ;
- sessions par cellule ;
- total par jour ;
- total par heure ;
- total sur la période ;
- pic journalier et horaire.

Les seuils s’adaptent à la semaine ou au mois civil sélectionné. En vue mensuelle, les lundis du même mois sont cumulés sur une ligne, et ainsi de suite jusqu’au dimanche. Chaque session compte une fois par cellule horaire. Les totaux additionnent les tokens.

### Limites Codex

Le volet affiche le solde de chaque fenêtre et son échéance. Si une seule fenêtre est disponible, le volet la sélectionne automatiquement et réserve la deuxième ligne à la projection. Aucun quota absent ne vaut zéro. Les valeurs à 20 % ou moins sont signalées en ambre. Dans la vue complète, le forfait est indiqué lorsque le service le communique.

Les états possibles incluent notamment :

- connecté ;
- non connecté ;
- session expirée ;
- clé API sans quota ChatGPT applicable ;
- réseau inaccessible ;
- service indisponible ;
- limite de requêtes atteinte ;
- réponse sans fenêtres de quota.

En cas d'échec après un succès, les dernières valeurs connues peuvent être affichées comme anciennes avec leur âge.

### Historique des limites

Le panneau latéral et l’onglet Quotas présentent une fenêtre à la fois. L’historique complet accepte les 24 dernières heures, les 7 derniers jours ou les 30 derniers jours. Chaque barre conserve la dernière observation de son intervalle. Une zone hachurée correspond à une absence de données. Le graphique apparaît lorsque deux intervalles au moins ont une valeur. Les touches fléchées, Début et Fin permettent de le parcourir.

### Projection de consommation

La projection compare le rythme moyen observé au nombre de points de pourcentage encore disponibles par heure ou par jour jusqu’à la remise à zéro. Elle part du pourcentage renvoyé par Codex. La conversion des tokens en quota dépend du service et n’intervient pas dans ce calcul.

Le calcul exige une durée reconnue et une date de renouvellement valide. Au démarrage, il utilise le pourcentage consommé depuis le début de la fenêtre après au moins quinze minutes sur cinq heures ou deux heures sur une semaine. Il privilégie ensuite les relevés récents du même plan et de la même remise à zéro. Pour la fenêtre de cinq heures, la période observée couvre au maximum une heure, avec trente minutes au minimum. Pour la semaine, elle couvre au maximum une journée, avec six heures au minimum.

Pour une série récente d’au moins trois relevés, une régression linéaire tient compte des points intermédiaires. L’écart en points de pourcentage est la part du quota consommée moins la part du cycle écoulée. Un écart positif indique une consommation en avance sur le rythme régulier. Cet écart peut être connu avant de disposer de suffisamment de relevés pour estimer l’épuisement.

Une hausse du solde interrompt la série. Les réponses périmées, les fenêtres inconnues et les données insuffisantes ne produisent pas de date. Une projection reste indicative, notamment quand les horaires de travail varient.

### Conversations et sous-agents

Le panneau ouvert demande `/api/data?conversations=1` avec les filtres actifs. Les agrégats de chaque fil contiennent les modèles, les appels, les tokens et le coût estimé. Les parts sont calculées sur le total filtré de la conversation. La recherche par nom d’agent limite les lignes détaillées sans modifier ce dénominateur.

Les libellés proviennent de la table `threads` du fichier `state_N.sqlite` le plus récent sous `CODEX_HOME` ou `~/.codex`. La connexion est en lecture seule. Les titres automatiques identiques au premier message, multilignes ou dépassant 140 caractères sont écartés. Un index absent ou incompatible laisse les identifiants visibles.

La préférence d'affichage est conservée dans `localStorage` sous `usage-monitor-history`.

### Tarifs des modèles

La section repliable `Prix des modèles` permet de saisir, en USD par million de tokens :

- input ;
- cache ;
- output ;
- raisonnement pour OpenCode.

Les champs `cache_write` et `per_minute` restent disponibles dans l’API. Les sauvegardes sont transactionnelles. Une erreur sur une ligne invalide toute la sauvegarde.

Les nouveaux modèles Codex pris en charge sont initialisés aux tarifs Standard décrits dans le [README](README.md#calcul-des-coûts). Les prix existants sont conservés. Une ligne à zéro signale un tarif manquant, sauf pour un modèle portant le suffixe `-free`.

Les deltas Codex sans modèle prouvé (ni contexte de tour, ni modèle de session, ni modèle unique) sont attribués à `Modèle incertain`, une ligne filtrable exclue du top modèle.

### Sources

La section `Sources` affiche pour chaque plateforme :

- un indicateur de connexion ;
- le nom de la plateforme ;
- le nombre de sessions lorsqu'elle est connectée (hors lignes sans tokens ni coût rapporté) ;
- l'ancienneté de la dernière collecte réussie, y compris quand la source décroche et que les lignes conservées s'affichent.

OpenCode peut être non connecté sans empêcher l'affichage des données Codex.

### Thèmes

Trois choix sont disponibles :

- système ;
- clair ;
- sombre.

Le choix est enregistré dans `localStorage` sous `usage-monitor-theme`. Le thème système suit `prefers-color-scheme`.

### Responsive et accessibilité

Le design prévoit :

- une largeur maximale de 1360 pixels ;
- des marges de 24 pixels sur desktop et 16 pixels sur mobile ;
- des contrôles d'au moins 36 pixels de hauteur ;
- un focus clavier visible ;
- des libellés et valeurs en complément des couleurs ;
- une réduction des transitions avec `prefers-reduced-motion`.

## 10. Actualisation des données

### Chargement simple

Un chargement simple appelle :

```text
GET /api/data
```

Il relit la base locale avec les filtres actifs, mais ne relance pas les collecteurs.

### Actualisation complète

Une actualisation complète démarre en arrière-plan avec :

```text
POST /api/refresh
```

Puis elle recharge `/api/data`.

`/api/refresh` exécute :

```text
collectCodexAsync(db)
collectOpenCodeAsync(db)
```

Les collecteurs renvoient leurs lignes normalisées au serveur. La route `GET /api/refresh/status` permet de suivre le traitement. Le premier affichage utilise le cache local. La vue Codex appelle `POST /api/refresh?platform=codex` et laisse OpenCode au repos. Sans ce paramètre, les deux plateformes et les skills OpenCode sont actualisés.

### Actualisation automatique

Un onglet visible demande une actualisation chaque minute et au retour au premier plan. La lecture des données en cache reste disponible pendant la collecte.

### Limites Codex et cache réseau

Les quotas Codex disposent d'un cache côté collecteur de cinq minutes après une réussite. Un échec réseau est conservé au maximum trente secondes, et une requête forcée peut ignorer le cache.

Le frontend ne demande réellement de nouvelles limites qu'au maximum toutes les soixante secondes, sauf lors d'une demande forcée.

Le solde ADtention dispose d'un cache de quinze secondes.

## 11. API HTTP

Toutes les routes sont locales et renvoient du JSON pour les endpoints API.

### `POST /api/refresh`

Lance les collecteurs Codex et OpenCode en arrière-plan. La route répond immédiatement avec un statut `202`.

### `GET /api/refresh/status`

Retourne l'état de la collecte en cours et son dernier résultat.

Réponse indicative :

```json
{
  "running": false,
  "error": null,
  "result": {
    "codex": {
      "platform": "codex",
      "imported": 12,
      "sourceSessions": 8,
      "source": ".../.codex/sessions"
    },
    "opencode": {
      "platform": "opencode",
      "status": "connected",
      "imported": 4,
      "sourceSessions": 3,
      "source": ".../opencode.db"
    }
  }
}
```

### `GET /api/data`

Retourne le dashboard filtré.

Paramètres pris en charge :

| Paramètre | Rôle |
| --- | --- |
| `period` | Nombre de jours si aucune date de début n'est fournie. |
| `from` | Date minimale. |
| `to` | Date maximale. |
| `platform` | Filtre exact de plateforme. |
| `agent` | Filtre exact d'agent. |
| `model` | Filtre exact de modèle. |
| `project` | Filtre partiel de projet avec `LIKE`. |

La réponse contient notamment :

- `summary` ;
- `daily` ;
- `activity` ;
- `models` ;
- `platforms` ;
- `projects` ;
- `options` ;
- `pricing` ;
- `range` ;
- `sources` ;
- `activityVersion`.

### `GET /api/limits`

Récupère les quotas Codex auprès du backend ChatGPT avec le token lu dans `~/.codex/auth.json`.

Le token n'est pas écrit dans les logs par l'application.

La réponse normalisée ressemble à :

```json
{
  "status": "connected",
  "plan": "plus",
  "primary": {
    "remaining": 75,
    "resetsAt": "2026-05-22T14:16:34.000Z"
  },
  "secondary": {
    "remaining": 82,
    "resetsAt": "2026-05-26T20:20:37.000Z"
  },
  "fetchedAt": "2026-09-20T12:00:00.000Z"
}
```

### `GET /api/limits/history`

Retourne l'historique des limites.

Paramètre :

- `days`, limité entre 1 et 30, avec une valeur par défaut de 7.

Réponse :

```json
{
  "points": [
    {
      "t": "2026-09-20T10:00:00.000Z",
      "p": 80,
      "s": 65
    }
  ]
}
```

### `POST /api/pricing`

Enregistre les prix des modèles.

Corps attendu :

```json
{
  "pricing": [
    {
      "platform": "codex",
      "model": "gpt-5.6-codex",
      "input": "1.25",
      "cached": "0.125",
      "output": "5",
      "reasoning": "5",
      "cache_write": "0",
      "per_minute": "0"
    }
  ]
}
```

Les valeurs doivent être numériques et supérieures ou égales à zéro. L'enregistrement met à jour les lignes Codex et OpenCode du modèle afin que le même modèle conserve une tarification cohérente dans l'interface.

### `GET /api/adtention/balance`

Récupère le solde ADtention à partir de l'identifiant local présent dans le fichier OpenCode KV :

```text
~/.local/state/opencode/kv.json
```

L'API appelée est :

```text
https://api.adtention.ai/v1/balance?publisher_id=...
```

En cas d'échec, le dashboard peut afficher une ancienne valeur locale `adtention:balance` lorsqu'elle existe.

### `GET /api/version`

Retourne :

- un timestamp basé sur les fichiers frontend ;
- le commit Git local ;
- la version de la structure heatmap.

Cette route permet au navigateur de détecter qu'une nouvelle version frontend est disponible.

### `GET /api/update`

Il n'existe pas de mise à jour GET. La mise à jour utilise :

```text
POST /api/update
```

Le serveur exécute localement :

```text
git pull --ff-only
```

L'action est volontairement fast-forward only : elle n'écrase pas un historique local avec un merge automatique.

### Gestion des erreurs

Les exceptions serveur sont renvoyées en JSON avec HTTP `400` :

```json
{
  "error": "message d'erreur"
}
```

## 12. Calculs de coûts

### Estimation API

La formule dépend de la plateforme, car Codex compte les tokens cache dans `input_tokens` alors qu'OpenCode les compte à part :

```text
Codex : ((input_tokens - cached_input_tokens) * prix_input
  + cached_input_tokens * prix_cache
  + output_tokens * prix_output) / 1 000 000
(le raisonnement Codex est inclus dans output_tokens : tarif sortie appliqué, jamais ajouté)
OpenCode : (input_tokens * prix_input
  + cached_input_tokens * prix_cache
  + output_tokens * prix_output
  + reasoning_tokens * prix_reasoning) / 1 000 000
```

Les prix sont stockés en USD par million de tokens. Le total tokens suit la même logique : côté Codex le cache est exclu du total car déjà contenu dans l'entrée.

Pour GPT-6.3 Astra et GPT-6.2 Sol via OpenAI dans Codex, les appels dépassant 272 000 tokens d’entrée sont regroupés séparément (`long_context`). La majoration double les prix d’entrée et de lecture du cache et multiplie le prix de sortie par 1,5. Les valeurs sont des estimations Standard.

### Coût payé

Lorsque le réglage d'abonnement est actif :

- les sessions Codex avec fournisseur OpenAI ou sans fournisseur renseigné sont considérées comme couvertes ;
- les sessions OpenCode portant un modèle OpenAI reconnu avec fournisseur OpenAI sont considérées comme couvertes ;
- les autres sessions utilisent l'estimation tarifaire.

Le champ `paid_cost` de l’API modélise cette hypothèse. Il ne permet pas de connaître une facture réelle.

### Économie du cache

L'économie de cache est estimée avec :

```text
cached_input_tokens * (prix_input - prix_cache) / 1 000 000
```

Ce calcul dépend des prix saisis et ne constitue pas une facture officielle.

### Coût rapporté par OpenCode

OpenCode peut fournir un coût rapporté dans sa base source. Il est conservé dans `reported_cost_usd` lors de l'import, ventilé au prorata des tokens entre les segments jour/modèle. Le coût affiché utilise ce reporté quand il est non nul (0 et NULL valent pas d'info), sinon l'estimation tarifaire locale. Les ventilations par type de token suivent la même priorité au prorata de l'estimation.

## 13. Limites, sécurité et confidentialité

### Ce qui reste local

Les éléments suivants restent sur la machine :

- fichiers de sessions Codex ;
- base OpenCode lue localement ;
- SQLite du dashboard ;
- prix saisis ;
- historique des quotas ;
- préférences de thème et d'historique.

### Requêtes externes

L'application contacte des services externes uniquement pour les fonctions qui le nécessitent :

- backend ChatGPT pour les limites Codex ;
- API ADtention pour le solde ;
- API GitHub pour détecter un commit plus récent ;
- GitHub via `git pull` lorsque l'utilisateur clique sur la mise à jour.

### Token Codex

Le token est lu depuis le fichier d'authentification local et placé dans l'en-tête de la requête OpenAI. Il n'est pas affiché dans l'interface et n'est pas écrit dans les logs applicatifs.

### Limites de sécurité

- le serveur n'a pas de système d'authentification ;
- le serveur vérifie l’hôte local et la concordance de l’origine HTTP lorsqu’elle est fournie ;
- les corps JSON sont limités à 1 Mio ;

- l'endpoint de mise à jour peut exécuter `git pull` dans le répertoire du projet ;
- si le serveur est modifié pour écouter sur une adresse réseau, une authentification devra être ajoutée avant toute exposition.

## 14. Tests

Les tests utilisent `node:test` et `node:assert/strict`. Aucun framework de test externe n'est requis.

Commande :

```powershell
npm test
```

### Couverture actuelle

Les tests couvrent notamment :

- migration d'une ancienne table `sessions` ;
- import Codex ;
- normalisation des sessions ;
- coûts rapportés et coûts calculés ;
- import OpenCode ;
- cache OpenCode ;
- reconstruction de la projection OpenCode ;
- absence de base OpenCode ;
- normalisation des limites Codex ;
- erreurs réseau, authentification, service et rate limit ;
- cache des quotas ;
- historique limité et purge à trente jours ;
- reprises Codex avec compteurs cumulés ;
- découpage entre jours Europe/Paris ;
- override de projet ;
- ajout automatique des modèles aux tarifs ;
- démarrage du serveur avant la fin de la collecte ;
- présence des 168 cellules de heatmap.

### Contrôles de régression

Les tests couvrent notamment les reprises, les sous-agents, les archives, le cache après réouverture, les tarifs Standard, les migrations, les changements d’heure à Paris et la sauvegarde transactionnelle des prix.

### Ce qui n'est pas couvert automatiquement

- rendu visuel navigateur complet ;
- responsive réel sur plusieurs tailles d'écran ;
- endpoint update par tests dédiés ;
- endpoint ADtention réel ;
- tests end-to-end du bouton d'actualisation ;
- tests du navigateur pour les thèmes et les interactions des donuts.

## 15. Dépannage

### Node.js trop ancien

Symptôme : le serveur ne démarre pas ou `node:sqlite` est indisponible.

Solution : installer Node.js `22.13` ou plus récent.

```powershell
node --version
```

### Le navigateur ne s'ouvre pas

Lancer :

```powershell
npm start
```

Puis ouvrir manuellement l'URL `http://127.0.0.1:PORT` affichée dans la console.

### Aucune donnée Codex

Vérifier que le dossier existe :

```text
~/.codex/sessions
~/.codex/archived_sessions
```

Puis lancer :

```powershell
npm run collect
```

Les fichiers JSONL sans activité utile peuvent ne rien produire.

### OpenCode non connecté

Vérifier le fichier :

```text
~/.local/share/opencode/opencode.db
```

L'absence de ce fichier n'est pas bloquante pour Codex.

### Limites Codex indisponibles

Les causes possibles sont :

- absence de `~/.codex/auth.json` ;
- session ChatGPT expirée ;
- réseau inaccessible ;
- réponse OpenAI sans fenêtres ;
- limite de requêtes atteinte.

Relancer Codex peut renouveler la session locale.

### Les coûts sont à zéro

Ouvrir `Prix des modèles` et saisir les tarifs input, cache, output et reasoning (hors Codex, raisonnement inclus dans la sortie) pour les modèles utilisés.

Les tarifs sont conservés dans SQLite. Ils n'ont pas besoin d'être saisis à chaque démarrage.

### Repartir d'une base vide

Pour tester une base vide sans effacer l’historique, utiliser un dossier temporaire pour `AI_USAGE_DATA_DIR` et `AI_USAGE_LEGACY_DATA_DIR`.

### L'interface semble ancienne après une mise à jour

Le serveur envoie `Cache-Control: no-store` et l'interface surveille la version des assets. Si nécessaire, effectuer un rechargement forcé du navigateur.

## 16. Limites fonctionnelles connues

### Détail des sessions

Le tableau présente les conversations par pages de dix et applique une pagination indépendante aux agents. Les appels antérieurs à la migration sans journal disponible ne peuvent pas être reconstitués. Le temps actif est une estimation qui peut inclure des pauses.

### Schéma OpenCode externe

Le collecteur dépend de la structure de la base OpenCode. Si OpenCode change ses tables ou ses colonnes, l'import peut basculer vers `not_connected` ou vers une agrégation de repli.

### JSONL Codex malformé

Les lignes invalides sont ignorées silencieusement. Le reste du fichier peut donc être importé sans signaler chaque ligne corrompue dans l'interface.

### Prix manquants

Une ligne sans prix connu peut être complétée dans les tarifs. Les catégories facturées séparément sans compteur local, comme les écritures de cache, restent hors estimation.

### Données locales non synchronisées

La base `data/usage.sqlite` est ignorée par Git. Les données de consommation et les prix ne sont donc pas poussés vers GitHub et ne sont pas synchronisés entre plusieurs machines.

## 17. Version 0.1.15

La version 0.1.15 élimine les doubles comptes à la reprise d’une conversation. La première collecte reconstruit l’index des journaux. Les versions Windows sont publiées par GitHub Actions à chaque nouveau tag stable après validation et compilation.

La version 0.1.14 importe les archives Codex Zstandard et distingue les tokens hors cache des lectures en cache. La version 0.1.13 a introduit le détail par conversation et sous-agent ainsi que la projection des quotas.

## 18. Guide d'utilisation courant

### Voir l'usage des sept derniers jours

1. démarrer l'application ;
2. laisser `Tokens` sélectionné ;
3. laisser `7 derniers jours` sélectionné ;
4. lire les métriques principales ;
5. consulter les donuts et le graphique.

### Chercher le coût théorique

1. Choisir « Coût API estimé ».
2. Vérifier les prix dans « Prix des modèles ».
3. Examiner les répartitions et les sessions les plus consommatrices.

### Regrouper les petits modèles

Dans le champ de seuil, saisir par exemple :

10
```

Les éléments sous le seuil sont regroupés dans « Autres ».

### Explorer un modèle ou un projet

Cliquer sur son élément dans la légende d'un donut. Le dashboard applique alors le filtre correspondant et recalcule toutes les zones dépendantes.

### Examiner les quotas

Lire les fenêtres renvoyées pour le compte et la projection sous chaque barre. Pour consulter les relevés précédents, cliquer sur `Afficher le graphique`.

### Actualiser immédiatement

Cliquer sur `Actualiser`. L'application relance les collecteurs, recharge les métriques et rafraîchit aussi les quotas forcés.

## 19. Principes de maintenance

Pour préserver le comportement du projet :

- conserver Node.js `>=22.13` ;
- garder les sources externes en lecture seule ;
- ne pas versionner `data/usage.sqlite` ;
- tester les transformations de tokens avant les changements de collecteur ;
- respecter le fuseau Europe/Paris utilisé par les graphiques ;
- conserver la séparation entre collecte, serveur API et rendu frontend ;
- exécuter `npm test` avant une livraison ;
- ne pas exposer le serveur sur le réseau sans ajouter une authentification.

## 20. Fichiers de référence

| Fichier | Responsabilité |
| --- | --- |
| `README.md` | Démarrage rapide et dépannage court. |
| `PRODUCT.md` | Objectif produit, utilisateurs et principes. |
| `DESIGN.md` | Palette, typographie, layout, composants et motion. |
| `src/collector.js` | Collecteurs, normalisation, SQLite et quotas. |
| `src/server.js` | Serveur, API, requêtes et coûts. |
| `src/cli.js` | Collecte Codex hors interface. |
| `public/index.html` | Structure de l'interface. |
| `public/app.js` | Fonctionnement frontend et rendu. |
| `public/style.css` | Design, responsive, thèmes et accessibilité. |
| `test/collector.test.js` | Tests du stockage et des collecteurs. |
| `test/server-start.test.js` | Test de démarrage serveur et heatmap. |
| `start.bat` | Lancement Windows. |
| `start.sh` | Lancement macOS/Linux. |

## Conclusion

Token Dashboard est un outil local de lecture et d'explication de la consommation IA. Son architecture reste volontairement simple : des fichiers source locaux, une projection SQLite, un serveur HTTP Node natif et une page frontend sans dépendances.

La valeur principale du projet vient de la normalisation des données hétérogènes Codex/OpenCode, du découpage temporel cohérent Europe/Paris, des calculs de coût configurables et de la visibilité immédiate sur les quotas et les concentrations d'usage.
