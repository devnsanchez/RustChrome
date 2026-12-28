# RustChrome 0.4.6 · Vérifications du 28 décembre 2026

Le paquet Windows x64 contient deux fichiers RustChrome.exe. Celui à la racine lance le navigateur et sert d’hôte à l’extension. Celui du dossier engine/Chrome-bin exécute la navigation. Les deux portent le nom RustChrome dans leurs propriétés Windows.

Sur cette machine, le test local sans interface a recensé 11 processus nommés RustChrome.exe. Il s’agit du navigateur, du gestionnaire de rapports d’erreur, du processus graphique, de deux utilitaires et de six processus de rendu. Le nombre varie selon le matériel et les pages. Le test exige au moins un processus de rendu et vérifie le nom de chaque processus observé. La page interne de version a également renvoyé RustChrome en français.

Pour reproduire le contrôle, exécuter ces commandes après l’assemblage du paquet.

```powershell
.\tools\Set-EngineIcon.ps1 -Bundle .\dist\RustChrome -VerifyOnly
node .\tools\engine-logos.cjs .\dist\RustChrome --verify
node .\tests\branding.cjs .\dist\RustChrome
```

Le test du moteur utilise une page locale et un profil temporaire sans extension. Il ne valide pas les raccourcis de la session Windows en cours. Les contrôles RustPilot ont reconnu les deux emplacements d’installation sur des copies isolées. Les profils et les formats de synchronisation conservent leurs identifiants historiques. Les mentions d’origine des licences restent intactes.

### Contrôle de partage

Le premier lanceur local contenait 501 chemins provenant de dépendances Rust et un chemin vers le dossier du projet. Les options de compilation de la seconde copie remplacent les premiers par des chemins génériques. Le lanceur déduit maintenant le répertoire de développement à partir de sa position sur le disque. Les tests de la version optimisée ont réussi après ce changement.

Sur les 317 fichiers contrôlés, seul le lanceur diffère de la première copie. La recherche du nom de compte local et du chemin de profil en UTF-8 et UTF-16LE ne renvoie aucune correspondance dans la seconde copie. Le test d’installation par compilation vérifie également le rejet des dossiers de sauvegarde et des fichiers inattendus. Les rapports historiques ci-dessous concernent les versions antérieures.

---

# Sillage 0.4.3 · Vérifications du 27 décembre 2026

Windows 11 Professionnel x64, système 10.0.26200. Chromium 159.0.8154.113 x64 fourni avec l’application. Référence fonctionnelle choisie pour le projet, Google Chrome de bureau. Cette version de développement ne couvre pas tous ses services.

[Accueil](docs/images/accueil.png) · [Espaces](docs/images/espaces.png) · [Personnalisation](docs/images/personnalisation.png) · [Comptes](docs/Profils.png) · [Configuration Google](docs/Google.png) · [Compte de test simulé](docs/Google-test.png) · [Performances](docs/Performances.png) · [Lecture hors ligne](docs/Lecture.png)

## Navigation et mémoire du 27 décembre 2026

Le [nouveau comparatif](docs/Comparatif-Edge-Sillage-Navigation.html) et ses [données](docs/Comparatif-Edge-Sillage-Navigation.json) utilisent la version locale déjà optimisée pour la synchronisation, figée avant cette série. La [variante expérimentale](docs/Comparatif-Edge-Sillage-Navigation-Variante.html) possède ses propres passages Edge et Sillage de référence. Les deux séries restent séparées.

Les profils temporaires n'importent aucun compte. Les deux lanceurs de test communiquent avec des hôtes RustPilot distincts. Les deux copies de l’extension 0.4.3.2 sont identiques après normalisation de ce nom. La référence du lanceur installé porte l’empreinte SHA-256 `DFCD92F8FB484E79E73393BAA428B87AF349A783E419A9C96D9210AEE03B081F`. La comparaison gèle le moteur Chromium et l’extension pour isoler les modifications de `src/performance.rs`. Les travaux simultanés sur l’accueil et la vérification des mises à jour restent séparés de la livraison locale.

Le PC utilise un Ryzen 5 5600X, 32 Gio de RAM, une GeForce RTX 3080 Ti et le mode d’alimentation Windows « Utilisation normale ». Chaque série alterne trois ordres de passage. La RAM privée résidente est la somme des processus, hôte Rust inclus, et exclut les pages partagées. Le banc vérifie les URL et l’absence d’onglets déchargés avant et après les relevés. Les différences de visibilité et de charge limitent l’interprétation des temps, surtout pour les calculs dans l’onglet sélectionné.

Le mode léger garde quatre processus de rendu comme cible indicative jusqu’à sept processeurs logiques, six de huit à treize, sept de quatorze à quinze et huit à partir de seize. Chromium peut dépasser cette cible. Le mode standard reste inchangé. Le lanceur demande un démarrage plus tôt du traitement HTML principal et un document vide initial plus simple. Voir le [traitement du premier bloc dans Blink](https://chromium.googlesource.com/chromium/src/+/refs/tags/159.0.8154.113/third_party/blink/renderer/core/html/parser/html_document_parser.cc#1908), [l’initialisation du document](https://chromium.googlesource.com/chromium/src/+/refs/tags/159.0.8154.113/third_party/blink/renderer/core/loader/document_loader.cc#2233) et les [options V8 de cette version](https://chromium.googlesource.com/v8/v8/+/ac27cdef9f6b34eb0df0842974001cc4fcca4dbc/src/flags/flag-definitions.h).

La version locale retenue, `r3light`, réduit de 10,9 % la RAM du lot d’un même site face à la version initiale de Sillage et de 47,3 % face à Edge. La RAM du lot multisite augmente de 1,4 % face à Sillage initial et baisse de 25,1 % face à Edge. Face à Sillage initial, les chargements par page des deux lots sont plus courts de 8,8 % et 8,0 %. Sur dix sites, l’écart de 0,1 % face à Edge ne permet pas de départager les navigateurs. Un seul cycle complet de cette série permet de comparer les durées des trois onglets sélectionnés à visibilité identique.

La variante `r3lean` impose en plus `--memory-saver-mode` à V8. Elle réduit la RAM face à Edge dans les quatre scénarios mais les chargements groupés sont plus longs que sur le Sillage de référence de cette série, de 13,1 % et 6,6 %. Un chargement a pris 19,41 s dont 18,96 s avant le début de la requête. La cause reste indéterminée. La variante est écartée.

Le lanceur installé après cette série avait pour empreinte SHA-256 `3AA2D4F472AFD348986870E9837A2A02B1AD130ABD6C79F2AA0EE46A95E10CB2`. Les 38 tests Rust de la livraison locale et les 39 tests Rust des sources de cette série sont passés, ainsi que les 31 tests JavaScript sélectionnés. Les deux vérifications Clippy se sont terminées sans avertissement.

Les deux premières commandes ci-dessous ouvrent des navigateurs de test. Pour de nouvelles mesures, utiliser un environnement Windows de test isolé du bureau de l’utilisateur. Les copies locales se trouvent dans `.cache/light-r3base`, `.cache/light-r3light` et `.cache/light-r3lean`. Le script `tests/light-build.ps1` peut construire une copie depuis les sources de chaque version avec le libellé correspondant dans un cache vierge.

```powershell
node tests/edge-sillage.cjs 3 --navigation
node tests/edge-sillage.cjs 3 --navigation --candidate=r3lean
node tests/edge-navigation-report.cjs ".cache/edge-sillage-1798387941175.json"
node tests/edge-navigation-report.cjs ".cache/edge-sillage-1798389254696.json" --variant
node --test tests/edge-navigation-report.test.cjs
```

Les deux commandes de génération reproduisent les rapports de cette série. Pour analyser une nouvelle exécution, employer les chemins JSON qu’elle affiche.

## Comparatif historique à trois versions

Le [rapport de mesures locales](docs/Comparatif-Edge-Sillage-Rust.html) et les [relevés détaillés](docs/Comparatif-Edge-Sillage-Rust.json) comparent Edge, la version de Sillage installée avant la modification et le nouveau binaire Rust. Les deux versions de Sillage utilisent le mode léger et le même moteur. Le [premier comparatif](docs/Comparatif-Edge-Sillage.html) est archivé séparément. Le nouveau banc laisse le serveur HTTP répondre pendant les commandes RustPilot et contrôle la visibilité pendant les calculs.

Le lanceur ajuste les délais de récupération de mémoire de V8. Il adapte au processeur de la machine les tâches de compilation et le nombre cible de processus de rendu. Jusqu’à sept processeurs logiques il garde le regroupement par site et une cible de quatre processus. De huit à onze, la cible passe à six et dès douze, à huit. Chromium peut alors répartir les pages d’un même site sur plusieurs processus. Ces limites sont indicatives pour maintenir l’isolation des sites.

Le mode léger limite à une entrée le cache de retour rapide et reporte des préchargements de l’interface. Les pages plus anciennes peuvent se recharger, avec perte possible de l’état non enregistré par la page. Le mode standard conserve les réglages par défaut du moteur. L’accueil charge le fond photographique uniquement lorsqu’il est utile. Les commandes de mesure de RustPilot passent directement par l’hôte Rust connecté.

Pour reproduire les essais sous Windows, utiliser une installation locale fermée, le moteur correspondant, RustPilot, Node 22 ou plus récent et le binaire compilé dans `.cache/gnu/release`. La référence de départ dans `.cache/bench-reference` contient l’ancien `Sillage.exe` et le dossier `extension` associé. Ne jamais y copier un profil. Le banc lance Sillage exclusivement via RustPilot et emploie des copies de test distinctes.

```powershell
node tests/edge-sillage.cjs 3 --trio
# Passer au générateur le chemin JSON affiché, puis les éventuels passages supplémentaires dans l’ordre.
node tests/edge-report.cjs ".cache/edge-sillage-<horodatage>.json"
```

Le rapport vérifie les empreintes des configurations entre les séries, les résultats des calculs et les médianes de chaque passage. Les statistiques RAM comparent les ensembles de travail privés. Les colonnes de mémoire engagée correspondent au compteur distinct « Private Bytes ». Les données de chaque passage restent accessibles dans le JSON.

### Résultats de l’installation locale

Sur les trois cycles prévus, deux ont abouti. Une session indépendante de Sillage a été détectée avant la fin du troisième. Le résultat Edge sans contrepartie figure dans `unmatched`. Le premier cycle respecte le seuil de charge de 70 % et la visibilité identique des pages. Le deuxième dépasse le seuil durant le passage d’Edge et présente des différences de visibilité avec la version antérieure. Le rapport donne aussi les résultats bruts de ce deuxième cycle.

Dans les deux cycles terminés, Sillage optimisé occupe moins de RAM privée qu’Edge dans les trois configurations. Les durées de chargement en onglet unique changent de classement selon le passage. Les temps de calcul sur pages masquées ne suffisent pas pour conclure sur la fluidité de pages visibles.

La compilation de production a passé les 33 tests Rust, les 22 tests JavaScript de l’accueil et des catégories ainsi que Clippy. Les fichiers installés correspondent à la version testée. L’installateur 0.4.3 existant reste celui de la version précédente.

Le [diagnostic de navigation](tests/history-light.cjs) vérifie séparément les retours par RustPilot. Les essais ont utilisé des copies avec un nom d’hôte natif dédié pour préserver la session active. Sur les deux versions, les trois pages locales successives ont augmenté la longueur de l’historique de 3 à 5. La première commande `tabs.back` a échoué dans les deux cas avec `Cannot find a next page in history.`. Les retours et avances successifs restent à vérifier.

## Le mode léger · mesures historiques

Le lanceur Rust applique le préréglage au lancement complet, puis se termine. Les commandes locales passent par un hôte Rust de courte durée. Le panneau lit les compteurs Windows au moment de la demande. Les alertes automatiques de synchronisation, de veille et de vérification du moteur sont désactivées tant que l’utilisateur ne les a pas choisies. L’horloge ne tourne que sur l’accueil visible, à la minute. Les panneaux sont chargés à la demande.

| Profil déjà ouvert une fois | Processus standard → léger | Dont rendu | Mémoire privée standard → léger | Écart |
|---|---:|---:|---:|---:|
| Un nouvel onglet | 9 → 10 | 4 → 4 | 401,7 → 397,3 Mio | −1,1 % |
| Accueil et dix pages du même site | 19 → 10 | 14 → 4 | 637,2 → 451,1 Mio | −29,2 % |
| Accueil et dix sites distincts | 19 → 19 | 14 → 13 | 617,1 → 597,6 Mio | −3,2 % |

Ces chiffres datent de la version 0.3.0. Ce sont les médianes de trois paires d’essais alternés, sur des pages textuelles hébergées localement. Les octets privés incluent les pages non résidentes. La mémoire réellement occupée en RAM varie. Le délai médian d’apparition du titre de l’accueil est passé de 1,77 à 2,07 secondes, avec une forte dispersion. Aucune accélération du démarrage n’est établie. La dernière variante graphique Full HD a été ajoutée après cette comparaison. [Données et protocole complet](docs/performances.json)

Ces essais utilisaient `--disable-background-mode`, `--process-per-site` et `--renderer-process-limit=4`. La limite est indicative. Les sites distincts, extensions et services du navigateur peuvent nécessiter d’autres processus. Le [modèle de processus Chromium](https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md) décrit ce compromis et les limites de la réutilisation. Les onglets d’un même site peuvent se ralentir mutuellement. Le mode standard reste disponible.

## Comptes et synchronisation

Depuis la version 0.4.0, Sillage propose un compte Google vérifié au sein du profil. Le test Chromium avec un fournisseur simulé couvre la configuration, le rejet d’une adresse d’autorisation incorrecte, l’annulation, le retour de l’adresse vérifiée, la sélection des favoris, du coffre et des onglets, les données reçues, le blocage en cas de changement d’identité et la déconnexion. Les huit raccourcis vers les services restent disponibles. Les tests de la version 0.3.0 atteignaient seulement les formulaires web.

Avec le processus Rust réel, un client de bureau fictif et un profil jetable, les tests ont vérifié le lancement de la demande d’autorisation, PKCE, le rejet d’un mauvais état, un refus sur la boucle locale et l’absence de connexion après refus. Le client de bureau a d’abord été configuré en mode test, puis conservé pour le passage en production. La console Google confirme l’activation de Google Drive API. Elle classe les trois autorisations `openid`, `userinfo.email` et `drive.appdata` comme non sensibles. La validation après saisie et consentement, puis la synchronisation directe sur deux PC, restent à réaliser par le titulaire du compte. Aucun test automatisé ne saisit d’identifiant chez Google.

Le client local chiffré par DPAPI est détecté au démarrage même sur un profil neuf. Le paquet et l’archive des sources n’en contiennent aucune copie. Les paramètres génériques restent indépendants des jetons de chaque profil. Le test du port natif couvre aussi la fermeture du canal pendant l’attente du retour OAuth.

Les essais d’import ont utilisé des données fictives. Les sélecteurs Windows ont ouvert un fichier Bookmarks, le JSON du client de bureau et un CSV de mots de passe. Le refus et l’annulation n’ont pas créé de coffre. Après accord, une fiche a été chiffrée, un doublon, deux lignes en conflit et une entrée incompatible ont été écartés. Le parcours HTML, la hiérarchie des dossiers, les liens privés, les exports de l’extension facultative et leur réimport ont été vérifiés dans Chromium. Les différentes versions possibles de Google Takeout ne sont pas toutes couvertes.

La synchronisation de Sillage est distincte de ces sessions web et de Chrome Sync. Les [API privées de Google](https://blog.chromium.org/2021/01/limiting-private-api-availability-in.html?hl=en) ne sont pas un service inclus dans un navigateur tiers. Les applications OAuth de bureau sont configurables dans les options avancées. Les clients de production ne sont pas fournis. Les tests hors ligne de configuration utilisent des valeurs factices.

Deux dossiers réels ont été reliés par le sélecteur Windows. Les tests Rust ont vérifié le chiffrement, la restauration avec clé sur un second profil, les pannes et les conflits. Le test d’association de l’interface utilise un pont natif simulé. Le logiciel de réplication Google Drive ou OneDrive sur deux PC et les échanges OAuth après consentement restent à valider. Le succès d’une écriture dans un dossier ne garantit pas son arrivée sur une autre machine. [Détails et récupération](cloud/README.md)

| Sélection | Ce qui circule |
|---|---|
| Favoris | Arborescence, ajout, rapprochement des renommages et retraits par empreinte. Les exemplaires déjà présents sur un autre PC ne sont pas effacés à distance |
| Historique | URL manquantes ajoutées à la date d’import et protection contre la réimportation des retraits connus. Les fenêtres privées sont exclues |
| Identifiants et remplissage | Deux choix distincts limités aux fiches saisies ou importées dans le coffre Sillage. Le gestionnaire intégré de Chromium conserve ses propres données |
| Extensions | Liste de réinstallation. Autorisations et paramètres de chaque extension restent locaux |
| Paramètres | Réglages d’accueil Sillage et conservation de la copie locale précédente |
| Onglets | Liste distante de pages à rouvrir. Les groupes, fenêtres et épingles sont restaurés dans les espaces locaux |

## Résultats techniques

- **75 tests automatisés réussis** hors scénarios de navigateur. 29 pour l’application Rust, 21 pour les fournisseurs et le chiffrement, 4 pour le module de mise à jour et 21 pour les catégories JavaScript. Clippy strict sur les trois modules Rust.
- **Onglets et espaces**. Deux fenêtres, ordre, groupe rose replié, épingle, onglet actif, édition, filtre des URL sensibles et gestion des doublons. Compatibilité des anciens espaces. Mise en veille et rechargement d’un onglet de test. Vérification de l’alarme facultative.
- **Coffre**. Création, modification, suppression, génération de mot de passe, masquage et remplissage contrôlé sur pages HTTPS de test. Aucun envoi de formulaire. L’identifiant n’a pas été proposé à une autre origine.
- **Lecture**. Extraction du texte sans reprendre le HTML actif ni les champs, conservation hors ligne après arrêt du serveur, style persistant, suppression, trois voix locales détectées. Pas d’écoute validée. Chargement du modèle local de traduction interrompu au bout de 25 secondes. L’envoi à Google Traduction demande confirmation.
- **Outils de page**. Ouverture via l’action de l’extension, zoom, liste de lecture Chromium, création de code QR, capture, recadrage et export PNG. Le test utilise un profil isolé avec une option de débogage absente du lanceur.
- **Web**. HTTPS 200 sur example.com et le site Rust en français, téléchargement identique, navigation privée dans un contexte distinct. Le Chrome Web Store a affiché le consentement Google. L’installation d’une extension tierce depuis le Store n’a pas été testée automatiquement.
- **Compatibilité du moteur**. WebRTC local avec son et vidéo synthétiques, canal de données, enregistrement et décodage WebM VP8/Opus et MP4 H.264/AAC. Page hors ligne via service worker, contrôle d’éligibilité PWA sans installation, impression PDF et vérification du rendu dans le lecteur intégré. L’API Widevine a renvoyé `NotSupportedError` en mode sans interface. La [licence Widevine](https://developers.google.com/widevine/drm/overview) n’est pas incluse.
- **Migrations**. Passage de 0.1.0 à 0.2.0, de 0.2.0 à 0.3.0, de 0.3.0 à 0.4.0, de 0.4.0 à 0.4.1, de 0.4.1 à 0.4.2 puis de 0.4.2 à 0.4.3 sur profils fictifs. Identité locale, favori, moteur, réglages, choix de synchronisation et autorisations de l’extension contrôlés.

## Installateur et migration

Sur Windows 11, la mise à jour de 0.4.2 à 0.4.3 a conservé la configuration du client OAuth de bureau. Son empreinte avant et après la dernière mise à jour est identique. Le registre de désinstallation, le manifeste de l’extension et le lanceur indiquent tous la version 0.4.3. Le journal d’installation est conservé localement dans `dist/Installation-0.4.3.txt`.

L’installateur 0.4.3 de 214 249 145 octets a pour empreinte SHA-256 `6879b1a3dbf642830df2c24ae4549d14f6fdd200ca761edb9b95c7b9215cc3b2`. Les 308 fichiers applicatifs représentent 471 138 403 octets, hors profils, configuration personnelle et mises à jour de composants. Chaque fichier extrait de l’installateur puis installé a été vérifié par SHA-256.

Dans un profil Chromium vierge de la version installée, le bouton « Connexion Google » a ouvert le formulaire officiel sur accounts.google.com. Le test a fermé cet onglet, cliqué sur « Réessayer » et rouvert le formulaire dans le même profil. Les deux annulations ont laissé le profil déconnecté. Aucune adresse n’a été saisie. Une réinitialisation intermittente de la connexion locale a été observée lors des essais de refus. Depuis la correction du traitement des réponses HTTP, le paquet 0.4.3 a passé 36 essais consécutifs de refus et d’annulation ainsi que cinq séries de 30 requêtes à état incorrect suivies d’un refus valide. L’accès réel à Drive après consentement reste à tester.

## Google OAuth en production

Le 27 décembre 2026, Google Auth Platform a confirmé « En production » et « Externe » pour le projet Sillage. Google a validé le site dans Search Console et confirmé que la marque est validée et visible par les utilisateurs. Le centre de validation n’exige aucune vérification supplémentaire des accès aux données. Le site publie uniquement la [présentation du navigateur](https://sillage.swirlingcycle.chatgpt.site/) et la [politique de confidentialité](https://sillage.swirlingcycle.chatgpt.site/confidentialite/) avec leurs ressources. Les deux pages répondent en HTTPS sans connexion.

Le formulaire officiel Google a affiché le nom « Sillage » après publication. Le test a permis une deuxième tentative après annulation. La demande contient `access_type=offline`. Rust utilise le jeton de renouvellement lors des échanges. La [limite de sept jours](https://developers.google.com/identity/protocols/oauth2?hl=fr#expiration) du mode test ne s’applique plus aux nouvelles autorisations. Un ancien accès délivré en mode test peut nécessiter une nouvelle connexion. Le renouvellement d’une session réelle sur plusieurs jours reste à vérifier.

## Diffusion

L’installateur est destiné à une installation par utilisateur. Son empreinte SHA-256 est fournie à côté du fichier. La comparaison du moteur avec GitHub est facultative. Le canal signé de mises à jour de Sillage reste inactif. Avant diffusion publique, il reste notamment à vérifier Windows 10, la signature Authenticode, les droits de redistribution et des codecs, le canal de sécurité, l’accessibilité, la reprise après incident, Windows Hello, les paiements, l’import depuis chaque navigateur et les cas réels de visioconférence. L’installateur Windows n’a pas été diffusé publiquement.

## Rejouer les tests

Préparer les dépendances décrites dans le [README](README.md). Utiliser un compte Windows de test. L’enregistrement de l’hôte sélectionne la copie utilisée pour les messages natifs dans le compte courant. Les profils Playwright sont temporaires. Vérifier l’archive avant le premier démarrage du moteur, qui peut télécharger un dictionnaire dans son dossier.

```powershell
. .\tools\Gnu.ps1
cargo test --release --locked
cargo test --release --locked --manifest-path cloud/Cargo.toml
cargo test --release --locked --manifest-path packaging/update/Cargo.toml
node --test tests/categories/categories.test.mjs
pwsh -NoProfile -File .\packaging\Verify-Setup.ps1
$env:SILLAGE_BUNDLE="$env:LOCALAPPDATA\Programs\Sillage"
Start-Process -FilePath "$env:SILLAGE_BUNDLE\Sillage.exe" -ArgumentList '--register-host' -Wait -WindowStyle Hidden
node tests/startup.cjs
# Avec un client de bureau configuré à côté du lanceur installé
node tests/google-start.cjs --online --brand
node tests/oauth-port.cjs "$env:SILLAGE_BUNDLE" --stress
foreach ($test in 'browser','accounts','google','oauth-port','migrate','password-import','profiles','tools','web','compat','spaces/workspaces') {
    node "tests/$test.cjs" "$env:SILLAGE_BUNDLE"
}
pwsh -NoProfile -File tests/import-picker.ps1 "$env:SILLAGE_BUNDLE\Sillage.exe"
pwsh -NoProfile -File tests/picker.ps1 "$env:SILLAGE_BUNDLE\Sillage.exe"
$env:SILLAGE_PERF_WARM='1'
$env:SILLAGE_PERF_MULTI='1'
$env:SILLAGE_PERF_PAIRS='3'
node tests/perf.cjs .
```
