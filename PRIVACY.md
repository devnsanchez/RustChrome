# Confidentialité de RustChrome

## Vos données

Les onglets, l’historique, les espaces et les données de navigation sont conservés dans le profil Windows. Les sites et le moteur de recherche reçoivent les requêtes que vous leur adressez. Le suivi facultatif du moteur interroge GitHub. La synchronisation transmet les catégories sélectionnées au dossier ou fournisseur choisi.

Au démarrage, le lanceur vérifie localement si un compte est lié à Chromium. Il consulte les indicateurs du dossier de navigation dans `Local State`, `Preferences` et `Secure Preferences`. Il ne journalise pas les identifiants, ne lit pas les bases de cookies ou de mots de passe et ne transmet pas ces informations au réseau. Une connexion existante ou un état incertain déclenche le mode compatible pour tout le dossier de navigation.

En mode compatible, le thème Fjord s’applique à la fenêtre. Quand un seul profil ordinaire est présent et fermé normalement, le lanceur essaie d’épingler la boussole RustChrome une fois. Il ajoute son identifiant à la préférence de barre d’outils dans `Preferences`, y compris dans sa liste de compte si elle existe. Chromium peut synchroniser ce réglage. Le repère local `.fjord-pin-v1` empêche de rétablir automatiquement une épingle que vous retirez ensuite. Le menu **Extensions** permet de modifier ce choix.

Le mot-clé **fjord** de la barre d’adresse propose uniquement des commandes locales. Dans le menu, la recherche web utilise le moteur choisi sur l’accueil lorsque vous validez votre requête.

## Vos choix

Désactivez les échanges avant de déconnecter un fournisseur. Les copies distantes restent chez lui. Conservez la clé séparément. Le fichier .rustspaces restaure les espaces sur le même compte Windows, sans le coffre.

## Connexions

Les vérifications de version et les téléchargements peuvent transmettre au service de distribution votre adresse IP, le nom de l’application et la ressource demandée. Utilisez les réglages de mises à jour pour contrôler les vérifications disponibles. Les services tiers appliquent aussi leurs propres règles.


## Signaler un problème

Suivez la [procédure de sécurité](SECURITY.md). Retirez les chemins personnels, identifiants, fichiers de compte et données de session avant de communiquer un exemple.
