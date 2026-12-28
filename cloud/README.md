# Synchronisation de Sillage sous Windows

Ce module Rust conserve un document chiffré par espace de synchronisation. Deux dossiers choisis dans Windows fonctionnent sans identifiants d’éditeur. Les connexions directes à Google Drive et OneDrive sont également disponibles après configuration de l’application auprès de chaque fournisseur. La sélection des catégories et la réconciliation entre profils relèvent de Sillage.

Les tests automatisés couvrent le coffre Windows, deux profils qui partagent un dossier temporaire et des fournisseurs OAuth simulés. **La connexion aux deux services et la réplication par leurs logiciels sur deux PC réels restent à valider.** Les autorisations de fichiers ne permettent pas de récupérer les profils de Chrome ou d’Edge.

## Utiliser un dossier sans identifiants d’éditeur

1. Dans **Mon profil**, choisir un dossier existant avec le sélecteur Windows. Pour un échange entre deux PC, sélectionner un dossier déjà répliqué par un logiciel comme OneDrive ou Google Drive pour ordinateur. Choisir un dossier local seul permet à plusieurs profils de ce PC de partager des données.
2. Sillage crée un sous-dossier `Sillage-Sync` et y écrit un premier fichier chiffré vide. Sauvegarder la clé de secours hors de ce dossier. Chaque dossier distinct reçoit une clé aléatoire indépendante.
3. Sélectionner les catégories à partager et lancer une synchronisation. Laisser le logiciel de réplication terminer le transfert avant de passer à l’autre PC. Le succès de Sillage confirme l’écriture locale.
4. Depuis l’autre profil ou PC, choisir le dossier déjà répliqué, importer la clé du premier profil, puis sélectionner les catégories souhaitées. Sillage vérifie la clé sur les fichiers existants avant de la conserver. **La perte de la clé et de toutes ses copies locales empêche la restauration.**
5. Pour ajouter un second espace, choisir un dossier différent. L’association facultative permet de rapprocher les catégories autorisées en passant par ce profil. Déconnecter un dossier retire sa liaison locale. Les documents chiffrés et la clé locale protégée par Windows sont conservés. Une nouvelle sélection explicite du même dossier sur le même profil peut réutiliser sa clé.

Le chemin complet reste dans le coffre Windows du profil. Sillage vérifie le chemin canonique, refuse les chemins relatifs ou UNC, la racine d’un lecteur et le répertoire des données du navigateur. Les deux emplacements d’un profil ne peuvent désigner le même espace. Le premier fichier chiffré sert d’identifiant stable. Une tentative de réutiliser les catégories d’un dossier remplacé échoue.

Chaque modification crée un nouveau fichier chiffré portant un numéro de révision et l’empreinte du contenu chiffré. Après écriture et relecture, Sillage conserve le document initial vide et les trois dernières révisions. Le nettoyage concerne uniquement des versions antérieures authentifiées et déjà prises en compte. Des copies plus anciennes peuvent subsister dans le dossier si le nettoyage échoue ou dans l’historique du service externe. Les suppressions des favoris et de l’historique se propagent par empreintes dans le document chiffré. Un renommage retire précisément l’ancien titre. Des titres concurrents différents sont conservés.

Le retour à une version antérieure déjà dépassée sur cet appareil, une copie endommagée ou deux branches concurrentes interrompent l’échange. Les deux branches restent sur disque. En cas de conflit, arrêter les échanges, conserver une sauvegarde des dossiers sur les deux appareils et vérifier d’abord que le logiciel externe a terminé la réplication. Une divergence persistante nécessite une réconciliation manuelle. Éviter de modifier le même dossier hors ligne depuis deux ordinateurs.

## Configuration des connexions directes Google et Microsoft

La connexion directe associe un profil local Sillage à un espace de stockage privé du fournisseur. Elle demande une application de bureau OAuth enregistrée. Si une configuration éditeur existe déjà, l’utilisateur peut directement choisir la connexion. Sinon, il peut saisir les paramètres de sa propre application dans **Mon profil**. Aucun fichier à éditer. La création d’une application auprès du fournisseur reste nécessaire dans ce second cas.

### Google Drive

1. Dans [Google Cloud](https://console.cloud.google.com/auth/clients), choisir son projet, activer l’API Google Drive et configurer l’écran de consentement. En mode test externe, ajouter le compte parmi les utilisateurs de test. L’autorisation Drive expire alors au bout de sept jours. [Règles du mode test](https://support.google.com/cloud/answer/15549945?hl=fr)
2. Créer un client OAuth de type [Application de bureau](https://developers.google.com/identity/protocols/oauth2/native-app?hl=fr) puis télécharger son fichier JSON. Conserver ce fichier dans un emplacement privé. Sillage utilise le retour local `http://127.0.0.1` avec un port libre.
3. Dans **Connexion Google**, cliquer sur **Importer le fichier JSON Google** et sélectionner le fichier avec le sélecteur Windows. Rust vérifie le bloc `installed`, lit l’ID du client et le paramètre facultatif `client_secret`, puis enregistre ces paramètres sous DPAPI. Le chemin du fichier, son contenu et le secret restent dans le processus natif. L’import ignore les adresses de services et de redirection du fichier. Les clients de type Web sont refusés.
4. Lancer la connexion, choisir le compte dans le nouvel onglet du même profil Sillage et contrôler les autorisations demandées. Google demande l’accès à l’identité et à l’adresse électronique avec les portées [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) `openid` et `email`, ainsi qu’au [dossier privé de l’application](https://developers.google.com/workspace/drive/api/guides/appdata?hl=fr) avec `drive.appdata`. Les autres fichiers de Drive restent hors de cette autorisation.
5. Si un document existe déjà, importer la clé de récupération de ce compte quand Sillage la demande. Pour un nouvel espace, Sillage prépare une clé aléatoire sur le PC. Sauvegarder cette clé à part et choisir les catégories de données à partager.

Après l’échange de code, Rust interroge le service HTTPS [UserInfo de Google](https://developers.google.com/identity/openid-connect/openid-connect#obtainuserinfo). La connexion exige un identifiant stable `sub`, une adresse électronique et l’indicateur `email_verified` à vrai. Chaque renouvellement du jeton confirme le même identifiant avant tout échange. Un changement d’adresse pour ce même compte conserve la liaison. Les jetons des anciennes versions dépourvus d’identité exigent une nouvelle connexion.

#### Publication Google et durée d’autorisation

L’état de publication concerne le projet Google Cloud. Conserver le client de bureau utilisé par les profils. Dans la fiche de marque, indiquer l’accueil public et la politique de confidentialité de Sillage, puis enregistrer le domaine demandé. Vérifier la propriété du site dans Search Console. Dans **Audience**, choisir **Publier l’application** et contrôler la mention **En production**. Consulter séparément le centre de validation pour savoir si la marque doit être validée. La diffusion de l’installateur Windows reste indépendante.

Sillage demande l’accès hors connexion. Lors d’un échange, Rust renouvelle le jeton et vérifie l’identité avant de lire ou d’écrire dans Drive. Aucun service Windows permanent n’est nécessaire. Le test `node tests/oauth-port.cjs dist/Sillage` vérifie la demande d’accès hors connexion avec un client fictif, sans accorder d’accès.

En production, les nouvelles autorisations échappent à la limite de sept jours du mode test. Si une ancienne autorisation expire, conserver la clé de secours et reconnecter une fois le même compte. Une révocation ou une longue période d’inactivité peut encore imposer une reconnexion. Voir les [règles de Google sur la durée des jetons](https://developers.google.com/identity/protocols/oauth2?hl=fr#expiration) et le [renouvellement sur ordinateur](https://developers.google.com/identity/protocols/oauth2/native-app?hl=fr#offline).

### OneDrive

1. Dans [Microsoft Entra](https://entra.microsoft.com/), enregistrer une application compatible avec les comptes Microsoft personnels. Sillage utilise le point d’accès `consumers`.
2. Dans les paramètres d’authentification, choisir la plateforme mobile et bureau avec `http://localhost` pour le navigateur système. Ajouter les autorisations déléguées `offline_access` et [Files.ReadWrite.AppFolder](https://learn.microsoft.com/fr-fr/graph/onedrive-sharepoint-appfolder). [Configuration des applications de bureau](https://learn.microsoft.com/fr-fr/entra/identity-platform/scenario-desktop-app-configuration)
3. Dans **Mon profil**, saisir l’ID d’application client de 36 caractères avec tirets. Sillage refuse les secrets Microsoft. Enregistrer puis autoriser l’application.

### Changement et suppression

Les paramètres personnels sont prioritaires et restent protégés par DPAPI pour chaque profil, chaque fournisseur et chaque utilisateur Windows. Ils ne sont jamais renvoyés dans le statut ni ajoutés au document synchronisé. Une déconnexion simple conserve la configuration. Enregistrer une nouvelle configuration ou supprimer une configuration personnelle retire aussi le jeton local de renouvellement. Il faut ensuite autoriser à nouveau le compte. La suppression rétablit les paramètres éditeur s’ils existent. La révocation globale de l’accès se fait auprès du fournisseur.

Changer d’application ou de compte peut ouvrir un espace de stockage distinct. Les clés Google sont séparées par profil, application et identifiant stable du compte. L’adresse et le `sub` sont conservés avec le jeton sous DPAPI jusqu’à la déconnexion. La clé de chaque compte reste protégée localement. Une reconnexion au même compte et à la même application permet de la retrouver. Pour Microsoft, la clé reste conservée par profil et fournisseur. Sauvegarder la clé de chaque espace avant tout remplacement. Pour retrouver les mêmes données sur un autre ordinateur, configurer la même application, autoriser le même compte et importer la clé de récupération correspondante.

### Configuration facultative de l’éditeur

Depuis la version 0.4.1, le fichier local `sillage-google.dpapi` placé à côté de l’exécutable permet à tous les profils Sillage du même utilisateur Windows de reconnaître le client OAuth de bureau. Chaque profil conserve son propre compte, ses jetons et sa clé. Ce fichier contient la configuration JSON de bureau au format `installed`, protégée par DPAPI utilisateur avec l’entropie UTF-8 `Sillage Google Desktop Client v1`. Il reste sur le PC pendant les mises à niveau. Ne pas le transférer ni l’inclure dans un paquet.

Le client personnel du profil est prioritaire. Viennent ensuite les variables d’environnement Google, puis la configuration DPAPI. Un fichier protégé présent mais illisible bloque le repli sur la configuration historique. Les paramètres Google de sources différentes ne sont jamais combinés.

Pour les installations plus anciennes, on peut renseigner les identifiants dans un fichier UTF-8 `sillage-cloud.json` à côté de l’exécutable Rust qui traite les messages natifs. Laisser vide le fournisseur non configuré.

```json
{
  "google_client_id": "",
  "google_client_secret": "",
  "microsoft_client_id": ""
}
```

Sans configuration personnelle, les variables d’environnement `SILLAGE_GOOGLE_CLIENT_ID`, `SILLAGE_GOOGLE_CLIENT_SECRET` et `SILLAGE_MICROSOFT_CLIENT_ID` ont priorité sur les champs correspondants du fichier. Une application native publique ne garantit aucune confidentialité de ces paramètres. Ne jamais distribuer un secret serveur, un mot de passe, un jeton ou une clé de récupération.

## Fonctionnement

La connexion utilise OAuth avec PKCE et un état aléatoire. L’autorisation s’ouvre dans un onglet ordinaire du profil Sillage demandeur. Seule la boucle locale IPv4 attend le retour du service, pendant trois minutes au maximum. Une annulation ou la fermeture du canal de communication interrompt cette attente. Le flux vérifie l’hôte, le chemin et l’état. Le code n’enregistre aucun jeton dans le journal.

Le jeton de renouvellement et la clé sont protégés par DPAPI pour l’utilisateur Windows, dans le sous-dossier `sillage-cloud` du répertoire que fournit l’hôte. Un verrou évite deux écritures concurrentes sur le même coffre. Chaque sauvegarde locale remplace le fichier précédent après écriture d’un fichier temporaire protégé.

Le document JSON est chiffré localement avec AES-256-GCM via la bibliothèque `ring`. Les formats SILLAGE utilisent une clé aléatoire de 32 octets et un nonce aléatoire de 12 octets par envoi. Le format v1 authentifie le nom du fournisseur. Les nouvelles écritures Google en v2 authentifient aussi une empreinte de l’identité stable. Les anciennes copies Google v1 restent lisibles si la clé correspond à la copie existante. Elles bénéficient du lien cryptographique au compte dès leur prochaine modification. La taille maximale du document chiffré est de 4 Mio. Le protocole de l’application appelante peut limiter davantage la taille d’un échange.

Le fichier distant s’appelle `sillage-v1.bin`. Deux profils utilisant la même application OAuth et le même compte du même fournisseur consultent le même document. Pour un nouvel appareil, sauvegarder d’abord la clé du premier PC dans un emplacement sûr, puis l’importer sur le deuxième avant la première récupération. **Perdre la clé et toutes les copies locales empêche la restauration.** La déconnexion retire le jeton local et conserve la clé ainsi que le document distant.

## Contrat de la bibliothèque

La fonction bloquante `sillage_cloud::handle(dir, command)` prend un objet JSON avec les champs `op`, `profile` et `provider` (`folder`, `folder2`, `google` ou `microsoft`). L’hôte doit valider l’identité du profil et du client natif avant l’appel. Réserver la connexion, l’import du client, la récupération d’une clé et son remplacement à une action explicite de l’utilisateur. Seul le sélecteur Windows fournit les chemins. Les échanges Google et dossier exigent le champ `binding` issu du statut.

Pour une connexion OAuth, appeler `sillage_cloud::handle_with_browser(dir, command, open)`. La fonction `open` émet une première trame `openOAuth` contenant l’URL d’autorisation publique. Le worker valide l’hôte et le retour local, puis ouvre l’onglet dans la fenêtre appelante. La réponse finale transite sur le même port natif. L’adresse vérifiée et l’identifiant opaque de liaison sont disponibles dans le statut. Le `sub`, les jetons et le vérificateur PKCE restent dans Rust.

Pour changer de compte Google, la déconnexion du premier compte est obligatoire. Sur les commandes `disconnect`, `recovery` et `restore`, transmettre le `binding` reçu au moment de l’affichage du panneau. Si la liaison a changé depuis, l’hôte refuse la commande.

| Opération | Entrée supplémentaire | Résultat |
|---|---|---|
| `status` | Aucune | `configured`, `connected`, `hasKey`. Pour OAuth, `customClient` indique si une configuration personnelle existe. Pour Google, `needsKey`, `email`, `emailVerified` et `binding`. Pour un dossier, `needsKey`, `folderName` et `binding`. État local sans appel réseau. |
| `importGoogleClient` | Aucune | Sélection d’un fichier JSON de bureau avec `provider` à `google`. Même état après réussite. |
| `configureOAuth` | `clientId` et, pour Google, `clientSecret` facultatif | Même état après enregistrement de la configuration personnelle et déconnexion. |
| `clearOAuth` | Aucune | Même état après suppression de la configuration personnelle. |
| `connect` | Aucune | Même état après la sélection du dossier ou l’autorisation du fournisseur. |
| `disconnect` | Aucune | Même état après retrait local de l’autorisation. |
| `recovery` | Aucune | `key`. Pour Google et les dossiers existants, exige une clé déjà validée. |
| `restore` | `key` et, pour remplacer une clé OAuth différente, `replace: true` | `hasKey: true`. Vérification immédiate pour Google et les dossiers, à la prochaine lecture pour Microsoft. |
| `pull` | Aucune | `data` et `version`, toutes deux nulles si aucun fichier n’existe. |
| `push` | `data` non nul et `version` issue de la dernière lecture, nulle pour une création | `version` après relecture du document envoyé. |

Une version périmée, plusieurs fichiers de même nom, un document indéchiffrable ou une réponse ambiguë bloquent le remplacement. Le module compare les révisions avant l’envoi et transmet `If-Match` si une étiquette est disponible. La relecture confirme le contenu enregistré. Si le fournisseur ignore la précondition ou omet l’étiquette, deux modifications simultanées restent possibles. Après un échec, relire et réconcilier avant toute nouvelle écriture. La synchronisation ne tient pas lieu de sauvegarde indépendante.

## Vérification hors ligne

Depuis la racine du dépôt, sur Windows 10 ou 11 avec la chaîne GNU fournie pour le projet, exécuter les commandes suivantes.

```powershell
. ./tools/Gnu.ps1
cargo test --release --manifest-path cloud/Cargo.toml --locked
cargo test --release --locked
node tests/oauth-port.cjs dist/Sillage
```

Les tests utilisent des répertoires temporaires, des données fictives et un stockage distant en mémoire. Le test `oauth-port.cjs` attend un exécutable 0.4.0 et simule un refus de connexion sur la boucle locale IPv4. Il vérifie le protocole natif et la conservation du coffre après ce refus. Il ne contacte aucun compte. Avant diffusion, vérifier sur chaque fournisseur l’accord et son refus, la perte d’accès, le renouvellement, le quota, les écritures concurrentes, la suppression distante et la récupération sur un second PC.
