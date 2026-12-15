"""pytest config for e2e: markers and layer split.

smoke  — fast "extension is alive" layer (the browser matrix runs it first),
reg    — full control regression (also runs, but expensive; included in target).
"""
import pytest

SMOKE = [
    "test_panel_boots_without_dialog",
    "test_tree_lists_all_open_tabs",
    "test_newtab_button_creates_tab",
    "test_row_click_activates_tab",
    "test_close_button_closes_tab",
    "test_filter_toggle_input_and_escape",
    "test_settings_button_opens_options",
    "test_context_menu_contains_required_items",
    "test_tree_visual_indent",
    "test_root_menu_copy_links_shows_modal",
    "test_search_slash_hotkey_focuses_filter",
    "test_ctrl_click_selects_row",
]


def pytest_configure(config):
    config.addinivalue_line("markers", "smoke: fast health-check layer")
    config.addinivalue_line("markers", "reg: full control regression")


def pytest_collection_modifyitems(items):
    for it in items:
        base = it.originalname or it.name
        (it.add_marker("smoke") if base in SMOKE else it.add_marker("reg"))
