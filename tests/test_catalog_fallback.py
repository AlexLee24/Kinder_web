"""Vendored AutoPhOT main.py: the catalogues tried, in order, when the selected one gives a band no reference stars."""
import ast
import os
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / 'app' / 'vendor' / 'autophot' / 'main.py'


def _load():
    tree = ast.parse(MAIN.read_text())
    keep = [n for n in tree.body if (isinstance(n, ast.Assign) and any(getattr(t, 'id', '') == '_KINDER_FALLBACK' for t in n.targets))
            or (isinstance(n, ast.FunctionDef) and n.name == '_kinder_fallback_catalogs')]
    ns = {'os': os, '__file__': str(MAIN)}
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), 'exec'), ns)
    return ns['_kinder_fallback_catalogs']


def test_u_order(tmp_path):
    fb = _load()
    assert fb({'imageFilter': 'u', 'catalog': {}}, 'sdss') == ['gaia', 'tic']
    csv = tmp_path / 'g.csv'
    csv.write_text('ra,dec,u,u_err\n')
    assert fb({'imageFilter': 'u', 'catalog': {'catalog_custom_fpath': str(csv)}}, 'gaia') == ['sdss', 'custom', 'tic']


def test_r_skips_selected_and_bandless():
    fb = _load()
    out = fb({'imageFilter': 'r', 'catalog': {}}, 'panstarrs')
    assert out[0] == 'legacy' and 'pan_starrs' not in out and 'custom' not in out
    assert 'skymapper' in out and 'gaia' in out
