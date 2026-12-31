"""RustChrome's native Views menu, against the pinned Windows Chromium source."""

_MODEL = "chrome/browser/ui/toolbar/app_menu_model.cc"
_BUTTON = "chrome/browser/ui/views/toolbar/browser_app_menu_button.cc"
_VIEW = "chrome/browser/ui/views/toolbar/app_menu.cc"
FILES = (_MODEL, _BUTTON, _VIEW)

# Private to the menu. Keep the one ID needed for styling in sync between
# translation units, without changing Chromium's global commands or headers.
_HEADER = "constexpr int kRustChromeTools = 54100;\n"
_COMMANDS = _HEADER + """constexpr int kRustChromeSpaces = 54101;
constexpr int kRustChromeReading = 54102;
constexpr int kRustChromeCustomize = 54103;
constexpr int kRustChromePageMenu = 54104;
static_assert(kRustChromePageMenu < IDC_FIRST_UNBOUNDED_MENU);

const extensions::Extension* RustChromeHome(Profile* profile) {
  if (!profile->IsRegularProfile() || profile->IsOffTheRecord() ||
      profile->IsEnterpriseIsolatedModeProfile()) {
    return nullptr;
  }
  auto* registry = extensions::ExtensionRegistry::Get(profile);
  return registry ? registry->GetExtensionById(
                        "gdgfboeebmbhjbnalhbmfbnalfjmmojl",
                        extensions::ExtensionRegistry::ENABLED)
                  : nullptr;
}

const char* RustChromePanel(int command_id) {
  switch (command_id) {
    case kRustChromeTools:
      return "index.html#menu";
    case kRustChromeSpaces:
      return "index.html#spaces";
    case kRustChromeReading:
      return "index.html#reading";
    case kRustChromeCustomize:
      return "index.html#customize";
    default:
      return nullptr;
  }
}

"""

_OPEN = """  if (const char* panel = RustChromePanel(command_id)) {
    // Re-check the active profile in case the extension was disabled with the
    // menu open. Singleton matching ignores fragments, which identify panels.
    if (const auto* home = RustChromeHome(browser_->GetProfile())) {
      NavigateParams params(browser_, home->url().Resolve(panel),
                            ui::PAGE_TRANSITION_AUTO_BOOKMARK);
      params.disposition = ui::mojom::WindowOpenDisposition::kNewForegroundTab;
      Navigate(&params);
    }
    return;
  }

"""

_SHORTCUTS = """  const bool french = g_browser_process->GetApplicationLocale().starts_with("fr");
  if (RustChromeHome(browser_->GetProfile())) {
    AddItemWithIcon(kRustChromeTools, u"RustChrome",
                    ui::ImageModel::FromResourceId(IDR_PRODUCT_LOGO_16));
    SetMinorText(GetItemCount() - 1, french ? u"Tous les outils" : u"All tools");
    SetAccessibleNameAt(GetItemCount() - 1, french ? u"Tous les outils RustChrome"
                                                   : u"All RustChrome tools");
    AddSeparator(ui::SPACING_SEPARATOR);
    AddItemWithIcon(kRustChromeSpaces, french ? u"Mes espaces" : u"Workspaces",
                    ui::ImageModel::FromVectorIcon(kWebAssetIcon,
                                                   ui::kColorMenuIcon,
                                                   kDefaultIconSize));
    AddItemWithIcon(kRustChromeReading,
                    french ? u"Liste de lecture" : u"Reading list",
                    ui::ImageModel::FromVectorIcon(kMenuBookIcon,
                                                   ui::kColorMenuIcon,
                                                   kDefaultIconSize));
    AddItemWithIcon(kRustChromeCustomize,
                    french ? u"Personnaliser l’accueil" : u"Customize home",
                    ui::ImageModel::FromVectorIcon(kEditIcon,
                                                   ui::kColorMenuIcon,
                                                   kDefaultIconSize));
  } else {
    AddTitle(u"RustChrome");
    SetIcon(GetItemCount() - 1, ui::ImageModel::FromResourceId(IDR_PRODUCT_LOGO_16));
  }
  AddSeparator(ui::NORMAL_SEPARATOR);

"""

_PAGE_MENU = """  sub_menus_.push_back(std::make_unique<ui::SimpleMenuModel>(this));
  auto* page_tools = sub_menus_.back().get();
  AddSubMenuWithIcon(kRustChromePageMenu,
                     french ? u"Outils de la page" : u"Page tools", page_tools,
                     ui::ImageModel::FromVectorIcon(kContractIcon,
                                                    ui::kColorMenuIcon,
                                                    kDefaultIconSize));
"""

_COMPASS = """  if (type_and_severity_.type == AppMenuIconController::IconType::kNone &&
      type_and_severity_.severity == AppMenuIconController::Severity::kNone) {
    const int size = GetIconSize();
    const auto compass = ui::ImageModel::FromImageSkia(
        gfx::ImageSkiaOperations::CreateResizedImage(
            *ui::ResourceBundle::GetSharedInstance().GetImageSkiaNamed(
                IDR_PRODUCT_LOGO_32),
            skia::ImageOperations::RESIZE_BEST, gfx::Size(size, size)));
    for (auto state : kButtonStates) {
      SetImageModel(state, compass);
    }
    return;
  }
"""


def _replace(source, marker, replacement):
    if source.count(marker) != 1:
        raise ValueError(f"Unexpected Chromium menu source near {marker!r}")
    return source.replace(marker, replacement)


def _after(source, marker, addition):
    return _replace(source, marker, marker + addition)


def _section(source, start, end):
    first = source.index(start)
    return source[first:source.index(end, first)]


def _model(source):
    source = _after(source, '#include "chrome/browser/ui/managed_ui.h"\n',
                    '#include "chrome/browser/ui/navigator/browser_navigator.h"\n'
                    '#include "chrome/browser/ui/navigator/browser_navigator_params.h"\n')
    source = _after(source, '#include "content/public/common/url_constants.h"\n',
                    '#include "extensions/browser/extension_registry.h"\n'
                    '#include "extensions/common/extension.h"\n')
    source = _after(source, "namespace {\n\n", _COMMANDS)
    source = _after(source, "bool AppMenuModel::IsCommandIdEnabled(int command_id) const {\n",
                    """  if (command_id == kRustChromePageMenu) {
    return true;
  }
  if (RustChromePanel(command_id)) {
    return RustChromeHome(browser_->GetProfile()) != nullptr;
  }
""")
    source = _after(source, "void AppMenuModel::ExecuteCommand(int command_id, int event_flags) {\n",
                    _OPEN)
    marker = "  int new_tab_string_id = IDS_NEW_TAB;"
    source = _replace(source, marker, _SHORTCUTS + marker)

    # Keep the upstream menu models, callbacks, policy checks and accelerators.
    # Move the profile, password and privacy controls next to settings.
    profile = _section(source, "#if !BUILDFLAG(IS_CHROMEOS)\n  sub_menus_.push_back(std::make_unique<ProfileSubMenuModel>",
                       "  if (!browser_->GetProfile()->IsOffTheRecord())")
    clear = _section(source, "  AddItemWithStringIdAndVectorIcon(\n      this, IDC_CLEAR_BROWSING_DATA,",
                     "  AddSeparator(ui::NORMAL_SEPARATOR);")
    source = _replace(source, profile, "")
    source = _replace(source, clear, "")
    marker = "// The help submenu is only displayed on official Chrome builds."
    source = _replace(source, marker, profile + clear + "  AddSeparator(ui::NORMAL_SEPARATOR);\n" + marker)

    # Keep provider-specific actions inside Page tools, including nested
    # contextual search when enabled. The delegate remains AppMenuModel.
    page = _section(source, "  AddItemWithStringIdAndVectorIcon(\n      this, IDC_PRINT,",
                    "  CreateFindAndEditSubMenu();")
    nested = page.replace("this, IDC_", "page_tools, IDC_")
    nested = _replace(nested, "target_model = this;", "target_model = page_tools;")
    nested = _replace(nested, "this, kContextualTasksMenuPlaceholder",
                      "page_tools, kContextualTasksMenuPlaceholder")
    for method in ("SetIsNewFeatureAt", "SetElementIdentifierAt", "GetIndexOfCommandId"):
        nested = nested.replace(" " + method + "(", " page_tools->" + method + "(")
    return _replace(source, page, _PAGE_MENU + nested)


def _button(source):
    source = _after(source, '#include "build/branding_buildflags.h"\n',
                    '#include "chrome/app/vector_icons/vector_icons.h"\n')
    source = _after(source, '#include "chrome/grit/browser_resources.h"\n',
                    '#include "chrome/grit/theme_resources.h"\n')
    source = _after(source, '#include "ui/gfx/image/canvas_image_source.h"\n',
                    '#include "ui/gfx/image/image_skia_operations.h"\n')
    source = _replace(source, "      AppMenuIconController::GetIconAccessibleName(type_and_severity_.type));",
                      """      type_and_severity_.type == AppMenuIconController::IconType::kNone
          ? u"Menu RustChrome"
          : AppMenuIconController::GetIconAccessibleName(type_and_severity_.type));""")
    source = _replace(source, """  SetTooltipText(AppMenuIconController::GetIconTooltip(
      type_and_severity_.type, type_and_severity_.severity));""",
                      """  SetTooltipText(type_and_severity_.type == AppMenuIconController::IconType::kNone
                     ? u"Menu RustChrome"
                     : AppMenuIconController::GetIconTooltip(
                           type_and_severity_.type, type_and_severity_.severity));""")
    # Upstream uses the same three dots even when there is an alert. Keep its
    # severity-dependent color, text and tooltip, and make the state legible
    # on narrow toolbars where the text is hidden.
    dots = _section(source, "  const gfx::VectorIcon& icon =\n",
                    "  const int icon_size = GetIconSize();")
    return _replace(source, dots, _COMPASS + """  const gfx::VectorIcon& icon =
      type_and_severity_.type == AppMenuIconController::IconType::kUpgradeNotification
          ? kRocketLaunchIcon
          : kWarningFilledIcon;
""")


def _view(source):
    source = _after(source, "namespace {\n\n", _HEADER + "\n")
    source = _replace(source, "  if (model->GetTypeAt(index) == ui::MenuModel::TYPE_TITLE) {",
                      """  if (command_id == kRustChromeTools ||
      model->GetTypeAt(index) == ui::MenuModel::TYPE_TITLE) {""")
    return _after(source, "    switch (model->GetCommandIdAt(i)) {\n",
                  """      case kRustChromeTools:
        add_menu_row_background(10, ui::kColorAppMenuProfileRowBackground);
        break;
""")


def transform(files):
    files.update({_MODEL: _model(files[_MODEL]), _BUTTON: _button(files[_BUTTON]),
                  _VIEW: _view(files[_VIEW])})
