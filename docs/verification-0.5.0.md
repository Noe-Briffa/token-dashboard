# Token Dashboard 0.4.3 et 0.5.0

## Application Windows au repos, deux bandeaux visibles

| Version | RAM privée résidente | Mémoire privée engagée | CPU, un cœur | Processus |
| --- | ---: | ---: | ---: | ---: |
| 0.4.2 | 68,34 Mio | 300,59 Mio | 0,389 % | 11 |
| 0.4.3 | 25,24 Mio | 35,87 Mio | 0,052 % | 3 |
| 0.5.0 | 25,15 Mio | 36,13 Mio | 0,182 % | 3 |

Entre les versions 0.4.2 et 0.5.0, les moyennes baissent de 63 % pour la RAM résidente, de 88 % pour la mémoire engagée et de 53 % pour le temps processeur. La différence de CPU reste à confirmer sur une durée plus longue, les compteurs Windows évoluant par paliers.

Le 27 décembre 2026, sur deux écrans à 100 % et 125 %, chaque version a démarré deux fois en mode bandeau, dans l’ordre 0.4.2, 0.4.3, 0.5.0, puis dans l’ordre inverse. Les copies de test ont utilisé des profils isolés, un quota fictif fixe et 28 jours de sessions Codex synthétiques. Le script `scripts/measure-idle.ps1` a mesuré toute l’arborescence de processus, Node inclus, pendant 30 s après 45 s de stabilisation. Les deux bandeaux étaient visibles et le nombre de processus est resté stable. Le coût de l’import des journaux, les requêtes réelles de quota et la fenêtre d’analyse ouverte sont exclus.

| Passage | Version | RAM privée résidente | CPU, un cœur |
| --- | --- | ---: | ---: |
| 1 | 0.4.2 | 68,41 Mio | 0,363 % |
| 2 | 0.4.3 | 25,25 Mio | 0,052 % |
| 3 | 0.5.0 | 25,25 Mio | 0,207 % |
| 4 | 0.5.0 | 25,05 Mio | 0,156 % |
| 5 | 0.4.3 | 25,22 Mio | 0,052 % |
| 6 | 0.4.2 | 68,27 Mio | 0,415 % |

## Fonctionnement vérifié

- La 0.4.3 dessine les deux bandeaux avec Win32 et charge WebView2 à la demande. Sur les deux versions natives, les essais ont ouvert le volet depuis chaque écran, vérifié le maintien des bandeaux, la libération de la fenêtre après fermeture, sa réouverture et le masquage des deux bandeaux par clic droit.
- En 0.5.0, après deux ouvertures et fermetures, la moyenne sur 5 s prise 15 s après la dernière fermeture était de 31,71 Mio. Le seuil de 30 Mio au démarrage ne constitue donc pas un plafond permanent.
- La 0.5.0 utilise les horaires d’activité Codex des 42 derniers jours pour répartir les consommations prévues. Les tests couvrent les nuits, les week-ends, les historiques insuffisants ou trop anciens et l’échéance exacte de recharge. La précision des prévisions reste à contrôler sur les prochains cycles.
- Les 97 tests Node et les 4 tests Rust locaux de la 0.5.0 passent. Le test de téléchargement d’une mise à jour signée reste désactivé. Les essais ne couvrent pas le branchement à chaud des écrans ni le passage en plein écran réel.
