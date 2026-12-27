# Token Dashboard 0.4.1 et 0.4.2

**Je recommande de tester Win32 en option, avec retour au bandeau Tauri.** La 0.4.2 embarque toujours le bandeau WebView2 optimisé en 0.4.1. Les prototypes restent séparés de l’application.

## Application complète en mode bandeau

| Version | RAM privée résidente | Mémoire privée engagée | CPU, un cœur |
| --- | ---: | ---: | ---: |
| 0.4.0 | 179,33 Mio | 305,86 Mio | 0,28 % |
| 0.4.1 | 71,23 Mio | 299,25 Mio | 0,64 % |

Après stabilisation, la RAM résidente baisse de 60 % et la mémoire engagée de 2 %. Le CPU augmente de 0,36 point sur un cœur. Le tableau principal reste disponible pour les alertes et les mises à jour signées. Windows crée les bandeaux à la demande et libère leurs fenêtres quand on les masque. Chaque bandeau charge une page allégée. WebView2 reçoit une cible mémoire basse pour les bandeaux et le tableau masqué. Node démarre avec `--optimize-for-size`.

Test local du 27 décembre 2026 avec deux écrans, préférences et profils isolés, quota fictif identique, sans collecte des journaux. Deux passages par version, ordre inversé, 45 s d’attente puis 45 s de mesure par passage sur les 11 processus avec `scripts/measure-idle.ps1`. Les moyennes de RAM par passage sont de 181,89 et 176,76 Mio en 0.4.0, puis 68,82 et 73,64 Mio en 0.4.1. Lors des essais courts, 16 s après lancement, les moyennes étaient respectivement de 177 et 149 Mio. Les gains mesurés dépendent du temps écoulé et de la gestion mémoire de Windows.

## Deux bandeaux seuls en 0.4.2

| Moteur | RAM privée résidente | Mémoire privée engagée | CPU, un cœur |
| --- | ---: | ---: | ---: |
| Win32 GDI | 0,81 Mio | 1,22 Mio | sous le seuil de mesure |
| Rune CPU | 4,81 Mio | 6,11 Mio | 1,03 % |

Médianes de trois passages par moteur après 11 s de chauffe, environ 15 s par passage. La première paire a été écartée et rejouée car l’initialisation des compteurs avait raccourci le premier essai. Les compteurs CPU Windows sont discrets. Un relevé nul ne prouve pas une consommation nulle.

Deux écrans Windows à 100 % et 125 %, fenêtres de 286 × 48 et 358 × 60 pixels. Même texte, mêmes dates et même jauge, avec alternance entre 47 et 48 % toutes les cinq secondes. Win32 utilise GDI et une opacité globale. Rune utilise des fenêtres transparentes avec `RendererKind::Cpu` et une composition par pixel. Les surfaces `CpuPainter` et la présence des fenêtres sur les deux écrans ont été vérifiées.

Ces essais mesurent le rendu seul. Ils excluent Node, la collecte, la fenêtre d’analyse, les interactions et la gestion du plein écran. Pour juger du gain global, il reste à tester le bandeau intégré, l’ouverture à la demande du dashboard, les alertes et les mises à jour signées.

Pour reproduire le comparatif, utiliser PowerShell 7.4+, Git avec `clone --revision`, Rust MSVC 1.99.1 et les outils de compilation Windows. Depuis la racine, lancer `./benchmarks/strip/compare.ps1`. Le script récupère [Rune à la révision testée](https://github.com/anomalyco/rune/tree/cd69aad3c697b6241ca3e2bcae12cf91f8bb2939) sous `release/`, compile les deux exécutables et les ferme après chaque mesure.
