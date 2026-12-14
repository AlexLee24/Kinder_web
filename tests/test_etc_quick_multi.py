"""Simple-mode ETC: several filters at once and the limiting magnitude (exposure_time_calculator.quick)."""
import pytest

from app.paths import CASTOR_SRC

pytestmark = pytest.mark.skipif(not CASTOR_SRC.is_dir(), reason="vendored CASTOR not present")


BASE = dict(site='lulin', telescope='SLT', ra='109.14', dec='38.35', fwhm=1.4,
            observing_time_utc='2026-12-14T14:00:00Z')


def test_limit_multi_filter(client):
    r = client.post('/api/exposure_time_calculator/quick', json={
        **BASE, 'goal': 'solve_limit', 'filters': ['Sloan_u', 'Sloan_r'],
        'single_exp_time': 300, 'num_exposures': 3, 'limit_snr': 5})
    data = r.get_json()
    assert r.status_code == 200, data
    assert data['multi'] and [x['filter'] for x in data['results']] == ['Sloan_u', 'Sloan_r']
    u, rr = (x['limit_mag'] for x in data['results'])
    assert 18 < u < rr < 25


def test_limit_matches_castor_snr(client):
    """The limiting magnitude fed back in as the target gives the asked S/N."""
    r = client.post('/api/exposure_time_calculator/quick', json={
        **BASE, 'goal': 'solve_limit', 'filters': ['Sloan_g'], 'single_exp_time': 120,
        'num_exposures': 2, 'limit_snr': 10})
    lim = r.get_json()['results'][0]['limit_mag']
    r = client.post('/api/exposure_time_calculator/quick', json={
        **BASE, 'goal': 'solve_snr', 'filter': 'Sloan_g', 'mag': lim,
        'single_exp_time': 120, 'num_exposures': 2})
    data = r.get_json()
    assert abs(data['chosen']['snr'] - 10) < 1e-3          # the limit is solved numerically


def test_single_filter_keeps_old_shape(client):
    r = client.post('/api/exposure_time_calculator/quick', json={
        **BASE, 'goal': 'solve_time', 'filter': 'Sloan_r', 'mag': 19, 'target_snr': 10})
    data = r.get_json()
    assert r.status_code == 200 and not data.get('multi')
    assert data['recommended'] and data['limit_mag'] > 19


def test_lulin_z_sky_is_brighter_than_i(client):
    """z' had no sky of its own and took the site's 21.5 (darker than i'); helpers.SKY_OVERRIDES fixes it."""
    sky = {}
    for f in ('Sloan_i', 'Sloan_z'):
        r = client.post('/api/exposure_time_calculator/quick', json={
            **BASE, 'goal': 'solve_limit', 'filters': [f], 'single_exp_time': 300, 'num_exposures': 1})
        sky[f] = r.get_json()['results'][0]['conditions']['sky_mag_arcsec2']
    assert sky['Sloan_z'] < sky['Sloan_i'] and 18.5 < sky['Sloan_z'] < 19.5
    doc = client.get('/api/exposure_time_calculator/presets').get_json()
    # CASTOR now carries a measured z' sky (#61), so helpers.SKY_OVERRIDES (only for a band without one) stays out
    assert doc['profiles']['lulin']['filters']['Sloan_z']['environment']['mu_dark'] < 19.5
