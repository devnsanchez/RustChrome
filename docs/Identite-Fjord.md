# Interface Fjord de RustChrome

![Illustration du nouvel onglet et du menu sous la boussole](apercus/identite-fjord.svg)

*Aperçu de conception. Les libellés, les alertes et la taille du menu dépendent du profil, de la fenêtre et de Windows.*

## Utilisation

Dans RustChrome 1.0.2, ouvrez **Menu Fjord** en haut de l’accueil. Sur les sites, **Alt + Maj + S** donne accès à la recherche, aux espaces, à la liste de lecture et aux outils de la page. Pour garder ce menu à portée de main, épinglez la boussole RustChrome dans **Extensions**. Tapez **fjord** puis **Espace** dans la barre d’adresse et choisissez **menu**, **espaces**, **lecture**, **personnaliser** ou **profil**.

Avec le moteur Fjord, la boussole remplace aussi le bouton du menu système. Une alerte ou une mise à jour prioritaire peut remplacer ce symbole. La première ligne **RustChrome** ouvre tous les outils. Les trois raccourcis suivants ouvrent les espaces, la liste de lecture et les réglages de l’accueil dans un nouvel onglet. Les commandes d’impression, de recherche visuelle et de traduction sont regroupées dans **Outils de la page**.

Le champ d’adresse du nouvel onglet est vide et prêt à recevoir une recherche ou une adresse. Seuls l’accueil local et ses panneaux connus bénéficient de cet affichage. Les sites, les autres extensions, les avertissements de sécurité et le mode d’affichage de la source conservent leur traitement d’origine.

Le bouton à gauche de la recherche sur l’accueil ouvre le choix du moteur. La recherche de la barre d’adresse a son propre réglage dans **Personnaliser → Moteur de la barre d’adresse**. Le navigateur conserve les fournisseurs sélectionnés. **Mon profil → Raccourci de l’accueil** permet de choisir **Aucun**, **Google** ou **Microsoft**.

## Protection des profils de la version stable

Le raccourci et le lanceur restent les mêmes. Les deux moteurs utilisent Chromium 159.0.8154.113, le dossier `%LOCALAPPDATA%\Sillage\Navigation`, la même extension et l’hôte stable `fr.sillage.browser`. Le lanceur ne crée pas de copie du profil. Les favoris, le stockage des sites et le coffre restent à leur emplacement habituel. Le navigateur et chaque site conservent leurs règles de fin de session.

Un compte connecté **au navigateur Chromium** dépend du client OAuth de la compilation qui a créé la connexion. Il est distinct d’un site ouvert, de Google Drive ou de OneDrive. [Chromium restreint cette connexion](https://www.chromium.org/developers/how-tos/api-keys/#signing-in-to-chromium-is-restricted). Une compilation sans ce client peut retirer le compte dès la première ouverture du profil.

Avant le démarrage, le lanceur vérifie les indicateurs de l’ensemble des profils. Un compte ou un doute sur l’état des préférences entraîne le maintien du moteur Hibbiki au même chemin que dans la 1.0.1. Dans ce cas, le menu Fjord et les commandes locales sont disponibles, mais les trois points, le cadre des onglets et la barre d’adresse conservent leur présentation antérieure. Le choix vaut pour tout le dossier de navigation, puisque plusieurs profils peuvent partager un même processus. Le réglage **À propos et mises à jour** indique le moteur. Il n’est pas nécessaire de se déconnecter ou de réimporter des données.

## Construction de développement

Le script `tools/Build-Fjord.ps1` permet de recompiler le moteur et de créer un aperçu autonome sans installation. Cet aperçu utilise un dossier `RustChromeFjordPreview` et un hôte `fr.rustchrome.fjord` distincts. Il n’est pas destiné aux données personnelles. Le paquet stable construit par `Build.ps1` n’utilise ni ce lanceur ni cet hôte.

## Compilation et vérification

Utiliser PowerShell 7 sur Windows x64, avec les dépendances du projet, un environnement de compilation Chromium configuré, les outils de la révision synchronisée et un checkout indépendant situé dans `RustChromeFjord\src`. Le commit exact est fixé dans `tools/identity/prepare.py`. Les fichiers modifiés localement sont contrôlés avant l’application des changements. Aucun téléchargement du moteur ni lancement du navigateur ne fait partie de la commande de construction.

```powershell
$env:RUSTCHROME_CHROMIUM_SRC = 'D:\RustChromeFjord\src'
.\tools\Build-Fjord.ps1 -Source $env:RUSTCHROME_CHROMIUM_SRC -CheckOnly
python -B -X utf8 -m unittest discover -s tests -p 'test_*.py'
node --test (Get-ChildItem tests -File -Filter '*.test.*').FullName
cargo test --locked
cargo test --locked --features fjord-preview
.\tools\Build-Fjord.ps1 -Source $env:RUSTCHROME_CHROMIUM_SRC -Jobs 4
```

Le répertoire de sortie se trouve sous `dist\RustChrome-Fjord-…`. Garder tous les fichiers ensemble. L’exécutable à la racine est le lanceur Rust. La préparation du moteur et le test des sources ne suffisent pas à valider le rendu.

Le contrôle complémentaire `node tests/identity-home.cjs <dossier-de-test>` accepte une extraction du fournisseur dans `.cache\bundle-<identifiant>` ou le dossier de l’aperçu final dans `dist\RustChrome-Fjord-<identifiant>`. Il vérifie le nouvel onglet, le décodage des deux favicons et les quatre destinations dans un profil temporaire hors ligne. La copie de test de l’extension utilise un service de messages fictif, sans accès à l’hôte natif. Le test ne lance pas le lanceur Rust et ne vérifie pas le rendu des contrôles de la fenêtre.

## Assemblage de la stable

Pour reproduire le moteur natif, synchroniser [Chromium et ses dépendances](https://chromium.googlesource.com/chromium/src/+/d5259508ce2741a8a95a777bc5322901f84ffbf2/DEPS), dont [FFmpeg](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/69fcec9338cdd9f1c48ee80851c2edbb337328b7/) et [OpenH264](https://github.com/cisco/openh264/tree/1bca62311e447fd9c39fc93de2c4b96cd5ce971c). Les notices sont disponibles dans `chrome://credits/`. Les options multimédias de `tools/identity/args.gn` incluent la lecture H.264 et AAC. Aucune clé OAuth tierce ne fait partie des options de Fjord.

La dépendance technique [`fjord.7z`](https://github.com/devnsanchez/RustChrome/releases/tag/fjord-159.0.8154.113-8b27f020c25e) reprend le dossier `Chrome-bin` de l’archive `chrome.7z` générée par Chromium, avant personnalisation des ressources Windows. Extraire cette archive dans un dossier vide et recompresser uniquement `Chrome-bin` avec 7-Zip. La commande `node tools/identity/stage.cjs --pin <sortie-GN> <archive-fjord.7z>` vérifie les identifiants GRIT et les options GN et fournit le contenu de `engine-fjord.json`. Vérifier les sources, les licences, la confidentialité et l’archive extraite avant sa diffusion. Le nom de la préversion technique associe la version de Chromium et les douze premiers caractères de l’empreinte. La construction stable exige les 64 caractères et contrôle les ressources des deux moteurs.

Sur les lots extraits de test, utiliser les commandes suivantes sans installation ni accès au profil de l’utilisateur.

~~~powershell
node tests/identity-home.cjs .cache/rc102-extracted --compat
node tests/identity-home.cjs .cache/rc102-extracted --fjord
node tests/identity-upgrade.cjs .cache/rc101-extracted .cache/rc102-extracted
# Facultatif avec FFmpeg disponible dans le PATH
node tests/identity-media.cjs .cache/rc102-extracted
~~~

Ces essais utilisent des données fictives sans permission de messagerie native. Le dernier test décode une vidéo H.264 et une piste AAC silencieuse en mémoire. Ils ne valident pas la durée de vie des sessions réelles, la synchronisation en ligne ou le rendu des contrôles natifs de Windows.
