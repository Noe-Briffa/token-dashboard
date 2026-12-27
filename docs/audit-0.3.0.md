# Audit de Token Dashboard

Revue du 27 décembre 2026. Base de départ 0.2.3, commit `1ff1624`. La revue couvre la collecte Codex et OpenCode, stockage et migrations, coûts, API locale, interface, intégration Windows, client Electron et chaîne de publication.

## Constats et corrections

| Priorité | Constat sur la version de départ | Traitement dans la 0.3.0 |
| --- | --- | --- |
| Haute | Les fenêtres pouvaient demander le même quota simultanément avant le remplissage du cache. | Une seule requête en cours et une projection partagée par relevé. |
| Haute | La fenêtre masquée et les bandeaux sollicitaient des ressources inutiles. | Historique chargé selon la vue, bandeaux cadencés à cinq minutes, recherche de version dans la fenêtre principale uniquement. |
| Haute | Une fenêtre WebView était conservée par écran, même après déconnexion. | Réutilisation du premier bandeau pour l’écran choisi. Destruction des fenêtres en surplus. Contrôle de visibilité toutes les 500 ms et maintien des événements de premier plan. |
| Haute | L’API vérifiait déjà l’origine et le bouclage, mais acceptait un autre port local et des méthodes inattendues. | Port du socket imposé, métadonnées de navigation contrôlées, réponses limitées à la même origine, erreurs système réduites. La commande Git exige une origine et un en-tête dédié, uniquement sur main hors Tauri. |
| Haute | Le bouton de mise à jour dépendait d’un clone Git. | Mise à jour Tauri via la dernière release stable, contrôle du chemin GitHub, de la signature et de la version signée. Installation automatique facultative au démarrage discret avec Windows. |
| Moyenne | Un chemin personnel déterminait la catégorie Général. | Règle commune aux profils Windows pour le dossier utilisateur et Documents/Opencode. |
| Moyenne | Le rythme linéaire donnait la même importance aux heures actives et inactives. | Budget, profil horaire par type de jour, historique par échéance, indice de confiance et filtrage des alertes. |

## Intégrité des mesures

Contrôles locaux en lecture seule sur SQLite. La vérification rapide est passée. Les identifiants et chemins sources sont uniques. Le regroupement des lignes positives par modèle, début, fin et compteurs de tokens ne révèle aucun doublon exact. Aucune suppression. Cette méthode ne repère pas toutes les reprises partielles entre deux historiques décalés. Les tests de collecte couvrent aussi les reprises de conversations, les archives et les périodes imbriquées.

Quelques totaux bruts Codex diffèrent de la somme des entrées et sorties. Le calcul du tableau conserve la somme des composantes. Le cache Codex est inclus dans les entrées et le raisonnement dans les sorties. OpenCode utilise des compteurs distincts. La part des sous-agents est déjà comprise dans la conversation parente.

## Lecture des estimations

- Le budget indique le quota hebdomadaire encore utilisable entre le relevé et minuit à Paris, plafonné par la prochaine recharge. La consommation observée du jour part du premier relevé disponible du cycle courant.
- Le profil distingue les heures de semaine et de week-end. Il ignore les intervalles supérieurs à une heure et les changements de cycle. Il s’active après sept dates et 36 heures observées avec consommation. Il ne déduit aucune durée de sommeil personnelle.
- La confiance qualifie la quantité et la densité des mesures. Ce n’est pas une probabilité statistique. Les alertes prédictives écartent les estimations faibles et les écarts inférieurs à une heure sur le cycle hebdomadaire ou cinq minutes sur le cycle court.
- Un cycle passé affiche le dernier solde réellement observé et la date du relevé. L’historique disponible reste limité à trente jours.
- L’activité compare des périodes consécutives de même durée. La comparaison avec l’abonnement déduit un prix mensuel facultatif annualisé et calculé au prorata des jours. L’écart ne constitue pas une facture. Les conversations dépassant trois fois la médiane des coûts positifs connus sont signalées dès cinq conversations tarifées.

## Contrôles et limites

- Tests Node et Rust, version des manifestes, compilation Windows x64, signature locale et contrôle des préférences.
- Interface contrôlée sur plusieurs largeurs et deux moniteurs de densités différentes. Essais de plein écran, panneau ouvert sur le moniteur cliqué, sélection d’écran et mode minimaliste.
- Mesure locale sur une copie de la base, cinq requêtes après préchauffage. Médiane de 9,6 ms pour la synthèse du jour et de 51 ms pour l’analyse complète sur un jour. Les réponses contiennent des niveaux de détail différents. Pas de mesure comparative globale de mémoire.
- Le contrôle npm ne couvre pas Rust ni les composants système. Le client Electron conserve l’isolation de contexte et le bac à sable. Les essais natifs concernent Tauri sous Windows. Aucune certification de sécurité. Un processus local disposant des droits de l’utilisateur reste dans le périmètre de confiance.
- Une release signée puis une version supérieure seront nécessaires pour valider la mise à jour de bout en bout. La signature Tauri est distincte de la signature Windows Authenticode.
- L’indexeur de code local n’était requis ni à l’exécution ni par la publication. Son index et ses instructions ont été retirés du projet.
