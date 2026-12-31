# <img src="extension/mark.svg" width="40" height="40" alt="" align="absmiddle"> RustChrome

[Français](README.md) · [Official site](https://devnsanchez.github.io/RustApps/en/#RustChrome) · [Discussions](https://github.com/devnsanchez/RustApps/discussions) · [Report a bug](https://github.com/devnsanchez/RustChrome/issues/new?template=bug.md) · [Contribute](CONTRIBUTING.md)

RustChrome is a Chromium-based browser for Windows 10 and 11 x64. Keep the windows, pinned tabs and tab groups for one project together. Browsing works without an account.

> **Windows x64** · [Release notes and installers](https://github.com/devnsanchez/RustChrome/releases/latest)
>
> The installer described in the French guide is unsigned. Check the release notes and SHA-256 checksum before running it. A matching checksum alone does not establish publisher identity. If Windows warns you, stop and keep protection enabled.

![Sample new tab with the workspace selector at the top left and shortcuts below the search field.](docs/apercus/nouvel-onglet.png)

## Fjord in RustChrome 1.0.3

Open the Fjord menu with the compass or **Alt + Shift + S**. Type **fjord** followed by a space in the address bar to open local commands. When a Chromium browser account is present or its state is uncertain, RustChrome keeps the same engine and profile. It applies the Fjord tab colors and address bar to that engine. The sliders and **Alt + F** open the system menu. On a single profile after a clean exit, RustChrome tries to pin the compass once. This choice can sync. Use **Extensions** to change it later. Website sessions can still expire.

## Return to a project

1. Open a few public pages in two windows.
2. Choose **Mes espaces → Enregistrer ces onglets** (My workspaces → Save these tabs). Give the workspace a name.
3. Search by tab title or address. Choose **Rouvrir les 2 fenêtres** (Reopen both windows) to bring back the example project.

[See the two-window example](docs/apercus/espaces-sombre.png)

## Requirements and limits

Check the Chromium version before browsing. Use a separate test profile for migration, sync and vault trials. Back up your workspaces before testing changes.

## Give feedback without installing

In [this workspace](docs/apercus/espaces-sombre.png), how would you reopen a single page? [Share your answer in RustApps Discussions](https://github.com/devnsanchez/RustApps/discussions) and mention **RustChrome**. English and French are both welcome.

Check the version in the release notes before testing an upgrade. For a code change, see the [build instructions in French](README.md#reproduire-la-version) and the [contribution guide](CONTRIBUTING.md).

[Privacy](PRIVACY.md) · [Report a security issue privately](SECURITY.md) · [License](LICENSE)
