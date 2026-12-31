"""Verify the native menu against the shipped extension and optional Chromium sources."""

import base64
import collections
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import unittest

from tools.identity import menu


class NativeMenuTest(unittest.TestCase):
    def test_links_match_the_packaged_home(self):
        extension = Path(__file__).resolve().parents[1] / "extension"
        manifest = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))
        digest = hashlib.sha256(base64.b64decode(manifest["key"])).hexdigest()[:32]
        extension_id = digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
        self.assertIn(f'"{extension_id}"', menu._COMMANDS)
        routes = re.findall(r'return "([^"]+)";', menu._COMMANDS)
        self.assertCountEqual(routes, [manifest["chrome_url_overrides"]["newtab"] + "#" + name
                                       for name in ("menu", "spaces", "reading", "customize")])
        home = (extension / "home.js").read_text(encoding="utf-8")
        for route in routes:
            self.assertIn("'" + route[route.index("#"):] + "':", home)
        self.assertIn("extensions::ExtensionRegistry::ENABLED", menu._COMMANDS)
        self.assertIn("!profile->IsRegularProfile()", menu._COMMANDS)
        self.assertIn("profile->IsOffTheRecord()", menu._COMMANDS)
        self.assertIn("profile->IsEnterpriseIsolatedModeProfile()", menu._COMMANDS)

    @unittest.skipUnless(os.getenv("RUSTCHROME_CHROMIUM_SRC"), "No Chromium checkout")
    def test_native_commands_and_alert_priority(self):
        def original(path):
            return subprocess.check_output(
                ["git", "-C", os.environ["RUSTCHROME_CHROMIUM_SRC"], "show", "HEAD:" + path]
            ).decode("utf-8")

        files = {path: original(path) for path in menu.FILES}
        before = files.copy()
        menu.transform(files)
        model = files[menu._MODEL]
        build = model.split("void AppMenuModel::Build() {", 1)[1]
        build = build.split("void AppMenuModel::CreateCutCopyPasteMenu()", 1)[0]
        self.assertLess(build.index("AddSafetyHubMenuItem()"), build.index("kRustChromeTools"))
        self.assertLess(build.index("kRustChromeSpaces"), build.index("IDC_NEW_TAB"))
        self.assertLess(build.index("kRustChromePageMenu"), build.index("kProfileMenuPlaceholder"))
        self.assertIn("page_tools, IDC_PRINT", build)
        self.assertIn("page_tools, IDC_SHOW_TRANSLATE", build)
        self.assertIn("target_model = page_tools;", build)
        self.assertIn("kNewForegroundTab", model)
        self.assertIn("RustChromeHome(browser_->GetProfile())", menu._OPEN)
        self.assertIn("case kRustChromeTools:", files[menu._VIEW])
        button = files[menu._BUTTON]
        self.assertNotIn("kMoreVertIcon", button)
        self.assertIn("IDR_PRODUCT_LOGO_32", button)
        self.assertIn("kRocketLaunchIcon", button)
        self.assertIn("kWarningFilledIcon", button)
        self.assertIn("GetForegroundColor(state)", button)
        self.assertIn("AppMenuIconController::Severity::kNone", menu._COMPASS)
        self.assertIn("AppMenuIconController::GetIconTooltip(", button)

        # All original Chromium commands survive, without duplicate actions.
        commands = re.compile(r"\bIDC_\w+")
        expected = collections.Counter(commands.findall(before[menu._MODEL]))
        expected["IDC_FIRST_UNBOUNDED_MENU"] += 1
        self.assertEqual(expected, collections.Counter(commands.findall(model)))
        ids = re.findall(r"constexpr int kRustChrome\w+ = (\d+);", model)
        self.assertEqual(len(set(ids)), 5)
        upstream = original("chrome/app/chrome_command_ids.h")
        self.assertTrue(set(ids).isdisjoint(re.findall(r"\b\d{5}\b", upstream)))

        # A partial or repeated application fails without mutating any inputs.
        bad = {**before, menu._VIEW: ""}
        pristine = bad.copy()
        with self.assertRaises(ValueError):
            menu.transform(bad)
        self.assertEqual(bad, pristine)
        with self.assertRaises(ValueError):
            menu.transform(files)
