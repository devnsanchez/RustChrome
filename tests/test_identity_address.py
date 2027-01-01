"""Verify that the native new-tab exception cannot match an external address."""
import json
import os
from pathlib import Path
import re
import unittest

from tools.identity import address, prepare


class AddressTest(unittest.TestCase):
    def test_exact_local_pages(self):
        repo = Path(__file__).resolve().parents[1]
        launcher = (repo / "src/main.rs").read_text(encoding="utf-8")
        origin = re.search(r'const ORIGIN: &str = "([^"]+)"', launcher)[1]
        manifest = json.loads((repo / "extension/manifest.json").read_text(encoding="utf-8"))
        base = origin + manifest["chrome_url_overrides"]["newtab"]
        home = (repo / "extension/home.js").read_text(encoding="utf-8")
        # The shipped native engine only clears the address for its original
        # home panels. Extra extension routes must keep their visible URL.
        native = ("#menu", "#spaces", "#reading", "#customize", "#profiles", "#import", "#google")
        visible = ("#windows", "#vault", "#adblock", "#about", "#resources")
        self.assertCountEqual(re.findall(r"'(#[a-z]+)':", home), native + visible)
        helper = address._helper()
        self.assertCountEqual(re.findall(r'spec == "([^"]+)"', helper),
                              [base] + [base + panel for panel in native])
        self.assertNotIn("starts_with", helper)
        self.assertIn("entry->IsViewSourceMode()", helper)
        self.assertIn("entry->GetPageType() != content::PAGE_TYPE_NORMAL", helper)

    @unittest.skipUnless(os.getenv("RUSTCHROME_CHROMIUM_SRC"), "No Chromium checkout")
    def test_site_security_and_error_indicators_have_priority(self):
        files = prepare.prepare(Path(os.environ["RUSTCHROME_CHROMIUM_SRC"]), False)
        location = files[address._LOCATION]
        marker = location.index("entry->GetVirtualURL() == url && IsRustChromeHome(entry)")
        for check in ("IsDisplayingInterstitial()", "IsShowingPrompt()", "if (entry->IsViewSourceMode())"):
            self.assertLess(location.index(check), marker)
        omni = files[address._OMNI]
        self.assertLess(omni.index("ShouldShowCurrentPageIcon()"), omni.index("IDR_PRODUCT_LOGO_16"))
        self.assertIn("GetFaviconForDefaultSearchProvider(", omni)
        self.assertIn("GetTabFaviconMaybeDesaturatedOnError", files[address._TAB])
        for path, target in ((prepare.TABS_GN, "tab_ui_helper"), (prepare.OMNI_GN, "impl")):
            scope = files[path].split(f'source_set("{target}") {{', 1)[1].split("\n}", 1)[0]
            self.assertIn('"//chrome/app/theme:theme_resources"', scope)
