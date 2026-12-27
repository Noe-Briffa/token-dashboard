# Interface de Token Dashboard

## Hiérarchie

En mode compact, montrer d’abord le quota restant et l’échéance. Dans l’analyse, distinguer les fenêtres de quota, les volumes de tokens et les coûts estimés. Un quota de 5 heures peut être observé sur plusieurs jours. Toujours préciser la durée de la fenêtre et la période de l’historique.

| Vue Windows | Taille initiale en pixels logiques | Contenu |
| --- | --- | --- |
| Volet | 332 × 278 | Quotas et réinitialisations |
| Panneau latéral | 320 × 494 | Jauges et série historique sélectionnée |
| Mini-widget | 248 × 88 | Soldes et en-tête déplaçable |
| Bandeau | 286 × 48 | Solde, jauge, projection et recharge dans la barre des tâches ou au-dessus (286 × 56) |
| Analyse | 880 × 556 | Quotas, Activité, Conversations et Réglages |

Pour les fenêtres compactes, tenir compte de la zone de travail disponible et du facteur d’échelle du moniteur. Masquer le volet et le panneau au clic extérieur ou avec Échap. Le mini-widget et le bandeau restent au premier plan jusqu’à une action explicite. La fermeture masque la fenêtre dans la zone de notification.

## Couleurs et typographie

Le thème suit Windows par défaut. La préférence clair ou sombre et la couleur choisie (bleu, orange ou violet) sont mémorisées séparément. Les couleurs de référence se trouvent au début de `public/style.css`.

| Rôle | Clair | Sombre |
| --- | --- | --- |
| Surface | #FFFFFF | #202226 |
| Texte | #1D2128 | #F3F5FA |
| Texte secondaire | #606773 | #B3BAC7 |
| Séparateurs | #E2E7EE | #393D43 |
| Données | #3398FB | #58ADFF |
| Actions | #075FAE | #8AC6FF |
| Seuil bas | #984405 | #FFCB88 |

Utiliser Segoe UI Variable, Segoe UI ou la police système, avec chiffres tabulaires. Préférer les séparateurs fins aux panneaux imbriqués. Garder les couleurs personnalisées des modèles dans les graphiques d’activité. Les trois barres de `assets/logo.svg` servent de repère dans l’en-tête et la zone de notification. Régénérer les icônes avec `npm run icons`.

## Graphiques et accessibilité

Conserver une échelle fixe de 0 à 100 % pour les quotas. Une case hachurée correspond à une absence de relevé. Une mesure nulle reste identifiable. Afficher la date et la valeur au survol ou au focus clavier. Permettre le parcours par flèches, Début et Fin.

Dans Activité, une seule répartition est visible à la fois. Aligner les valeurs et les pourcentages. Garder les filtres appliqués visibles et permettre de les retirer. Les coûts d’API partiels et les sources indisponibles doivent rester explicitement signalés.

Viser WCAG AA. Ne jamais utiliser uniquement la couleur pour transmettre une information. Conserver un focus perceptible et respecter `prefers-reduced-motion`.
