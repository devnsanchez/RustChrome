# Installation de RustChrome sous Windows x64

Le programme d’installation vise Windows 10 et 11 x64. Une installation neuve utilise `%LOCALAPPDATA%\Programs\RustChrome`. Une mise à niveau conserve le dossier existant `%LOCALAPPDATA%\Programs\Sillage` pour préserver le chemin de l’extension et la configuration locale. Les profils et les données de navigation restent dans `%LOCALAPPDATA%\Sillage`.

## Construire et vérifier

Le lanceur, la zone de notification, le moteur, l’assistant de mise à jour facultatif et l’installateur utilisent [RustChrome.ico](../extension/RustChrome.ico). À partir du [dessin original](../extension/mark.svg), `node tools/icons.cjs` produit cet ICO, les PNG des deux extensions et les [vignettes Windows](VisualElements). La commande `node tools/icons.cjs --check` les compare au dessin sans écrire. Après toute modification du dessin, régénérer ces fichiers depuis la racine du dépôt puis reconstruire le dossier de distribution avec `Build.ps1`. La mise à niveau remplace ces images sans déplacer le profil.

Lancer les commandes à la racine du dépôt sous Windows avec PowerShell 5.1 ou 7, `curl.exe` et `tar.exe`. Le dossier `dist\RustChrome` doit contenir l’application complète, y compris `RustChrome.exe`, `engine\Chrome-bin\RustChrome.exe`, `extension\manifest.json`, les ressources exécutables et les licences redistribuables. Fournir un dossier propre, sans clé privée, identifiant secret ou profil réel.

```powershell
powershell.exe -NoProfile -File .\packaging\Test-Setup.ps1
powershell.exe -NoProfile -File .\packaging\Build-Setup.ps1 -Fast
powershell.exe -NoProfile -File .\packaging\Verify-Setup.ps1
```

Le premier test utilise un petit jeu de fichiers distinct. L’option `-Fast` utilise Deflate. L’omettre pour compresser davantage avec LZMA. Les scripts récupèrent [NSIS 3.13](https://sourceforge.net/projects/nsis/files/NSIS%203/3.13/) et [7-Zip 26.06](https://github.com/ip7z/7zip/releases/tag/26.06) sous `packaging\.cache` et vérifient les empreintes SHA-256 publiées. Ils n’installent aucun de ces outils. La génération et les tests partagent ce cache, donc exécuter un seul assemblage à la fois.

Le résultat se trouve dans `dist\RustChrome-Setup-1.0.2-x64.exe` et son empreinte dans le fichier voisin `.sha256`. Pour une autre version, utiliser `-Version x.y.z` à la construction puis `-Installer chemin` pour la vérification. La vérification décompresse le programme sans l’exécuter et compare le SHA-256 de chaque fichier à celui du dossier source. Le fichier d’empreinte seul ne prouve pas l’identité de l’éditeur.

## Comportement prévu

- Un raccourci RustChrome apparaît dans le menu Démarrer. Le raccourci du bureau est facultatif. La mise à niveau remplace les anciens raccourcis et conserve le choix de démarrage automatique si la commande standard appartenait à cette installation.
- Le navigateur déclare la prise en charge de HTTP, HTTPS, HTM, HTML, MHT, MHTML et PDF sous le compte courant. L’utilisateur choisit son navigateur par défaut dans les paramètres Windows.
- Une version plus ancienne est refusée lorsque la version installée apparaît déjà dans le registre. Quitter le navigateur, y compris dans la zone de notification, avant la mise à jour ou la désinstallation.
- La désinstallation retire les fichiers explicitement livrés par cette version et les associations proposées par RustChrome. Le dossier de profil reste intact. Le manifeste de communication avec l’extension est retiré uniquement s’il pointe vers cette installation. Des fichiers d’anciennes versions du moteur peuvent subsister après un changement de version.
- L’outil local `Install-AfterClose.ps1` peut mettre à niveau les versions 0.4.3 à 0.4.5 vers RustChrome 0.4.6 dès que les exécutables sont libérés. Il exige l’empreinte SHA-256 du paquet et ne crée ni tâche planifiée ni service. L’option `-InspectOnly` contrôle les prérequis sans installer.
- Le mode silencieux est accessible avec `/S`. Aucun droit d’administrateur n’est demandé.

## Mises à jour signées

Sans configuration de distribution, le programme d’installation n’embarque pas l’assistant de mise à jour. Pour l’activer, le distributeur fournit au processus de compilation deux variables d’environnement.

| Variable | Contenu |
| --- | --- |
| `SILLAGE_UPDATE_URL` | URL HTTPS du manifeste signé `stable.json` |
| `SILLAGE_UPDATE_KEY` | Clé publique Ed25519 brute de 32 octets codée en Base64 standard |

La clé privée doit rester sur le poste de signature, à l’extérieur du dépôt. Avec les deux variables, `Build-Setup.ps1` compile et ajoute `RustChromeUpdate.exe`. Utiliser `Verify-Setup.ps1 -WithUpdater` pour contrôler aussi cet exécutable.

Après fermeture du navigateur, l’assistant vérifie le canal stable. Si aucune version plus récente n’est disponible, il attend 24 heures avant de vérifier à nouveau. Une installation interrompue pourra être retentée à la prochaine fermeture. Sa configuration est intégrée à la compilation. Il refuse tout manifeste non signé ou altéré, toute URL hors HTTPS, toute cible autre que Windows x64 stable et les versions identiques ou antérieures. L’installation silencieuse requiert la taille et l’empreinte SHA-256 de l’exécutable indiquées dans le manifeste signé.

Le distributeur signe les exécutables et le programme d’installation final avec son certificat Windows avant de produire le manifeste. La signature Ed25519 du manifeste et la signature Authenticode de l’éditeur Windows ont des rôles distincts. Aucune clé de production ni hébergement ne sont fournis.

Pour générer le manifeste localement, renseigner l’URL réelle de diffusion et le chemin hors dépôt d’une clé de signature Ed25519 au format PEM. `New-UpdateManifest.ps1` requiert OpenSSL 3 et vérifie que la clé privée correspond à `SILLAGE_UPDATE_KEY`. Le script crée `stable.json` près du programme d’installation et recalcule son empreinte sans publier de fichier.

```powershell
.\packaging\New-UpdateManifest.ps1 -Installer .\dist\RustChrome-Setup-1.0.2-x64.exe -InstallerUrl $urlDeDiffusion -SigningKey $cleDeSignature -OpenSSL $cheminOpenSSL
cargo test --locked --manifest-path .\packaging\update\Cargo.toml --target-dir .\packaging\.cache\target
cargo clippy --locked --manifest-path .\packaging\update\Cargo.toml --target-dir .\packaging\.cache\target --all-targets -- -D warnings
```

## Validation avant diffusion

Les contrôles statiques et la décompression ne valident pas les changements du système. Sur des comptes de test distincts sous Windows 10 et 11, vérifier une installation propre, les raccourcis, le démarrage, l’ouverture des URL et des documents, le maintien du navigateur par défaut, une mise à jour signée, l’interruption d’une installation, la réinstallation et la conservation des profils après désinstallation. Vérifier également le cas d’une copie portable utilisant encore le manifeste. Une installation interrompue peut nécessiter de relancer le programme d’installation.
