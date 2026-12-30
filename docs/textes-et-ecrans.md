# Textes et écrans : la règle anti-AI slop

Un texte ou un écran a l'air fait par une IA quand personne ne l'a relu à la place de celui qui s'en sert. Les tirets longs
et les dégradés violets en sont les signes connus. Les plus gênants sont ailleurs : un nom de variable dans un message, un
bouton posé sur une adresse, la même app qui dit « tu » puis « vous ».

**La règle : chaque texte aide à faire la chose suivante, et quelqu'un a regardé chaque écran avec de vraies longueurs.**

Elle a deux parties. Un contrôle repère ce qui se reconnaît sans se tromper souvent. Le reste demande de lire.

```
pnpm texts          # à corriger : la commande échoue s'il en reste
pnpm texts --all    # et ce qui mérite une relecture, sans faire échouer
```

Une app faite avant cette commande l'ajoute à son `package.json` :
`"texts": "node vendor/hub-web-kit/src/slop/slop.mjs"`.

## Ce que le contrôle repère

### À corriger

| Règle | Avant | Après |
|---|---|---|
| `technique` : pas de variable, de commande ni de README à l'écran | La photo demande la clé de l'API Claude (ANTHROPIC_API_KEY). | La lecture des photos n'est pas activée. Tu peux coller le texte de la recette. |
| `erreur-vague` : ce qui a raté, et quoi faire | Une erreur est survenue | La photo n'est pas enregistrée. Réessaie. |
| `pluriel` : accorder avec le nombre | 1 autre(s) session(s) fermée(s). | 1 autre session fermée. |
| `tu-vous` : une app, une seule façon de parler | Tapez d'abord ce qui entre au stock (ailleurs : « Ajoute d'abord une recette ») | Écris d'abord ce qui entre au stock |
| `formule` : pas de formule creuse | N'hésitez pas à me contacter | Écrivez-moi |
| `tiret` : pas de tiret long dans une phrase | Choisissez un domaine — le contenu se réordonne. | Choisissez un domaine : le contenu se réordonne. |
| `enthousiasme` : le résultat, sans félicitations | Super, c'est enregistré ! | Enregistré |
| `emoji` : ni à la place d'un mot, ni d'une icône | 📄 Voir la lettre | Voir la lettre |
| `titre-degrade`, `degrade-violet` | un titre en dégradé indigo et rose | une couleur de l'app |
| `sans-couleur` : une app a ses couleurs | le bleu et le gris du kit, noirs la nuit | `pnpm look --colour "#b4532a"`, une couleur de son sujet |

Pour les nombres, le kit a `hubui.count(n, "session")` : « 1 session », « 3 sessions ».

Pour « tu », plusieurs pièces du kit disent « vous » si on ne précise rien, et ont une version « tu » à leur passer
(`PASSKEY_TEXTS_TU`, par exemple). Le contrôle ne lit pas `vendor/` : vérifie ces panneaux à l'écran.

`formule` connaît aussi « en quelques clics », « tout-en-un », « il est important de noter », « seamless »… La liste est
dans `kit/web/src/slop/slop.mjs`, sous `HOLLOW`.

### À relire

Ces signes sont souvent justes. Le contrôle les montre avec `--all` et ne fait jamais échouer.

- `long` : plus de 240 signes d'un bloc. Garde ce qui sert à cet endroit, déplace le reste là où on en a besoin.
- `phrase` : plus de 35 mots. Coupe.
- `contraste` : « X, pas Y ». À garder si quelqu'un peut vraiment confondre (« Brouillon, pas une facture »). Sinon, garde X.
- `pas-seulement` : « pas seulement X, mais Y ». Garde Y.
- `couleur-tiree` : les couleurs viennent du nom de l'app. Elles la distinguent, sans rien dire d'elle : choisis-en une.
- `fond-du-kit` : seul l'accent est à l'app. Le fond, les panneaux et la barre sont encore les gris du kit.
- `verre`, `surtitre` : flou derrière un panneau, petites capitales espacées. À garder s'ils servent à lire.

### Une exception

Elle s'écrit dans `slop.json`, à la racine de l'app, avec sa raison :

```json
{ "allowed": { "HOME_ASSISTANT": "le nom que l'autre logiciel affiche, à recopier tel quel" } }
```

## Ce qui demande un jugement

Pour chaque texte :

1. **Est-ce que je sais quoi faire après l'avoir lu ?** « Rien ne répond à cette adresse » laisse en plan. « Rien ne répond à
   cette adresse : vérifie-la » suffit.
2. **La personne connaît-elle ces mots ?** Bus, broker, cache, passkey ou JSON sont des mots de celui qui a fait l'app.
   Avant : « Le bus ne répond pas. » Après : « Les autres apps ne répondent pas. Ta liste leur
   parviendra à leur retour. »
3. **Est-ce déjà dit sur l'écran ?** « 0 à vérifier aujourd'hui », et juste en dessous « Rien à vérifier aujourd'hui » : un des
   deux part.
4. **La promesse est-elle au bon endroit ?** « Rien n'est envoyé » se dit une fois, là où la question se pose. Répétée sur
   chaque écran, elle inquiète.
5. **Est-ce vrai ?** Un pourcentage, une source ou un « vérifié » s'appuie sur une donnée. Sinon, l'app dit que c'est une
   estimation, ou ne dit rien.
6. **Est-ce que ça pourrait être écrit dans n'importe quelle app ?** Alors ça ne dit rien de celle-ci.

Pour chaque écran :

1. **Le regarder** à 390, 1100 et 1440 pixels de large, avec une adresse longue, un grand nombre et une liste vide. Un écran
   juste à 1440 peut avoir une adresse sous un bouton à 1100.
2. **Rien ne flotte sur le contenu.** Un bouton posé dans un coin finit par cacher une ligne.
3. **Une chose compte plus que les autres.** Si tout est dans des cartes de même taille, rien ne ressort. Au-delà de sept
   onglets, on ne lit plus la liste.
4. **Un trait, une couleur ou une pastille veut dire quelque chose.** Un bord rouge sur ce qui est périmé aide. Le même bord
   sur toutes les cartes décore.
5. **L'app se reconnaît sans son nom** : ses couleurs, ses dessins et ses mots viennent de son sujet.

Interdire les signes connus ne suffit pas : on retombe sur le modèle suivant. Pars d'un écran de l'app déjà réussi, puis écris
le nouveau à côté.

## Les couleurs d'une app

Une app neuve reçoit des couleurs tirées de son nom : fond, panneaux, barre du haut, accent et icône, le jour et la nuit. Deux
apps ne se ressemblent donc presque jamais, mais personne n'a choisi. Prends une couleur dans ce dont l'app parle (la terre d'un
potager, la rouille d'un atelier, le sol de Mars) et donne-la :

```
pnpm look --colour "#b4532a"   # toute la palette, chaque texte lisible sur son fond
pnpm icons                     # l'icône, de la même couleur
```

Monte ensuite `VERSION` dans `web/sw.js`. Les couleurs font qu'on reconnaît l'app. Ce qu'elle a d'à elle (ses dessins, ses mots,
ce que montre son premier écran) reste à faire : le contrôle ne le voit pas.

## Un écran dont le contenu remplit la fenêtre

Une carte, un plan, une vue 3D ou une photo perd sa force dans un cadre, à côté d'un long panneau gris. Le kit a une mise en page
où le contenu est la page. Le reste flotte dessus. `node example.mjs ../potager --full-window` fait un potager qui s'en sert.

| Pièce | Ce qu'elle fait |
|---|---|
| `ui-stage`, `ui-stage-view` | le contenu va d'un bord à l'autre ; sur un téléphone, il prend le haut et le détail vient dessous |
| `ui-stage-plate`, `ui-stage-dock` | le nom en haut, les quelques commandes toujours utiles en bas |
| `ui-stage-sheet`, `ui-parts` | le détail dans une feuille, et un raccourci par partie à la place d'un panneau à faire défiler |
| `ui-portraits`, `hubui.portrait` | des listes où l'on reconnaît chaque chose à son image, ou à son initiale en attendant |
| `hubui.look.follow(palette)` | les couleurs suivent ce qu'on montre : une saison, un lieu. La personne peut en choisir d'autres, et son choix gagne |
| `hubui.stage(change)` | ce qui reste visible du contenu, pour centrer un dessin ou une caméra dedans |

Les pièces sont dans `ui/stage.css` et `ui/stage.js`, à charger après `ui/base.css` et à ajouter au `SHELL` de `web/sw.js`. Une app
faite avant copie ces deux fichiers et `ui/look.js`.

Ce n'est pas la mise en page de toutes les apps. Une liste de courses ou un budget n'ont rien à mettre en plein écran : garde la page
simple, avec `ui-portraits` si ses choses ont un visage. Cinq raccourcis au plus, sinon on ne les lit plus.

## Quand s'en servir

- **En écrivant**, à la main ou avec une IA : lire les deux listes de questions, puis lancer le contrôle.
- **Avant de fusionner** : le contrôle passe, à la main ou dans la CI. Quelqu'un a regardé les écrans changés, et la demande de fusion le dit
  avec une image.
- **Dans une app qui existe déjà** : corriger d'abord « À corriger ». La liste est courte.

## Ce que le contrôle ne voit pas

Il lit les fichiers, pas la page affichée : un texte construit morceau par morceau, un chevauchement ou un bouton qui cache une
ligne lui échappent. Il laisse de côté les tests, les exemples et les morceaux du kit (`vendor/`, et `ui/`, `devkit/`, `bus/` à la
racine). Au serveur (`src/`), il n'applique que trois règles :
`technique`, `pluriel` et `erreur-vague`. Il connaît le français, et quelques formules anglaises.

Les signes d'écriture viennent de la page « Signs of AI writing » de Wikipédia, triés pour des textes d'app en français. Ses
conseils pour un article (donner son avis, varier le rythme, laisser du désordre) ne valent pas pour un bouton ou un message.
