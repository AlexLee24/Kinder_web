"""Finding chart coordinate parsing: a pasted Unicode minus must not turn a degree RA into hours."""
import pytest

from app.blueprints.astronomy_tools.finding_chart import _resolve_target_coord


@pytest.mark.parametrize('ra,dec', [
    ('39.97', '-1.58'), ('39.97', '−1.58'), ('39.97', '–1.58'), ('39.97', '-01:34:48'),
    ('39.97', '−01:34:48'), ('02:39:52.8', '−1.58'), ('02 39 52.8', '-01 34 48'),
])
def test_abell_370(ra, dec):
    c = _resolve_target_coord('', ra, dec)
    assert abs(c.ra.deg - 39.97) < 1e-3 and abs(c.dec.deg + 1.58) < 1e-3
