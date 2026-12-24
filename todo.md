# À faire

## Priorité

- Poser un blueprint à la main dans le jeu avec des tuiles fixes, pour voir la grille d'alignement autour du curseur. Le reste a été vérifié dans le jeu (voir « Fait »).

## Petits ajouts

- Sorties fixes : choisir aussi le côté de sortie de chaque produit. Aujourd'hui, c'est toujours le côté opposé aux entrées.
- Partage des réglages : un lien, ou les réglages dans la description du blueprint, pour retrouver une config plus tard.
- Historique des plans : garder les derniers blueprints avec leur taille et leurs entités, pour comparer et revenir en arrière. La courbe ne montre que le calcul en cours.
- Coût en matériaux : nombre de machines, tapis, inserters et poteaux à fabriquer.
- Consommation électrique.
- Autres objectifs que « Smallest size at any cost » : le moins de tapis, ou le moins cher à construire.

## Optimisation

- Permettre plus de 8 recherches en parallèle sur les processeurs qui ont plus de cœurs (gain à mesurer).
- Mode Column : réordonner les blocs. Leur ordre est fixe, seuls les tapis et tuyaux sont améliorés.
- Produits multiples : ne plus obliger les blocs des produits finis à partager la dernière colonne, qui peut fixer la hauteur du blueprint.
- Découpage : autoriser un consommateur alimenté par plusieurs blocs producteurs (équilibrage de tapis), pour des blocs moins nombreux et mieux remplis.
- Beacons : partager une rangée entre deux blocs voisins, et quand les deux côtés d'une recette sont pris par des tapis.

## Gros ajouts

- Sous-produits et recettes à plusieurs sorties : raffinage et craquage du pétrole, recyclage, kovarex. Il faudrait un solveur LP comme celui de factoriolab.
- Space Age : stack inserters et tapis empilés, jusqu'à 4 fois plus de débit par tapis.
- Space Age : nutriments des biochambers, que le blueprint ne fournit pas.
- Verrouiller des blocs : en déplacer un à la souris dans l'aperçu, le figer, et laisser le générateur optimiser autour.

# Fait

- Plusieurs produits dans un même blueprint.
- Barre de progression du calcul.
- Tracé des tapis et tuyaux raccourci, blocs réarrangés avec le temps restant.
- « Stop » et « Keep optimizing » : arrêter le calcul ou repartir du meilleur résultat.
- DLC Space Age activable ou non, avec les recettes de chaque version.
- Courbes de l'amélioration en direct (taille, entités, score).
- « Smallest size at any cost » : seule la taille compte.
- Sorties fixes (« Fixed output tiles ») : une tuile par produit, y compris sur plusieurs tapis ou avec des copies.
- Vérifié dans Factorio 2.1.28, avec et sans le DLC : 18 blueprints construits et mis en marche. Bon débit, modules et qualité en place, ordre des fluides correct dans les 4 orientations, taille de la grille d'alignement conservée. Les longues chaînes mettent du temps à démarrer : environ 40 minutes de jeu pour la science jaune.
