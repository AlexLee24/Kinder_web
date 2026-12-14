"""SIMBAD lookup for the finding chart (app/services/astro/simbad_resolve.py, GET /api/simbad/resolve)."""
import pytest

from app.services.astro import simbad_resolve as sr


class _R:
    def __init__(self, text, code=200):
        self.text, self.status_code = text, code


def test_falls_back_to_mirror_and_parses(monkeypatch):
    calls = []

    def fake_get(url, params=None, timeout=None):
        calls.append(url)
        if 'cds' in url:
            return _R('<!doctype html><html>Page unavailable</html>', 503)
        return _R('\nQSO J1004+4112|151.1455182675900|+41.2118808383500|Active Galaxy Nucleus\n')
    monkeypatch.setattr(sr.requests, 'get', fake_get)
    d = sr.resolve('QSO J1004+4112')
    assert d['main_id'] == 'QSO J1004+4112' and abs(d['ra'] - 151.14552) < 1e-4 and abs(d['dec'] - 41.21188) < 1e-4
    assert len(calls) == 2


def test_unknown_name_is_simbad_error(monkeypatch):
    monkeypatch.setattr(sr.requests, 'get', lambda *a, **k: _R(
        "::error::::::\n\n[3] 'SDSS J1004+4112' this identifier has an incorrect format for catalog:\n"))
    with pytest.raises(sr.SimbadError, match='incorrect format'):
        sr.resolve('SDSS J1004+4112')


def test_route(client, monkeypatch):
    monkeypatch.setattr(sr, 'resolve', lambda name: {'main_id': 'M  77'.replace('  ', ' '), 'ra': 40.67, 'dec': -0.013,
                                                     'otype': 'Seyfert 2 Galaxy', 'server': 'x'})
    r = client.get('/api/simbad/resolve?name=M77')
    assert r.status_code == 200 and r.get_json()['main_id'] == 'M 77'
