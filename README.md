# <img src="extension/mark.svg" width="40" height="40" alt="" align="absmiddle"> RustChrome

<!-- rustapps-community -->
[English](README.en.md) · [Site officiel](https://devnsanchez.github.io/RustApps/#RustChrome) · [Discussions](https://github.com/devnsanchez/RustApps/discussions) · [Signaler un bug](https://github.com/devnsanchez/RustChrome/issues/new?template=bug.md) · [Contribuer](CONTRIBUTING.md)
<!-- /rustapps-community -->

RustChrome est un **navigateur basé sur Chromium pour Windows 10 et 11 x64**. Enregistrez les fenêtres, les groupes d’onglets et les pages épinglées d’un projet dans un espace. Vous pourrez tout rouvrir ensemble. La navigation fonctionne sans compte.

[Mes espaces](#espaces-et-personnalisation) · [Installation](#installation-et-mises-à-jour) · [Guide pratique](LIRE-MOI.txt) · [Performances](#performances-face-à-microsoft-edge)

![Nouvel onglet RustChrome avec le fond Fjord, le bouton Mes espaces, la recherche et les raccourcis](docs/apercus/nouvel-onglet.png)

*Nouvel onglet de démonstration avec le fond Fjord. **Mes espaces** se trouve en haut à gauche. **Personnaliser**, en bas à droite, permet de modifier le fond, les raccourcis et le moteur de recherche.*

> **[Version stable 1.0.6 pour Windows x64](https://github.com/devnsanchez/RustChrome/releases/tag/windows-bee1e64559d5d85072648b4c9bcb1a9cd101275a)** · Installateur non signé. Vérifiez le SHA-256 indiqué sur la page de téléchargement. En cas d’alerte, arrêtez l’installation et gardez les protections Windows actives. Pour passer par RustApps, utilisez une version de l’assistant qui reconnaît ce fichier.
>
> Les [essais sur Windows Server 2025 x64](https://github.com/devnsanchez/RustChrome/actions/runs/53143625013) ont validé l’installation neuve et les deux chemins de mise à niveau depuis la 1.0.5. Les 24 fichiers témoins de deux profils fictifs ont été conservés à chaque mise à niveau. La durée des connexions réelles dépend des sites. [Sécurité](SECURITY.md) · [Données personnelles](PRIVACY.md)

## Interface Fjord

Ouvrez **Menu Fjord** sur l’accueil pour accéder à **Mon profil**, aux favoris, aux téléchargements et aux espaces. Depuis un site, utilisez **Alt + Maj + S** ou épinglez la boussole **RustChrome** dans **Extensions**. [Découvrir Fjord](docs/Identite-Fjord.md)

## Espaces et personnalisation

1. Ouvrez les pages de votre projet, puis choisissez **Mes espaces → Enregistrer ces onglets**.
2. Donnez un nom à l’espace, par exemple *Voyage à Copenhague*. Vous pouvez ensuite rechercher un onglet par son titre ou son adresse.
3. Choisissez **Rouvrir les 2 fenêtres** pour reprendre le projet de cet exemple.

| Thème sombre | Thème clair |
|:---:|:---:|
| ![Volet sombre des espaces Voyage à Copenhague et Atelier photo](docs/apercus/espaces-sombre.png) | ![Volet clair pour rechercher un onglet ou rouvrir les fenêtres d’un espace](docs/apercus/espaces-clair.png) |

*Deux présentations du même espace de démonstration. Chaque projet regroupe ici huit onglets dans deux fenêtres.*

Pour garder le texte d’un article sur ce PC, ouvrez la page et utilisez **Alt + Maj + S → Mode lecture → Conserver hors ligne**.

## Nouveautés de la version 1.0.6

Le bouton **Mode IA** de Google a disparu de la barre d’adresse et du panneau de suggestions sur les deux moteurs. RustChrome désactive les raccourcis intégrés vers ce mode et conserve votre moteur de recherche. Vous pouvez toujours utiliser Google sur le Web.

## Version 1.0.5

Le bouton à trois points disparaît de la barre d’adresse, même lorsque la boussole est détachée. Le champ d’adresse récupère la place libre. Si le navigateur signale une alerte, un indicateur apparaît. **Alt + F** ouvre les commandes système.

## Version 1.0.4

Au démarrage normal, RustChrome ouvre son accueil local. Une boussole en 3D apparaît avec un son bref. Désactivez le son ou l’animation dans **Réglages → Démarrage et fermeture**. Les deux effets respectent la réduction des animations de Windows. Un lien ouvert depuis Windows et les onglets restaurés depuis la zone de notification gardent leur destination. Vos moteurs de recherche et vos données de navigation sont conservés.

## Version 1.0.1

La boussole identifie le nouvel onglet et les pages internes de RustChrome. Dans le menu de l’accueil, **Mes espaces**, **Liste de lecture** et **Personnaliser** sont regroupés en haut. La loupe ouvre le choix du moteur de recherche. Le réglage **Mon profil → Raccourci de l’accueil** permet de masquer le bouton de connexion ou de choisir un fournisseur.

Le démarrage utilise la page de nouvel onglet du navigateur. Les libellés de la barre d’adresse sont adaptés en français et en anglais. Le menu de fenêtre et la disposition de la barre d’adresse restent ceux du moteur Chromium dans cette version.

## Nouveautés de la version 1.0.0

Retrouvez un espace ou un onglet en saisissant un nom, une adresse ou un groupe dans **Mes espaces**. Les pages des espaces repliés sont chargées à la demande. Les liens de connexion sont mieux filtrés avant enregistrement ou synchronisation. Une vérification manuelle du moteur reste possible pendant un contrôle automatique.

La navigation en environnement isolé et la gestion des conflits de synchronisation restent à valider. Utilisez un profil de test pour ces essais.

## Performances face à Microsoft Edge

Avec **11 sites ouverts**, RustChrome a utilisé **25,1 % de RAM en moins** qu’Edge. Le temps de chargement par page était presque identique. Après sept navigations dans un seul onglet, RustChrome a utilisé **2,5 % de RAM en plus**.

| Mesure | RustChrome en mode léger | Microsoft Edge | Écart de RustChrome |
|:---|---:|---:|---:|
| RAM · première page | 208,6 Mio | 241,5 Mio | −13,6 % |
| RAM · un onglet après 7 navigations | 300,5 Mio | 293,2 Mio | +2,5 % |
| RAM · page initiale et 10 pages d’un autre site | 383,1 Mio | 727,5 Mio | **−47,3 %** |
| RAM · 11 sites distincts | 540,8 Mio | 722,1 Mio | **−25,1 %** |
| Chargement · onglet sélectionné (1 cycle) | 315,5 ms | 297,6 ms | +6,0 % |
| Chargement · onglet en arrière-plan | 319,2 ms | 349,9 ms | −8,8 % |
| Chargement par page · 10 pages du même site en arrière-plan | 422,6 ms | 489,1 ms | −13,6 % |
| Chargement par page · 10 sites en arrière-plan | 535,0 ms | 535,5 ms | −0,1 % |

Ces essais du 27 décembre 2026 portent sur des pages locales. Le tableau donne les médianes de **trois cycles**, sauf pour le chargement dans l’onglet sélectionné. Un seul cycle offrait alors une visibilité comparable. La RAM correspond à la mémoire privée résidente de tous les processus, hôte Rust compris. Les temps vont jusqu’à la fin de l’événement `load`. La charge du PC a varié au cours des essais.

<details>
<summary>Configuration, calculs et données de chaque passage</summary>

- Windows 11 Professionnel x64, Ryzen 5 5600X, 32 Gio de RAM, GeForce RTX 3080 Ti.
- RustChrome 0.4.3 en mode léger (`r3light`, moteur 159.0.8154.113) et Microsoft Edge 159.0.4402.78. Les essais utilisent des profils temporaires. Cette série précède le changement d’icône.
- L’écart compare les médianes avant arrondi, avec Edge comme référence. Une valeur négative indique moins de mémoire ou un chargement plus court.
- [Protocole et limites](VERIFICATION.md#navigation-et-mémoire-du-27-décembre-2026) · [Données JSON](docs/Comparatif-Edge-Sillage-Navigation.json) · [Rapport HTML à ouvrir localement](docs/Comparatif-Edge-Sillage-Navigation.html) · [Code du banc de mesure](tests/edge-sillage.cjs)

</details>

## Installation et mises à jour

Sauvegardez vos profils avant la mise à niveau. Quittez le navigateur, y compris depuis la zone de notification, puis ouvrez `RustChrome-Setup-1.0.6-x64.exe`. Les deux moteurs et l’extension sont inclus. [Versions publiées](https://github.com/devnsanchez/RustChrome/releases)

**Processus Windows**. Le lanceur, l’hôte de l’extension et les processus de navigation portent le nom `RustChrome.exe`. Le compteur de mémoire identifie le moteur par son chemin complet pour éviter de compter le lanceur.

Le [rapport de développement](VERIFICATION.md) documente les essais antérieurs sous Windows 11 Professionnel x64. Les essais de cette version sont indiqués en haut de page.

L’accueil et les outils utilisent les couleurs de la suite. Chromium adapte la couleur initiale des onglets sur les nouveaux profils et conserve les thèmes déjà choisis.

Au lancement normal puis toutes les six heures tant que le lanceur reste actif, RustPilot vérifie en arrière-plan si GitHub propose une nouvelle version stable de RustChrome. L’assistant ne s’affiche que si une mise à jour est disponible. L’assistant propose de mettre à jour le programme, son extension et le moteur. Sauvegardez vos profils avant de confirmer.

Dans **À propos et mises à jour**, choisissez **Mettre à jour RustChrome** pour ouvrir l’assistant RustPilot et confirmer l’installation. Si RustPilot est absent, [les versions sur GitHub](https://github.com/devnsanchez/RustChrome/releases) restent accessibles depuis ce même panneau. La vérification du moteur est indépendante.

## Utilisation

- Dans **Mon profil**, **Se connecter à Google** relie un compte vérifié au profil et ouvre les réglages Drive. L’autorisation s’effectue dans un onglet Google de la même fenêtre. Le client de bureau préconfiguré sur ce PC est chiffré par Windows et reste indépendant de l’installateur. Sur un autre PC, le sélecteur Windows permet d’importer le fichier JSON du client de bureau. Voir le [guide des comptes](cloud/README.md).
- **Importer depuis Chrome** fonctionne aussi sans connexion. Favoris HTML ou fichier Bookmarks, onglets enregistrés dans un dossier avec Ctrl + Maj + D ou transférés par [l’extension facultative](transfer/LIRE-MOI.txt), mots de passe CSV avec confirmation avant inscription dans le coffre. Supprimer le CSV après vérification. La synchronisation ultérieure ne concerne que les profils RustChrome explicitement reliés. Voir le [guide pratique](LIRE-MOI.txt).
- **Performances** affiche les compteurs Windows à la demande et permet de mettre des onglets en veille. En mode léger, le lanceur Rust adapte le nombre de processus au processeur du PC, accélère la récupération de mémoire JavaScript inutilisée et réduit le cache de navigation. Un retour de plusieurs pages peut demander un rechargement. Le changement de mode s’applique au prochain démarrage complet.
- **Alt + Maj + S** ouvre la lecture d’articles, la liste de lecture, la capture et son recadrage, les codes QR, la traduction et le remplissage volontaire du coffre sur les formulaires compatibles. La lecture hors ligne garde une copie texte dans le profil, distincte de la liste de liens du navigateur.
- **Accueil** propose six moteurs pour le champ central et des raccourcis personnalisables. La barre d’adresse a son propre moteur réglable dans les paramètres du navigateur.
- **Mes espaces** enregistre les onglets web ordinaires d’une ou plusieurs fenêtres et restaure groupes, épingles et onglets actifs. L’éditeur permet de réorganiser les fenêtres et d’écarter les doublons. L’espace peut être renommé ou supprimé. Les onglets internes, les fichiers locaux et les fenêtres privées sont exclus.
- **Mon profil** donne accès aux profils du navigateur, au coffre et aux réglages de synchronisation. Deux personnes utilisant le même compte Windows ne bénéficient pas d’une isolation de sécurité mutuelle.
- **Coffre RustChrome** conserve les identifiants HTTPS et coordonnées saisis ou importés volontairement. Il est séparé du gestionnaire intégré au moteur. Le générateur local produit 24 caractères. Les lectures et le remplissage nécessitent une action explicite. Le remplissage d’un identifiant vérifie l’origine HTTPS, le document et le formulaire, sans valider le formulaire. Les copies dans le presse-papiers Windows peuvent persister.
- **Menu** ouvre les fenêtres privées, outils d’import, favoris, historique, extensions et paramètres. Le [guide de démarrage](LIRE-MOI.txt) liste les raccourcis et les précautions.
- **Menu → Bloqueur de publicités** active ou désactive le filtrage pour le profil. Le module intégré utilise les règles réseau de Chromium et filtre les données du lecteur sur YouTube. Les règles sont fournies avec RustChrome. Après un changement, rechargez les pages ouvertes. Certains formats d’annonces peuvent encore passer.
- **Menu → Démarrage et fermeture** propose deux choix indépendants pour tous les profils du compte Windows, désactivés par défaut.
  - **Démarrer avec Windows** ouvre RustChrome à la connexion. Cette option inscrit le lanceur courant dans la clé de démarrage du compte. Elle préserve toute commande différente portant le même nom. Windows peut bloquer le lancement dans ses paramètres d’applications de démarrage.
  - **Fermer dans la zone de notification** laisse le lanceur actif une fois le moteur fermé normalement. Le navigateur conserve ses avertissements de fermeture. Les pages, appels et notifications des sites s’arrêtent. Un clic sur l’icône ou un lancement ordinaire demande au navigateur de restaurer les onglets disponibles de la dernière session normale. Le contenu non enregistré peut être perdu. Les sessions privées et invitées ne sont jamais restaurées. Le menu contextuel propose **Rouvrir RustChrome** et **Quitter RustChrome**. Pour une mise à jour, quitter aussi le lanceur. La commande de fermeture confirmée de RustPilot évite ce passage en arrière-plan.

## Composition

Le lanceur Rust démarre le moteur de navigation avec un répertoire de données dédié. Il conserve les extensions, les groupes d’onglets et l’isolation des processus. Aucun profil de Chrome ou Edge n’est utilisé au démarrage.

| Composant | Rôle |
|---|---|
| `src/main.rs`, `src/host.rs` | Lancement Windows, validation des URL, inscription de l’hôte et traitement des messages de l’extension RustChrome |
| `src/performance.rs`, `src/updates.rs` | Réglages de lancement, compteurs Windows à la demande et comparaison facultative de la version du moteur |
| `src/profiles.rs`, `src/records.rs` | Espaces et fiches protégés par DPAPI pour le compte Windows courant |
| `src/bookmarks.rs`, `src/password_import.rs`, `transfer/` | Sélection locale, vérification et import volontaire depuis Chrome |
| `src/sync.rs`, `cloud/` | Sélection des données, rapprochement des copies, autorisation OAuth avec PKCE, chiffrement et transport |
| `extension/` | Interface HTML, CSS et JavaScript, extension intégrée Manifest V3, commandes du navigateur et communication avec Rust |
| `packaging/` | Installation par utilisateur et assistant Rust pour un futur canal de mises à jour signées |
| `tests/` | Essais automatisés avec profils temporaires et données fictives |

### Emplacements et confidentialité

- Les données sont sous `%LOCALAPPDATA%\Sillage`. Le sous-dossier `Navigation` contient les profils de navigation. Les espaces et fiches sont liés à un identifiant conservé dans le profil. Avant de toucher à l’extension, utilisez **Mes espaces → Sauvegarde et récupération**. Un nouveau fichier protégé par Windows peut restituer les espaces enregistrés dans un profil vide, sur le même PC et sous le même compte Windows. Conservez une copie récente et renouvelez-la après une modification. La restauration ne relie pas le coffre et ne restaure aucune donnée de compte.
- Le manifeste `native.json` permet à l’extension intégrée de joindre l’exécutable Rust. L’hôte conserve son identifiant de messagerie native `fr.sillage.browser`. Entre deux copies sur le même compte Windows, le dernier lancement définit le chemin de l’hôte.
- Le programme d’installation propose RustChrome à Windows pour HTTP, HTTPS, HTM, HTML, MHT, MHTML et PDF. Il ne modifie pas le choix du navigateur par défaut. La désinstallation préserve les profils.
- Les recherches du champ central sont envoyées au moteur sélectionné lorsque l’utilisateur valide une recherche. Les suggestions locales se fondent sur ses favoris et son historique. Le moteur et les services web ont leur propre comportement réseau.
- **Mon profil** permet de choisir un ou deux dossiers chiffrés, y compris dans un répertoire répliqué par Google Drive ou OneDrive. Une application OAuth de bureau peut aussi être configurée par profil dans les options avancées. Sauvegarder chaque clé à part et lire le [guide des comptes](cloud/README.md). La connexion web ne donne pas accès à la synchronisation Chrome.
- Les comparaisons de version consultent l’API publique GitHub du moteur Hibbiki à la demande ou une fois par jour après activation. La comparaison se déclenche dès l’activation du suivi. La page À propos distingue le moteur actif, le dernier contrôle réussi, une vérification trop ancienne et un échec réseau. Aucun paquet n’est installé par cette comparaison. La fabrication vérifie la version stable et l’empreinte du moteur avant la création du paquet.
- **Mon profil → Configurer un deuxième PC** guide le choix d’un dossier synchronisé sans identifiant développeur. La clé reste à transmettre séparément et la synchronisation automatique reste facultative.
- La navigation est locale sans compte RustChrome. Aucune inscription OAuth de production, clé privée de signature ou autorisation cloud n’est incluse.

## Reproduire la version

La compilation utilise Rust stable GNU pour Windows x64, LLVM-MinGW, Node.js 24 et PowerShell 7. Le fichier Cargo.lock fixe les dépendances. Les illustrations et les icônes sont déjà présentes. Les commandes suivantes préparent la chaîne GNU sans changer la cible Rust globale.

```powershell
rustup toolchain install stable-x86_64-pc-windows-gnu --profile minimal --component clippy --no-self-update
pwsh.exe -NoProfile -File .\Build.ps1 -Gnu -Setup
```

Avec les outils Visual Studio, le SDK Windows et Rust MSVC, omettre `-Gnu`. L’option GNU place les outils et résultats sous `.cache`. Le script obtient le [moteur de compatibilité Hibbiki](https://github.com/Hibbiki/chromium-win64/releases/tag/v159.0.8154.113-r1739869) et le [moteur Fjord](docs/Identite-Fjord.md), vérifie leurs empreintes SHA-256, compile le lanceur stable et génère le dossier prêt à lancer. Le premier assemblage télécharge les outils de packaging. Une ancienne copie de travail de `dist/RustChrome` est conservée dans `.cache` à chaque nouvel assemblage. Les profils et secrets de l’utilisateur sont absents du programme d’installation.

Pour les tests d’interface et la régénération facultative du fond et des icônes, préparer les dépendances de développement dans le cache local.

```powershell
New-Item -ItemType Directory -Force .cache
Copy-Item tools/package.json,tools/package-lock.json -Destination .cache
npm.cmd ci --prefix .cache
```

Les utilitaires `tools/landscape.cjs`, `tools/icons.cjs` et `tools/glyphs.cjs` régénèrent les ressources depuis la racine du dépôt. Les licences du moteur et des icônes figurent dans `extension/licenses`, les mentions des composants tiers dans `chrome://credits`, celles des bibliothèques Rust dans `Licences-Rust.txt` du dossier assemblé.

Le dessin source de l’icône est [extension/mark.svg](extension/mark.svg). Après vérification de l’archive, `Build.ps1` applique les icônes, les métadonnées Windows et les libellés de navigation dans le dossier temporaire. Pour contrôler les ressources sans lancer le navigateur, utilisez la commande suivante.

```powershell
pwsh.exe -NoProfile -File .\tools\Set-EngineIcon.ps1 -Bundle .\dist\RustChrome -VerifyOnly
node .\tools\engine-logos.cjs .\dist\RustChrome --verify
```

## Préparer une distribution

Pour distribuer le navigateur, utilisez uniquement l’installateur vérifié et son fichier `.sha256`. Le dossier `dist` peut aussi contenir des sauvegardes locales. Les scripts de compilation remplacent les chemins absolus du poste par des chemins génériques dans les binaires Rust. Le contrôle `node tools/check-release-paths.cjs dist/RustChrome/RustChrome.exe` refuse les chemins locaux connus. L’installateur accepte uniquement les composants prévus du navigateur.

La [configuration de Google et Microsoft](cloud/README.md) et le [canal de mises à jour](packaging/README.md) relèvent de l’éditeur. Le [rapport de vérification](VERIFICATION.md) détaille les essais réalisés et leurs limites.

## Licence du code original

Le code original de devnsanchez dans ce projet est distribué sous [licence MIT](LICENSE). Conservez la mention de droit d’auteur et le texte de la licence dans les copies et les parties substantielles du logiciel.

Chromium, les bibliothèques, les extensions tierces et les ressources externes conservent leurs conditions et leurs notices. Voir aussi les [notices du navigateur](extension/licenses/). Les noms, marques, logos et éléments appartenant à des tiers ne sont pas couverts par cette autorisation.
