# RustChrome 1 · Aperçu Fjord

![Illustration du nouvel onglet et du menu sous la boussole](apercus/identite-fjord.svg)

*Aperçu de conception. Les libellés, les alertes et la taille du menu dépendent du profil, de la fenêtre et de Windows.*

## Utilisation

La boussole ouvre le menu du navigateur sur tous les sites. Une alerte ou une mise à jour prioritaire peut remplacer ce symbole. La première ligne **RustChrome** ouvre tous les outils. Les trois raccourcis suivants ouvrent les espaces, la liste de lecture et les réglages de l’accueil dans un nouvel onglet. Les commandes d’impression, de recherche visuelle et de traduction sont regroupées dans **Outils de la page**.

Le champ d’adresse du nouvel onglet est vide et prêt à recevoir une recherche ou une adresse. Seuls l’accueil local et ses panneaux connus bénéficient de cet affichage. Les sites, les autres extensions, les avertissements de sécurité et le mode d’affichage de la source conservent leur traitement d’origine.

Le bouton à gauche de la recherche sur l’accueil ouvre le choix du moteur. La recherche de la barre d’adresse a son propre réglage dans **Personnaliser → Moteur de la barre d’adresse**. Le navigateur conserve les fournisseurs sélectionnés. **Mon profil → Raccourci de l’accueil** permet de choisir **Aucun**, **Google** ou **Microsoft**.

## Deux constructions distinctes

- La commande habituelle `Build.ps1` utilise le moteur précompilé épinglé par `engine-release.json`. Elle intègre la correction du démarrage, les nouvelles adresses des icônes, les ressources localisées et les panneaux de l’accueil. Les composants C++ du navigateur restent ceux du fournisseur.
- `tools/Build-Fjord.ps1` compile les modifications de la barre, des onglets et du menu natif en plus de ces changements. Le lanceur de cet aperçu utilise le profil séparé `%LOCALAPPDATA%\RustChromeFjordPreview` et l’hôte `fr.rustchrome.fjord`. Le premier démarrage enregistre cet hôte dans le compte Windows. L’aperçu ne remplace ni le navigateur par défaut, ni les raccourcis, ni le canal de mise à jour de la version installée.

L’aperçu est réservé au développement local. Il ne faut pas y importer de données personnelles pour les essais. L’accueil continue d’utiliser l’extension fournie avec RustChrome. Le moteur provient du projet Chromium. Les services tiers gardent leur nom lorsqu’on les choisit.

## État de l’aperçu du 31 décembre 2026

Le moteur Chromium 159.0.8154.113 a été compilé pour Windows x64 avec les modifications de la barre d’adresse, des onglets et du menu. Les tests hors écran ont vérifié le titre, le décodage de la boussole en 16 et 32 pixels et les quatre panneaux de l’accueil à 390 et 1 440 pixels de large. Ils utilisent un profil temporaire et un service de messages fictif.

Le rendu des contrôles de la fenêtre, l’ouverture du menu depuis la boussole et les échanges avec l’hôte natif restent à valider en utilisation réelle. Le paquet local ne fait pas partie de l’installateur stable 1.0.1.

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
