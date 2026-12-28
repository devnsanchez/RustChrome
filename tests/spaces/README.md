# Vérification des espaces

Sous Windows x64, lancer ces commandes depuis la racine du dépôt. Le navigateur Chromium du projet et le paquet Playwright Core dans `.cache/node_modules` doivent être disponibles.

```powershell
cargo test --locked profiles::tests
cargo build --locked
node tests/spaces/workspaces.cjs
```

Pour vérifier le dossier de distribution, lancer `node tests/spaces/workspaces.cjs dist/Sillage`. Le test ouvre Chromium sans fenêtre visible. Il charge une copie temporaire du profil de test créée à vide, intercepte les pages web fictives et transmet les commandes des espaces au vrai programme Rust par son entrée standard avec un dossier local temporaire. Il ne modifie ni le registre ni les profils personnels. Le test couvre le stockage Windows chiffré, les fenêtres, les onglets actifs et épinglés, les groupes repliés et leur couleur, le retrait volontaire de doublons, la création d’un groupe, les onglets distants simulés et les liens sensibles écartés. L’enregistrement de l’hôte natif, les installations et les connexions réseau aux fournisseurs restent hors de ce test.

Les cinq tests Rust vérifient également la lecture des espaces chiffrés de la version 0.1.0, l’isolation des profils, le refus des données invalides et la protection contre deux modifications simultanées d’un même espace.

Les espaces restent locaux. L’éditeur utilise une copie de travail jusqu’à la validation. Le format conserve une liste d’onglets dans l’ordre avec un numéro de fenêtre et des propriétés facultatives. La restauration ne ferme aucun onglet déjà ouvert. Si la page active était interne ou privée, le navigateur choisit une page web visible. Un groupe peut s’ouvrir si toutes les pages restaurées étaient repliées. Les liens contenant des identifiants, des jetons courants, des chemins locaux ou des protocoles internes sont exclus.
