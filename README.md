# life-journal — mes-evenements

Application **local-first** pour préparer des séances de psychologie : saisir des souvenirs et événements, les placer sur une frise chronologique, recouper personnes, émotions et tags, puis exporter une sélection pour la séance.

Le dépôt public [Shagshag/life-journal](https://github.com/Shagshag/life-journal) contient **uniquement le code et la documentation**. Les données personnelles, les pièces jointes, les sauvegardes et les secrets restent sur la machine locale et sont exclus par `.gitignore`.

## Démarrage

Prérequis : Node.js 18 ou supérieur. Aucune dépendance npm n’est nécessaire.

```bash
npm start
# ou : node server.js
```

Ouvrir ensuite <http://127.0.0.1:4317>.

Variables d’environnement facultatives :

- `PORT` : port local, `4317` par défaut ;
- `PORT_RESEAU` : port du serveur téléphone, `PORT + 10` par défaut ;
- `JOURNAL_DATA_DIR` : emplacement du dossier de données ;
- `OLLAMA_URL` : URL d’Ollama pour l’IA locale ;
- `ANTHROPIC_API_KEY` : clé cloud facultative, préférablement stockée dans `data/prive/` via les Réglages.

## Données locales

Au premier démarrage, le serveur crée si nécessaire :

```text
data/
├── journal.json       # données de l’application
├── attachments/       # pièces jointes
├── sauvegardes/       # copies datées, 30 conservées
└── prive/             # clé API et appareils appairés — jamais publier
```

Les modifications sont sérialisées et relisent l’état le plus récent avant d’écrire. Les révisions `modifieLe` sont strictement croissantes et une base obsolète (`X-Base-Modif`) est refusée au lieu d’écraser une version plus récente. Chaque écriture utilise un fichier temporaire unique suivi d’un renommage atomique. Une copie est réalisée avant la première modification de chaque journée ; les 30 copies les plus récentes sont conservées. Des copies manuelles et une restauration atomique sont disponibles dans **Réglages → Sauvegardes**, sans supprimer la source avant la fin de la restauration.

La réorganisation de l’ordre du jour (`POST /api/agenda/reorder`) et la création d’un compte rendu (`POST /api/session-reports`) sont également des mutations atomiques : événements, séance et date de la prochaine séance ne peuvent pas être laissés à moitié mis à jour. Un nouvel essai après une réponse perdue est idempotent ; le client conserve notamment le même identifiant de rapport pendant toute la durée du formulaire. La date de la prochaine séance est protégée par une valeur de base contre les écritures concurrentes. Le mode hors ligne applique ces opérations à la copie chiffrée et les synchronise comme une seule unité ; un conflit groupé bloque les écritures suivantes jusqu’à son arbitrage, et un rejet définitif est signalé au lieu d’être présenté comme un succès.

**Important :** ce dépôt est public. Ne jamais ajouter `data/`, un export du journal, une clé API, un jeton d’appareil ou une sauvegarde contenant des données réelles. Utiliser exclusivement des fixtures synthétiques dans les tests.

## Fonctionnalités

- saisie rapide et formulaire complet d’événement ;
- dates exactes, approximatives, fourchettes, inconnues et périodes en cours ;
- frise chronologique avec filtres, zoom, déplacement, chapitres et courbes ;
- journal de pensées et suivi de l’humeur ;
- préparation et compte rendu de séances, ordre du jour et impression/PDF ;
- recherche, fiches personnes et recoupements ;
- exports JSON et texte ;
- pièces jointes locales ;
- IA facultative, désactivée par défaut, via Ollama ou l’API Anthropic ;
- accès téléphone facultatif, désactivé par défaut, avec appairage ;
- mode hors ligne chiffré sur téléphone HTTPS.

Par défaut, le serveur n’écoute que sur `127.0.0.1` et aucune donnée n’est envoyée à un service distant. Les options réseau et IA cloud nécessitent une activation explicite.

Les boutons de validation sont verrouillés pendant leur enregistrement et les erreurs sont affichées au lieu de laisser un rejet de promesse silencieux. Seule la réponse de rechargement la plus récente met à jour le journal affiché ; les réponses ou minuteurs obsolètes des réglages ne peuvent pas écraser une vue plus récente. Dans les recoupements, les variantes de casse sont regroupées sans altérer les textes contenant `|`, et le clic sur une décennie retrouve exactement les événements comptés.

Les index d’identifiants et de personnes sont mutualisés, la recherche textuelle est temporisée sans retarder les exports, et les redessins de la frise sont regroupés dans une frame d’animation. Les listes de liens sont construites à la demande puis réutilisées. Les longs historiques d’humeur sont agrégés en **62 barres maximum** sans changer les moyennes calculées ; jusqu’à 62 jours, l’affichage quotidien est conservé.

### Confidentialité de l’IA

Avec Ollama, le modèle local peut utiliser les noms, tags et émotions du journal pour proposer des correspondances, sans quitter la machine. Avec l’API Claude, seuls le texte de l’événement en cours, les règles génériques et la date du jour sont envoyés : aucun nom ou alias de personne, historique de tags ou d’émotions, année de naissance ou autre contenu du journal n’est inclus.

## Internationalisation

L’interface est disponible en **français** et en **anglais**. Elle suit `navigator.languages` puis `navigator.language`, avec repli sur le français ; les formats de date et les tris sensibles à la langue utilisent la même langue. Un changement de langue du navigateur recharge l’interface.

Le catalogue commun est dans `public/i18n.js` : les clés sont les textes sources français et les valeurs anglaises utilisent des paramètres `{{nom}}` pour les contenus dynamiques. Les pages d’appairage et d’accès désactivé chargent ce même catalogue. Les données saisies par l’utilisateur, les noms de personnes, les événements et les valeurs persistées ne sont jamais traduits. En particulier, les libellés de dates enregistrés restent en français quelle que soit la langue utilisée lors de la saisie ; les dates générées uniquement pour l’affichage suivent, elles, la langue de l’interface.

Les dates `AAAA-MM-JJ` sont validées avant enregistrement, y compris les jours de février et les bornes inversées. Les calculs entre dates utilisent des minuits UTC pour rester exacts lors des changements d’heure, tandis que « aujourd’hui » conserve la date locale du navigateur. Les graduations de la frise suivent les vrais mois et années du calendrier. Un événement dont les dates enregistrées sont invalides rejoint la zone « sans date » plutôt que de fausser la frise ou d’interrompre le rendu.

### Hors ligne et cache de l’interface

Sur téléphone, chaque modification est d’abord écrite dans la file chiffrée (`me.hl.file`), puis dans le journal local (`me.hl.journal`) ; au démarrage, les opérations en attente sont réappliquées si une interruption a laissé la copie en retard. Les sections lecture-modification-écriture sont sérialisées et une réponse de journal arrivant après une mutation plus récente est ignorée. Les erreurs de stockage et de serveur sont propagées, les résultats réseau ne sont conservés que pour l’appelant actif, et un refus de phrase secrète arrête les essais automatiques jusqu’à une nouvelle tentative manuelle. Les délais distincts couvrent notamment l’IA locale (190 s), les sauvegardes et les opérations courantes.

Le service worker télécharge et valide toute l’interface dans un cache de staging avant promotion, avec une copie de secours restaurable en cas d’interruption. Les anciennes versions ne sont supprimées qu’après une promotion complète. Les pages d’appairage ou de fermeture ne sont jamais prises pour l’application, et les délais réseau interrompent réellement la requête avant d’utiliser le cache.

## Structure du projet

```text
server.js                 # serveur HTTP et persistance, bibliothèque standard Node
public/
│   ├── index.html        # coquille de la SPA
│   ├── i18n.js           # détection de langue et catalogue français/anglais
│   ├── app.js            # état, API, éditeur et vues principales
│   ├── frise.js          # frise chronologique SVG
│   ├── seances.js        # préparation et comptes rendus
│   ├── reglages.js       # réglages, IA, téléphone et sauvegardes
│   ├── horsligne.js      # copie chiffrée et synchronisation téléphone
│   ├── sw.js             # service worker
│   ├── style.css         # styles
│   └── manifest.webmanifest
test/
    ├── i18n.test.js               # catalogue, détection et attributs statiques
    ├── api-revisions.test.js      # révisions et conflits côté client
    ├── server-i18n.test.js        # serveur réel avec dossier temporaire
    ├── server-network.test.js     # appairage, phrase secrète et page fermée
    ├── server-persistence.test.js # concurrence, workflows atomiques, backups et fichiers
    ├── workflow-client.test.js    # workflows, durabilité et concurrence hors ligne
    ├── service-worker.test.js     # staging, promotion et récupération du cache
    ├── frontend-correctness.test.js # rechargements, verrous, filtres et réponses obsolètes
    ├── frontend-performance.test.js # index, temporisation, animation et rendus bornés
    ├── date-utils.test.js         # dates strictes, calendrier et changements d’heure
    └── views-i18n.test.js         # rendu FR/EN des vues avec données synthétiques
```

Le dossier `data/` est créé localement et n’appartient pas au dépôt.

## Développement

Conventions du projet :

- commentaires et identifiants du code en **anglais** ;
- textes d’interface internationalisés en français et en anglais, selon la langue du navigateur ;
- messages de commit en anglais selon [Conventional Commits](https://www.conventionalcommits.org/) ;
- aucune donnée réelle dans les fixtures ou les tests ;
- compatibilité des données existantes et migrations versionnées pour tout changement de schéma.

Vérifications avant commit :

```bash
npm test
node --check server.js
for file in public/*.js; do node --check "$file"; done
```

Les tests utilisent uniquement des données synthétiques et ne démarrent pas de serveur sur le dossier `data/` réel.

Les consignes détaillées pour les agents sont dans [AGENTS.md](AGENTS.md).
