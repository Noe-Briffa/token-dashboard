# Vérifications Windows des versions 0.3.2 et 0.4.0

## Coût au repos

Mesures locales de l’arbre de processus Tauri, Node et WebView2 avec `./scripts/measure-idle.ps1 -Seconds 32`. Les deux mesures comparées suivent environ 50 secondes de stabilisation. La mémoire privée est la moyenne des échantillons, le CPU est exprimé en pourcentage d’un cœur logique.

| Version | Processus | Mémoire privée | CPU |
| --- | ---: | ---: | ---: |
| 0.3.1 | 11 | 292,0 Mio | 0,779 % |
| 0.3.2 | 11 | 312,2 Mio | 0,631 % |

Le relevé 0.3.2 effectué immédiatement après le lancement affichait 318 Mio et 2,594 % d’un cœur. Le coût de démarrage et le bruit des autres processus rendent ces essais trop courts pour conclure à une économie de CPU. La mémoire privée observée après stabilisation est supérieure de 20,2 Mio. Il reste à comparer plusieurs démarrages à froid en alternant les versions sur une machine au repos.

Le collecteur réutilise le résultat quand la liste des fichiers, leurs signatures et les compteurs SQLite sont inchangés. Il vérifie encore les métadonnées des journaux. Les tests couvrent les invalidations du cache.

## Bandeau et réveil

Avec deux écrans Windows, un test plein écran sur chaque écran à tour de rôle a masqué le bandeau de cet écran uniquement. Les deux bandeaux sont revenus à la fermeture de la fenêtre plein écran. Le test du réveil avance l’horloge du navigateur de 150 secondes et vérifie une nouvelle demande de quota. Une mise en veille physique et un débranchement à chaud restent à vérifier.

Dans Chromium, le survol et le focus à 250 et 286 pixels de large conservent les deux dates sans troncature. Le test des vues utilise des données fictives, dont des cycles anciens, pour basculer entre les périodes courtes et longues.

## Distribution et prévisions

Depuis `src-tauri`, la commande `cargo test --release --locked live_signed_update -- --ignored --nocapture` utilise le mécanisme de mise à jour réel en présentant la version 0.3.0. Pendant l’essai de la 0.3.2, la cible GitHub était la 0.3.1. Le téléchargement de 27 595 915 octets a été vérifié sans exécuter l’installateur. Les deux nouveaux installateurs x64 ont été signés localement et leurs signatures vérifiées avec la clé publique Tauri.

Une base SQLite en mémoire contenant 35 040 relevés synthétiques, soit un an à quinze minutes d’intervalle, a donné environ 27 ms par calcul de prévision en médiane sur douze appels. Cette mesure exclut le réseau et l’affichage. La précision des prévisions personnalisées devra être évaluée sur des cycles réels.
