# Données de profil de Sillage

Depuis la racine du dépôt, avec Node.js 24 ou une version compatible, exécuter les tests avec cette commande.

```powershell
node --test tests/categories/categories.test.mjs
```

Le test remplace les API Chromium par des objets en mémoire. Il ne lance aucun navigateur, ne lit aucun profil et ne contacte aucun service. Une simulation du document partagé permet de tester les échanges entre deux profils, l’échec d’un transfert, les renommages concurrents et la dissociation des comptes. L’installation dans Chromium, le transport natif, le chiffrement et les fournisseurs distants nécessitent des essais séparés.

## Utilisation par l’extension

Importer les fonctions de `extension/categories.js` dans le service worker MV3 de type module. Les permissions nécessaires sont `bookmarks`, `history`, `tabs`, `storage` et `management`. Aucune permission d’hôte n’est utilisée par ce module.

```js
import { available, collect, apply, getRemoteTabs } from "./categories.js";

const selection = ["bookmarks", "tabs"];
const outgoing = await collect(selection, "google", false);
// Pour un essai d’aller-retour, utiliser uniquement deux profils de test.
const report = await apply(outgoing, selection, "google", false);
const tabsToOffer = await getRemoteTabs();
```

Utiliser la sélection autorisée pour le profil courant à chaque lecture et à chaque import. Afficher les avertissements du rapport même si certaines entrées ont été ajoutées. Une erreur de lecture interrompt la collecte. Ne pas remplacer un instantané distant par une réponse vide en cas d’erreur.

| Catégorie | Format JSON et comportement |
|---|---|
| `bookmarks` | Tableau de `{path, title, url}`. Le chemin est un tableau de noms de dossiers. Un dossier vide n’a pas de clé `url`. Les ajouts vont dans le dossier dédié Sillage. L’identifiant conservé dans `sillageBookmarksFolderId` évite de réexporter cette enveloppe. |
| `history` | Tableau de `{url, lastVisitTime}`. Une page absente est ajoutée une fois. L’API Chromium lui attribue la date d’import et ne restitue pas les visites précédentes. |
| `extensions` | Tableau de `{name, id}`. Les extensions standard manquantes sont proposées dans `remoteExtensions` pour une installation manuelle. Ni code, ni données, ni autorisations des extensions ne sont importés. |
| `tabs` | Tableau de `{title, url}`. Les pages récupérables s’ajoutent à `remoteTabs`, lu par `getRemoteTabs()`. Elles restent disponibles après fermeture sur le PC d’origine. Aucune page ne s’ouvre automatiquement. |
| `settings` | Seules les valeurs admises de `theme`, `wallpaper`, `engine`, `shortcuts`, `showClock` et `showShortcuts` remplacent celles de `preferences`. `preferencesBeforeSync` garde la version locale précédant le dernier changement. |

`available` contient ces cinq catégories. Les API publiques utilisées ici n’exposent pas les mots de passe et les champs de saisie automatique. `collect` ignore `passwords` et `autofill`. `apply` les signale comme indisponibles. L’hôte Rust gère les fiches du coffre Sillage séparément.

## Renommages et retraits

Chaque profil maintient un index d’empreintes distinct par catégorie et espace de stockage dans `chrome.storage.local`. Le worker passe le même identifiant de fournisseur à `collect` puis à `apply`. Le dernier argument vaut `false` pour un profil indépendant, `true` pour l’association Google et Microsoft ou l’identifiant complet de l’autre dossier associé pour un échange entre dossiers.

La couche JS transmet les retraits dans `changes` et les nouveaux ajouts d’une entrée précédemment retirée dans `restored`. Chaque tableau porte le nom de la catégorie. Les marqueurs sont les empreintes SHA-256 en minuscules de la représentation JSON compacte UTF-8 de `[url]` pour une visite ou de `[path, url ?? null, title]` pour un favori. Ils ne contiennent pas le texte de la visite, mais leur confidentialité reste importante. La réponse de l’hôte contient la liste complète des retraits actifs pour chaque catégorie choisie, même vide. Un échec de transport laisse les retraits locaux en attente.

Un titre modifié dans le même dossier remplace l’ancien si l’adresse, le dossier et le titre local correspondent encore à la version retirée. Deux renommages concurrents conservent les deux variantes. Une suppression n’efface jamais les favoris ou l’historique d’un autre PC. Les anciennes copies présentes sur ce PC restent locales et ne sont plus envoyées. Sur le PC qui a supprimé l’élément, Sillage bloque son réimport. Une nouvelle visite après une absence observée peut réactiver son partage. Chromium peut aussi faire disparaître les anciennes visites de son historique lors de leur expiration.

Les onglets privés, les liens autres que HTTP et HTTPS, les adresses contenant des identifiants et certains liens d’authentification sont ignorés. Une URL ou un titre peut encore contenir une information privée. Ne pas journaliser les données collectées.

Le rapport contient `added` pour les éléments ajoutés ou réglages modifiés, `skipped` pour les doublons et entrées ignorées, `warnings` pour les limites ou échecs et `changed` pour toute modification locale. Un échec au milieu d’un import peut laisser les ajouts déjà effectués. Relancer le même import reprend les entrées manquantes.
