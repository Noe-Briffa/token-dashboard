# Token Dashboard

Token Dashboard suit localement la consommation de Codex et d’OpenCode. Sous Windows, le volet initial affiche les quotas Codex. L’onglet Activité couvre les sept derniers jours par défaut. Le filtre de plateforme permet aussi de consulter OpenCode ou les deux sources ensemble. Le serveur Node.js écoute sur `127.0.0.1` et stocke les agrégats dans SQLite.

## Installer sous Windows 64 bits

[Télécharger Token Dashboard pour Windows](https://github.com/Noe-Briffa/token-dashboard/releases/latest/download/Token-Dashboard-Windows-x64.exe) · [Notes de version et somme SHA-256](https://github.com/Noe-Briffa/token-dashboard/releases/latest)

Lance l’installateur Tauri. Node.js est inclus. L’installateur n’est pas signé. Ouvre Activité et laisse la première collecte des archives se terminer avant de comparer les périodes.

## Démarrer depuis le code source

Prérequis : Node.js 22 LTS (22.13 minimum) ou 24 LTS et versions ultérieures (`node --version`) et Git.

```powershell
git clone https://github.com/Noe-Briffa/token-dashboard.git
cd token-dashboard
```

Sous Windows, double-clique sur `start.bat`. Sous macOS ou Linux, lance `./start.sh`. Le navigateur s'ouvre sur l'adresse locale du dashboard.

Tu peux aussi démarrer le serveur depuis un terminal :

```powershell
# ouvre le navigateur automatiquement
npm run start:open

# démarre le serveur sans ouvrir le navigateur
npm start

# utilise un port fixe
$env:PORT=4318; npm start
```

## Application Windows

Pour développer ou compiler l’application, installe les dépendances avec `npm ci`. La version Tauri ouvre le dashboard dans WebView2 et ajoute une icône dans la zone de notification.

```powershell
npm run tauri:dev
```

Un clic gauche sur les trois barres bleues près de l’heure ouvre le volet des quotas. Pour le masquer, appuie sur Échap ou clique à l’extérieur. Le clic droit donne accès aux cinq formats et à la commande Quitter.

- **Volet compact**. Consulte les fenêtres de quota communiquées par Codex et leurs échéances. Lorsqu’une seule fenêtre est disponible, le volet affiche aussi la projection.
- **Panneau latéral**. Le bouton de panneau ajoute un graphique. Sélectionne « 5 h » ou « 7 j » pour changer de série.
- **Mini-widget**. La punaise garde les jauges disponibles au premier plan. Déplace la fenêtre par son en-tête. Clique sur une jauge pour en voir le détail.
- **Bandeau sur chaque écran**. Choisis « Afficher dans la barre des tâches » pour voir le quota, la projection et la recharge sur chaque barre des tâches Windows. Le bandeau se place entre la météo et Démarrer si la place suffit, sinon au-dessus. Il reste visible quand tu agrandis une fenêtre et se masque uniquement sur l’écran où le plein écran recouvre la barre des tâches. Clique dessus pour ouvrir le panneau latéral. La croix masque tous les bandeaux.
- **Analyse**. « Voir l’historique » ouvre les quotas sur 24 heures, 7, 30, 90 ou 180 jours, ou 12 mois. Les barres hachurées indiquent des périodes sans mesure. Les onglets Activité, Conversations et Réglages donnent accès aux données et aux préférences.

Dans Réglages, tu peux choisir le thème, la couleur (bleu, orange ou violet), le format au lancement, le démarrage discret avec Windows et un raccourci global. Les notifications de seuil et de risque d’épuisement sont facultatives. Pour recevoir les alertes quand la fenêtre est masquée, active aussi le suivi en arrière-plan.

Depuis la 0.4.3, le bandeau Windows utilise Win32. Le mode bandeau seul démarre sans WebView2. Ouvrir le volet, le mini-widget ou l’analyse charge WebView2 à la demande. Dix secondes après le masquage de la fenêtre, l’application la libère si aucun tarif modifié ne reste à enregistrer et si la collecte et les mises à jour sont terminées.

Le serveur local reste en mémoire. La collecte des statistiques de tokens est suspendue hors des onglets d’analyse de l’activité. Quand le bandeau ou le suivi est actif, le serveur partage les relevés de quota entre les écrans. Utilise Quitter pour arrêter l’application et le serveur.

### Historique du solde

Depuis la 0.5.3, **Cycles précédents** estime le quota inutilisé à partir du dernier solde observé avant chaque recharge. La moyenne retient les cycles dont l’historique local couvre l’intervalle sans activité Codex détectée, même après plus de six heures. Chaque exclusion est expliquée. Une utilisation depuis un autre appareil peut échapper à ce calcul.

Au premier relevé connecté, un processus temporaire parcourt les journaux Codex locaux et leurs archives Zstandard, des plus récents aux plus anciens. Cette première lecture peut prendre plusieurs minutes. Les synchronisations suivantes ignorent les fichiers inchangés et reprennent les journaux en cours au dernier saut de ligne traité. Elles se déclenchent lors des nouveaux relevés connectés, au plus une fois toutes les cinq minutes.

Le graphique utilise le dernier solde observé par intervalle pour le forfait sélectionné. Les journaux fournissent un relevé par tranche de cinq minutes et par type de forfait, conservé pendant un an. Les relevés directs et les prévisions enregistrées restent dans leur table d’origine. Un point au-dessus d’une barre signale une hausse du solde accompagnée d’une nouvelle échéance. Les hachures indiquent une absence de données. Deux comptes de même type utilisant le même dossier Codex ne sont pas distinguables dans ces journaux.

Lorsque Codex fournit des bilans de consommation sur sept jours, ils figurent séparément dans **Cycles précédents**. Cette source expérimentale est interrogée au plus une fois par heure pour un même forfait. Elle peut être absente, approximative ou incomplète. Les bilans ne créent aucun relevé dans le graphique.

Pour générer l'installateur :

```powershell
npm run tauri:build
```

Le fichier `.exe` apparaît dans `src-tauri/target/release/bundle/`. La version web et la version Tauri utilisent la même base Windows, située dans `%APPDATA%\ai-usage-monitor\data\usage.sqlite`. Les tarifs et l'historique des limites y sont conservés.

Le serveur classique utilise le serveur HTTP et SQLite intégrés à Node. Tauri lance ce même serveur dans un processus Node, puis l'affiche dans WebView2. Le script `npm run desktop` reste disponible pour l'ancienne version Electron.

### Mettre à jour l'application installée

L’application vérifie les mises à jour au chargement de l’interface WebView2, puis toutes les six heures tant qu’elle reste chargée. Réglages permet une vérification manuelle et propose l’installation automatique au démarrage discret de Windows, même sans ouvrir le tableau de bord. Cette option est désactivée par défaut.

Pour une installation manuelle, nécessaire depuis la version 0.2.3, suis ces étapes.

1. Ferme l'application.
2. Télécharge le dernier installateur `.exe` depuis [GitHub Releases](https://github.com/Noe-Briffa/token-dashboard/releases/latest).
3. Lance l'installateur dans le même dossier.
4. Rouvre l'application.

L'installateur remplace les fichiers de l'application. Les sessions, les tarifs et l'historique restent dans `%APPDATA%\ai-usage-monitor\data\usage.sqlite`.

### Publier une version

Le secret Actions `TOKEN_DASHBOARD_SIGNING_KEY` doit correspondre à la clé publique Tauri. Conserve une sauvegarde privée hors du dépôt. La publication génère `latest.json` avec la signature de l’installateur Windows x64 liée à la version. La signature de mise à jour ne remplace pas Authenticode.

Sur `main` à jour, enregistre les changements dans Git. Pour rédiger des notes personnalisées, ajoute `docs/releases/vX.Y.Z.md` à ce commit. Si ce fichier est absent, GitHub génère les notes.

Depuis un répertoire de travail propre, lance ces commandes PowerShell pour une nouvelle version corrective.

```powershell
npm version patch
if ($LASTEXITCODE -ne 0) { throw "Échec de la préparation de la version" }
$tag = "v" + (Get-Content package.json -Raw | ConvertFrom-Json).version
git push --atomic origin main "refs/tags/$tag"
```

`npm version patch` synchronise les cinq fichiers de version et crée le commit et le tag. Utilise `minor` ou `major` pour changer de série. Le tag stable `vX.Y.Z` déclenche le [workflow de publication](https://github.com/Noe-Briffa/token-dashboard/actions/workflows/release.yml). Il vérifie les versions, exécute les tests et compile Tauri sous Windows. Une fois la compilation réussie, il publie l’installateur et sa somme SHA-256. Un simple push de branche ne publie rien.

Si un tag existe déjà sans release, ouvre **Actions**, puis **Publication Windows** et **Run workflow**. Laisse la branche `main` sélectionnée et saisis le tag à publier. La compilation utilise le code du tag et ne remplace aucune release existante.

## Lire le dashboard

La vue **Aujourd’hui** réunit le budget de quota d’ici minuit, la projection, la recharge et l’activité de toutes les sources. Clique sur le bandeau pour consulter l’historique dans le panneau latéral. Dans Réglages, choisis un écran ou tous les écrans, le format minimaliste et, si souhaité, le prix mensuel en dollars pour comparer les coûts dans Activité. Dans Conversations, trie par coût API pour retrouver les échanges les plus coûteux.

Consulte [l’audit initial](docs/audit-0.3.0.md) et [les règles de prévision de la version 0.4.0](docs/releases/v0.4.0.md) pour les seuils de confiance et les limites des estimations.

- La période principale couvre aujourd’hui, 7, 14, 30, 90, 180 ou 365 jours, ou un intervalle personnalisé. Les jours sont calculés dans le fuseau `Europe/Paris`.
- « Conversations et sous-agents » donne accès à toutes les conversations de la période. Recherche un titre, un projet, un identifiant ou un surnom. Déplie la ligne pour comparer les appels, les modèles, les tokens, leur part et le coût API estimé de chaque agent. Le total inclut déjà les sous-agents. La recherche locale conserve le total de la conversation, alors que les filtres généraux recalculent les totaux.
- Les classements permettent de filtrer par modèle, projet ou agent. Dans Activité, la mesure « Hors cache » retire les lectures en cache du graphique et du classement. Les coûts API restent calculés sur la consommation complète. La valeur initiale du seuil est zéro. Les éléments sous le seuil restent inclus dans « Autres ».
- La carte d’activité propose une semaine ou un mois civil. Le mois cumule les mêmes jours de la semaine dans la grille horaire. Le tableau des agents permet de comparer le temps actif et les appels sur sept jours. Le temps actif est une estimation fondée sur les intervalles entre relevés. Seuls les appels explicites aux skills OpenCode sont disponibles.
- Les limites Codex affichent les fenêtres disponibles. Le cache expire après cinq minutes au maximum ou à la recharge. Le bouton « Actualiser » force une nouvelle demande. Les relevés restent sur la machine pendant douze mois glissants. Les anciennes périodes déjà supprimées restent vides.
- Le graphique conserve les prix au-dessus de toutes les colonnes actives. Fais-le défiler horizontalement pour lire les périodes plus anciennes. Les pastilles des infobulles reprennent les couleurs de la légende.
- Un écart de 10 % du quota d’avance signifie que tu as déjà consommé 40 % du quota alors que 30 % du cycle se sont écoulés, par exemple. Le segment rouge mesure la consommation excédentaire, le vert la réserve supplémentaire.
- La projection compare le rythme mesuré au rythme permettant de tenir jusqu’au renouvellement. Depuis la 0.5.0, les relevés de quota indiquent combien tu consommes et l’activité Codex locale aide à prévoir à quelles heures. La projection distingue semaine et week-end, en heure de Paris. Déplie « Confiance » pour voir les heures creuses repérées. Une activité réduite reste possible à ces heures.
- Le profil utilise les 42 derniers jours, hors journée en cours. Chaque heure active compte une fois, même avec plusieurs sous-agents. Il faut au moins sept jours actifs, 24 heures distinctes et une activité récente dans les sept derniers jours. Sinon, la projection repose sur les seuls relevés de quota. Sur la fenêtre courte, le rythme mesuré reste prioritaire pendant les 30 premières minutes.
- La vue Quotas compare le solde prévu la veille au solde observé. Les alertes de pic sont facultatives. Pour les recevoir fenêtre masquée, active aussi le suivi en arrière-plan.
- Quand le panneau des conversations est ouvert, le serveur lit les titres et les surnoms disponibles dans la base locale Codex en lecture seule. Les libellés restent hors de la base du dashboard. En leur absence, l’identifiant permet de retrouver la conversation.

## Calcul des coûts

Le montant affiché est une estimation au tarif API, indépendante de la facture d’abonnement. Pour Codex, les entrées incluent le cache et les sorties incluent le raisonnement. Chaque token ne contribue qu’une fois au total.

Le collecteur initialise les nouvelles lignes Codex suivantes au tarif Standard OpenAI vérifié le 26 décembre 2026. Les valeurs sont en USD par million de tokens. Les tarifs déjà enregistrés restent prioritaires.

| Modèle | Entrée hors cache | Cache lu | Sortie |
| --- | ---: | ---: | ---: |
| [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | 8 | 0,40 | 40 |
| [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) | 2 | 0,10 | 10 |

Pour ces deux modèles, une requête qui dépasse 272 000 tokens d’entrée multiplie par deux les prix d’entrée et de lecture du cache, et par 1,5 le prix de sortie. Le calcul se fait avant le regroupement horaire. Les écritures de cache, les modes accélérés et les autres variantes de facturation ne sont pas déduits des journaux. Une estimation partielle signale les tokens sans tarif. La section « Prix des modèles » permet de compléter ou modifier les prix.

## Sources et conservation

Codex lit les journaux `.jsonl` et les archives Zstandard `.jsonl.zst` dans les dossiers `sessions` et `archived_sessions` sous `CODEX_HOME` ou, par défaut, `~/.codex`. Pour les archives, utiliser Node.js 24 ou une version qui expose `zlib.createZstdDecompress`. L’application Windows embarque le moteur compatible. La première lecture peut durer environ une minute sur un gros historique. L’application demande une actualisation chaque minute lorsque l’onglet est visible. Après la première collecte, elle réutilise les fichiers inchangés, y compris au redémarrage. La commande `npm run collect` reconstruit uniquement les données Codex sans lancer l’interface.

La carte « Tokens totaux » inclut chaque lecture du contexte mis en cache. Le volume hors cache correspond aux entrées non mises en cache et aux sorties. Les deux valeurs sont des mesures de volume et ne permettent pas de déduire le quota d’abonnement.

Les versions antérieures à 0.1.12 ne comptaient pas les appels Codex. Si un fichier a disparu avant la mise à jour, les anciens agrégats disponibles sont conservés et signalés dans le récapitulatif. Leur nombre d’appels et les éventuelles majorations de contexte restent inconnus. Le retour du fichier remplace ses anciennes lignes.

OpenCode utilise `~/.local/share/opencode/opencode.db`. Sa lecture démarre à la sélection d’OpenCode ou de toutes les plateformes. Une erreur de lecture préserve les derniers résultats.

Sous Windows, la base partagée par les versions web et Tauri est `%APPDATA%\ai-usage-monitor\data\usage.sqlite`. Ailleurs, le serveur web utilise `data/usage.sqlite`. La variable `AI_USAGE_DATA_DIR` permet d’isoler une base de test. Avant toute réinitialisation, ferme l’application et sauvegarde le dossier de données. Les tarifs, les quotas et les relevés sans fichier source ne sont pas récupérables par simple réimport.

## Connexions externes

Les journaux de conversation restent locaux. Pour les quotas, le serveur utilise les identifiants de `auth.json` auprès de ChatGPT. Le solde ADtention est demandé si OpenCode est affiché et qu’un identifiant local existe. La version Tauri et la branche Git principale consultent GitHub pour les mises à jour. L’installation automatique est facultative sous Windows.

## Dépannage

Si Node est trop ancien, mets-le à jour vers une version LTS récente, par exemple Node.js 24. Les fonctions SQL personnalisées demandent Node.js 22.13 ou une version compatible.

Si le navigateur ne s'ouvre pas, recopie dans ton navigateur l'adresse `http://127.0.0.1:...` affichée dans la console.

Si aucune session n'apparaît, vérifie le dossier `sessions` sous `CODEX_HOME` ou `~/.codex`. Les imports sont idempotents et peuvent être relancés sans créer de doublons.

## Tests

```powershell
npm test
```
