# mes-evenements — journal de vie local

Application 100 % locale pour préparer des séances de psychologie : saisir des
souvenirs/événements, les placer sur une frise chronologique, recouper personnes,
émotions, tags et époques, puis exporter une sélection pour la séance.

**Point non négociable : par défaut, aucune donnée ne quitte votre machine.**
Pas de compte, pas de serveur distant, pas de télémétrie. Le serveur n'écoute que
sur `127.0.0.1` (localhost) et toutes les données vivent dans un dossier visible
et exportable. Deux options, **désactivées par défaut**, changent cela à votre
demande explicite (voir plus bas) : l'accès depuis le téléphone et l'IA en mode cloud.

## Démarrage (une commande)

Prérequis : Node.js (≥ 18), aucun paquet à installer — zéro dépendance.

```bash
cd mes-evenements
node server.js        # ou : npm start
```

Puis ouvrir **http://127.0.0.1:4317** dans votre navigateur.

## Où sont les données

```
mes-evenements/
├── server.js            # serveur local (Node, bibliothèque standard uniquement)
├── package.json
├── data/
│   ├── journal.json     # TOUTES les données, lisible et exportable
│   ├── attachments/     # pièces jointes uploadées
│   ├── sauvegardes/     # une copie par jour (30 gardées), restaurable depuis Réglages
│   └── prive/           # clé API et appareils appairés (jamais exportés)
└── public/              # interface (HTML/CSS/JS vanilla, aucun framework)
```

- **Sauvegarde automatique** : chaque modification réécrit `data/journal.json`
  immédiatement (écriture atomique : fichier temporaire puis renommage).
- **Copies de sécurité** : avant la première modification de chaque journée, une
  copie est faite dans `data/sauvegardes/` (les 30 dernières sont gardées).
  Réglages → Sauvegardes permet d'en restaurer une (l'état actuel est copié avant).
- **Export** : bouton « Export JSON complet » dans l'application, ou copiez
  directement `data/journal.json`. Les pièces jointes sont dans `data/attachments/`.
- Pour déplacer/reprendre vos données ailleurs : copiez le dossier `data/`.
- Variables d'environnement optionnelles : `PORT` (port d'écoute) et
  `JOURNAL_DATA_DIR` (emplacement du dossier de données).

## Format de données (`data/journal.json`)

```json
{
  "version": 2,
  "seances":   [{ "id": "sea-…", "date": "2026-12-11", "notes": "…", "compris": "…",
                  "pistes": "…", "humeurApres": 6, "evenements": ["ev-…"] }],
  "chapitres": [{ "id": "chap-…", "nom": "Années collège", "debut": "2008-09-01",
                  "fin": "2012-06-30", "couleur": "#5b5bd6" }],
  "humeurs":   [{ "id": "hum-…", "date": "2026-12-11", "note": 7, "mot": "…" }],   // une par jour
  "reglages":  { "ia": { "mode": "off|local|cloud", "modeleLocal": "", "modeleCloud": "" },
                 "questions": ["…"], "acces": { "reseau": false }, "prochaineSeance": "",
                 "anneeNaissance": 1985 },   // sert à dater « quand j'avais 8 ans »
  "persons": [
    { "id": "pers-…", "nom": "Thomas", "alias": "mon frère", "note": "…" }
  ],
  "events": [
    {
      "id": "ev-…",
      "titre": "…",                 // seul champ obligatoire
      "description": "…",
      "debut": { "precision": "exacte|approximative|fourchette|inconnue",
                 "valeur": "2019-06-15",          // date exacte (ISO) si precision=exacte
                 "label": "été 2019",              // libellé affichable (approximatif/fourchette)
                 "borneInf": "2019-06-01",         // borne estimée min (tri chronologique)
                 "borneSup": "2019-09-30" },       // borne estimée max
      "fin": null,                  // même structure ; null = instant ; fin ≠ début = période ;
                                    // { "precision": "en-cours", "label": "en cours" } = toujours en cours
      "personnes": ["pers-…"],
      "lieu": "…",
      "contexte": "…",
      "emotions": [{ "nom": "colère", "intensite": 8 }],   // intensité 1–10, plusieurs possibles
      "tags": ["famille", "conflit"],
      "hypothese": "…",             // rempli plus tard (schémas repérés en séance)
      "liens": [{ "cible": "ev-…", "type": "schéma similaire" }],
      "piecesJointes": [{ "id": "pj-….png", "nom": "photo.png", "taille": 12345 }],
      "type": "evenement|pensee",   // « pensee » = entrée du journal de pensées
      "tcc": { "pensee": "…", "croyance": 70, "pieges": ["catastrophe"],
               "alternative": "…", "croyanceApres": 40, "emotionApres": 5 },
      "aAborder": true,             // à l'ordre du jour de la prochaine séance
      "creeLe": "2026-12-11T10:44:38Z"
    }
  ]
}
```

Précisions de date :
- `exacte` : `valeur` = date ISO, `borneInf` = `borneSup` = cette date → point sur la frise.
- `approximative` : libellé libre (« été 2019 », « vers 2015 », « enfance », « avant 2010 »)
  + bornes estimées → zone graduée sur la frise, triée par `borneInf`.
- `fourchette` : deux bornes estimées explicites → zone sur la frise.
- `inconnue` : bornes nulles → zone « date inconnue » en bas de la frise.
- Fin `en-cours` (relation, emploi, logement… qui dure encore) : bornes nulles, la période
  s'étend jusqu'à aujourd'hui et avance d'elle-même sur la frise (barre en fondu + flèche).
  À distinguer de `fin: null` (événement ponctuel). Filtrable « en cours » dans la frise et la recherche.

## Les vues

1. **Saisie rapide** — un titre suffit (moins de 30 s), tout le reste optionnel ;
   une idée floue sans date est capturée avec la précision « inconnue ».
   « Plus de détails » ouvre le formulaire complet. À côté : l'**humeur du jour**
   (1 à 10 et un mot, graphique sur 30 jours), une **idée d'écriture** tirée au
   hasard, et le **journal de pensées** (situation, pensée automatique et degré
   de croyance, pièges de pensée, pensée alternative, réévaluation).
2. **Frise chronologique** — points (exact), zones graduées (approximatif/fourchette),
   barres (périodes), zone grise (inconnu). Zoom (molette / boutons), glisser
   (souris ou doigt), filtres, clic = édition. Disposition compacte, **par personne**
   ou **par thème** ; **chapitres de vie** en fond ; **courbe des émotions** et de
   l'humeur sous la frise.
3. **Séances** — date de la prochaine séance, **ordre du jour** (événements cochés
   « à aborder », réordonnables), ce qui s'est passé depuis la dernière séance
   (nouveaux événements, humeur, pistes), impression / PDF, **compte rendu** après
   la séance (dit, compris, pistes ; les événements abordés quittent l'ordre du
   jour) et historique.
4. **Recherche & filtres** — texte libre (mots surlignés dans les résultats) +
   personne + tag + émotion + précision + fenêtre d'années, combinés.
5. **Personnes** — fiches (nom, alias, note) avec tous leurs événements, chronologiques.
6. **Recoupements** — matrice tag × personne, co-occurrences personne × émotion et
   tag × décennie, grappes d'événements liés.
7. **Export** — JSON complet, JSON de la sélection filtrée, et texte lisible (.txt)
   à apporter en séance.
8. **Réglages** — IA, téléphone, sauvegardes, liste des idées d'écriture.

## Assistant IA (facultatif, désactivé par défaut)

Dans un événement, « ✨ Compléter avec l'IA » propose date, personnes, émotions,
tags, lieu et contexte d'après le texte, sans jamais écraser ce qui est rempli.

- **Locale (Ollama)** — rien ne sort du PC. Installer Ollama (ollama.com), puis
  `ollama pull qwen3:8b` (≈ 5 Go) ; choisir le modèle dans Réglages.
- **Cloud (API Claude)** — plus précis, mais **le titre, la description et la
  pensée de l'événement sont envoyés à Anthropic** à chaque clic (et seulement
  à ce moment). Nécessite une clé API, stockée dans `data/prive/`.

## Sur le téléphone (facultatif, désactivé par défaut)

Le PC reste le seul endroit où sont les données ; le téléphone y accède.

1. Réglages → Téléphone → activer l'accès. Un second port (`PORT+10`, soit 4327)
   s'ouvre sur le réseau ; Windows demande d'autoriser Node.js : choisir
   **réseaux privés** uniquement.
2. Ouvrir l'adresse affichée (`http://192.168.x.x:4327`) sur le téléphone et
   saisir le **code à 6 chiffres** (valable 10 min, une fois). Le téléphone reçoit
   un jeton personnel ; il peut être retiré à tout moment dans Réglages.
3. Ajouter la page à l'écran d'accueil : elle s'ouvre comme une application.

Hors de la maison : installer **Tailscale** (gratuit) sur le PC et le téléphone,
même compte ; une adresse `100.x.x.x` apparaît dans Réglages. Le trafic est
chiffré par Tailscale. Le PC doit rester allumé avec l'application lancée.
Depuis le téléphone, on ne peut ni changer ces réglages, ni la clé API, ni restaurer.

### Mode hors ligne (téléphone)

Pour que le téléphone fonctionne même quand le PC est éteint, il faut l'adresse
**HTTPS** de Tailscale (les navigateurs n'autorisent le mode hors ligne qu'en HTTPS) :

```
tailscale serve --bg 4327      # une fois, sur le PC ; « tailscale serve --https=443 off » pour l'enlever
```

Puis, sur le téléphone : `https://<nom-du-pc>.<tailnet>.ts.net` (le PC lui-même
ne peut pas ouvrir cette adresse : il garde `http://127.0.0.1:4317`).

- Le téléphone garde l'interface et la dernière copie du journal : il s'ouvre et
  se lit sans le PC.
- Les modifications faites sans le PC sont gardées sur le téléphone (bandeau
  « Hors ligne — N modifications gardées ») et envoyées dans l'ordre dès que le
  PC répond.
- Si un élément a aussi été modifié sur le PC entre-temps, rien n'est écrasé :
  le bandeau propose « Voir » pour choisir la version à garder.
- Indisponible hors ligne : IA, pièces jointes, sauvegardes, réglages d'accès.
- Confidentialité : la copie du journal et les modifications en attente sont
  **chiffrées** sur le téléphone (AES-GCM 256, clé tirée d'une phrase secrète
  par PBKDF2-SHA-256, 600 000 itérations ; `public/horsligne.js`, clés `me.hl.*`).
  La phrase est demandée à chaque ouverture et après 5 minutes en arrière-plan
  (bouton 🔒 pour verrouiller tout de suite) ; elle n'est enregistrée nulle part.
  Phrase oubliée : on efface la copie du téléphone (les modifications non
  envoyées sont perdues) et elle est rechargée depuis le PC. Les pièces jointes
  ne sont jamais gardées sur le téléphone. Retirer l'appareil dans Réglages
  efface tout à sa prochaine connexion au PC.
- Le PC exige aussi la phrase : un téléphone appairé n'obtient aucune donnée
  (réponse 423) tant qu'il n'a pas envoyé un jeton tiré de la phrase (distinct
  de la clé de chiffrement ; le PC n'en garde qu'un hachage dans
  `data/prive/prive.json`). Il ouvre alors une session courte, fermée dès que
  l'appli passe en arrière-plan, se verrouille ou reste 15 min sans requête.
  La première phrase reçue d'un téléphone est enregistrée pour lui ; 10 essais
  faux bloquent 15 minutes. **Phrase oubliée** : effacer la copie sur le
  téléphone, puis retirer l'appareil dans Réglages sur le PC et le relier à
  nouveau avec un code.
- Chaque élément porte désormais `modifieLe` (date de dernière modification),
  qui sert à repérer ces conflits.

## Non-buts (volontairement absents)

Pas de réseau social, pas de partage en ligne, pas de gamification, pas d'hébergement cloud des données.

## Données d'exemple

`data/journal.json` est livré avec 10 événements fictifs couvrant tous les cas :
dates exacte / approximative / fourchette / inconnue, période longue, plusieurs
personnes, émotions multiples, liens entre événements.
