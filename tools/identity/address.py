"""Native address and tab treatment for the first-party new tab only."""

_LOCATION = "chrome/browser/ui/toolbar/chrome_location_bar_model_delegate.cc"
_TAB = "chrome/browser/ui/tab_ui_helper.cc"
_OMNI = "chrome/browser/ui/omnibox/omnibox_view.cc"
_HINT = "chrome/browser/ui/views/omnibox/omnibox_placeholder_util.cc"
FILES = (_LOCATION, _TAB, _OMNI, _HINT)
HOME = "chrome-extension://gdgfboeebmbhjbnalhbmfbnalfjmmojl/index.html"
PANELS = ("menu", "spaces", "reading", "customize", "profiles", "import", "google")


def _replace(source, original, replacement):
    if source.count(original) != 1:
        raise ValueError(f"Unexpected Chromium address source near {original!r}")
    return source.replace(original, replacement)


def _helper():
    # Exact canonical URLs only. No prefix test, arbitrary fragment, query,
    # third-party extension, web page, view-source or error document.
    accepted = " ||\n         ".join(
        'spec == "' + HOME + suffix + '"'
        for suffix in ("", *("#" + name for name in PANELS)))
    return """
bool IsRustChromeHome(const content::NavigationEntry* entry) {
  if (!entry || entry->IsViewSourceMode() ||
      entry->GetPageType() != content::PAGE_TYPE_NORMAL ||
      !entry->GetURL().SchemeIs("chrome-extension")) {
    return false;
  }
  const auto& spec = entry->GetURL().spec();
  return """ + accepted + """;
}
"""


def transform(files):
    helper = _helper()
    location = _replace(
        files[_LOCATION], "ChromeLocationBarModelDelegate::ChromeLocationBarModelDelegate()",
        "namespace {\n" + helper + "\n}  // namespace\n\n"
        "ChromeLocationBarModelDelegate::ChromeLocationBarModelDelegate()")
    # Apply the same empty field as chrome://newtab/ to direct panel links.
    # Keep Chromium's interstitial/login/view-source handling ahead of this.
    marker = "  if (is_ntp(entry->GetVirtualURL()) || is_ntp(url)) {"
    location = _replace(location, marker, """  if (entry->GetVirtualURL() == url && IsRustChromeHome(entry)) {
    return false;
  }
""" + marker)

    tab = _replace(files[_TAB], '#include "chrome/grit/generated_resources.h"',
                   '#include "chrome/grit/generated_resources.h"\n'
                   '#include "chrome/grit/theme_resources.h"')
    tab = _replace(tab, "namespace {\n", "namespace {\n" + helper)
    tab = _replace(tab, "return entry && favicon::ShouldThemifyFaviconForEntry(entry);",
                   "return entry && !IsRustChromeHome(entry) &&\n"
                   "         favicon::ShouldThemifyFaviconForEntry(entry);")
    marker = "  // When the page provides no favicon of its own, use the tab-background-aware"
    tab = _replace(tab, marker, """  auto& navigation = web_contents()->GetController();
  const auto* entry = navigation.GetLastCommittedEntry();
  if (entry == navigation.GetVisibleEntry() && IsRustChromeHome(entry)) {
    return ui::ImageModel::FromResourceId(IDR_PRODUCT_LOGO_16);
  }

""" + marker)

    omni = _replace(files[_OMNI], '#include "components/omnibox/browser/vector_icons.h"',
                    '#include "chrome/grit/theme_resources.h"\n'
                    '#include "components/omnibox/browser/vector_icons.h"')
    # Current page indicators (including warnings) always win. Once the user
    # enters a query show its actual provider and the original keyword icons.
    marker = "  gfx::Image favicon;\n  AutocompleteMatch match ="
    omni = _replace(omni, marker, """  if (!controller()->IsPopupOpen() && GetText().empty() &&
      !controller()->edit_model()->is_keyword_selected()) {
    return ui::ImageModel::FromResourceId(IDR_PRODUCT_LOGO_16);
  }

""" + marker)
    hint = _replace(files[_HINT], '#include "base/strings/strcat.h"',
                    '#include "base/i18n/rtl.h"\n#include "base/strings/strcat.h"')
    marker = "        default_provider->short_name());"
    hint = _replace(hint, marker, marker + """
    // Keep the localized provider name available to assistive technology.
    const auto locale = base::i18n::GetConfiguredLocale();
    if (locale.starts_with("fr") || locale.starts_with("en")) {
      out_a11y_placeholder = out_placeholder_text;
      out_placeholder_text = locale.starts_with("fr")
          ? u"RustChrome  ·  Rechercher ou saisir une adresse"
          : u"RustChrome  ·  Search or enter an address";
    }""")
    files.update({_LOCATION: location, _TAB: tab, _OMNI: omni, _HINT: hint})
