"""Pipeline › DATA: file names → counts by year, filter and camera; the three Pipeline tabs share one access rule."""
import json

import pytest

from app.blueprints.private_area import lab_pages
from app.services.pipeline import data_stats as ds


@pytest.mark.parametrize('name, want', [
    ('Calibrated_AT2026afqt_D2026-11-21T132751_T132751_gp_Astrodon_2018_SLT_Andor-DZ936_bin1_gain0.95_150sec_MJD61365.fits',
     ('SLT', 'DZ936', "g'", 2026, '2026-11-21', 150.0)),
    ('Calibrated_SN 2026yum_D2026-08-18T143558_T143558_up_Astrodon_2018_SLT_Andor-DU934P-BEX2-DD-CCD-26868_bin1_gain2_300sec_MJD61270.fits',
     ('SLT', 'DU934P', "u'", 2026, '2026-08-18', 300.0)),
    ('Calibrated_SN2025wny_D2025-11-16T175344_T175344_rp_Astrodon_2019_LOT_SOPHIA-2048BX-S-N-04396017_bin1_gain0_92_300sec_MJD60995.fits',
     ('LOT', 'Sophia', "r'", 2025, '2025-11-16', 300.0)),
    ('Calibrated_LOT20261025_D2026-10-25_T163109.93_no-filter_LOT_-ASI533MM-Pro_bin1_gain100_2sec_MJD61338.fits',
     ('LOT', 'ASI533MM', 'Clear', 2026, '2026-10-25', 2.0)),
    ('Calibrated_X_D2025-01-02T010203_T010203_B_Johnson_LOT_ASI294MM-PRO_bin1_gain0_60sec_MJD1.fits',
     ('LOT', 'ASI294MM', 'B', 2025, '2025-01-02', 60.0)),
])
def test_a_file_name_says_telescope_camera_filter_year_and_exposure(name, want):
    p = ds.parse(name)
    assert (p['tel'], p['cam'], p['filter'], p['year'], p['night'], p['exp']) == want


def test_names_it_cannot_read_are_none():
    assert ds.parse('stack_rpAstrodon2019_20261116.fits') is None
    assert ds.parse('Calibrated_X_D2026-01-01T000000_T000000_gp.fits') is None


def _tree(root, files):
    for rel in files:
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b'')


def test_a_scan_counts_each_fits_once_and_skips_the_rest(tmp_path):
    _tree(tmp_path, [
        'A/Calibrated_A_D2026-01-02T100000_T100000_gp_x_SLT_Andor-DZ936_bin1_g_100sec_MJD1.fits',
        'A/Calibrated_A_D2026-01-02T101000_T101000_gp_x_SLT_Andor-DZ936_bin1_g_100sec_MJD1.fits',
        'A/sub/Calibrated_A_D2026-01-03T101000_T101000_rp_x_SLT_Andor-DZ936_bin1_g_200sec_MJD1.fits',
        'B/Calibrated_B_D2025-05-05T101000_T101000_gp_x_LOT_SOPHIA-2048_bin1_g_300sec_MJD1.fits',
        'B/notes.csv', 'B/odd.fits', 'loose.fits',
    ])
    res = ds.scan_root(tmp_path)
    assert res['files'] == 5 and res['unparsed'] == 1                 # loose.fits is not in a target folder
    g = res['rows'][('SLT', 'DZ936', "g'", 2026)]
    assert g[0] == 2 and g[1] == 200.0 and g[2] == {'2026-01-02'} and g[3] == {'A'}
    assert res['first'] == '2025-05-05' and res['last'] == '2026-01-03'


def _stats():
    rows = [
        {'where': 'studio', 'tel': 'SLT', 'cam': 'DZ936', 'filter': "g'", 'year': 2026, 'frames': 10, 'exp_h': 0.5,
         'nights': ['2026-01-01'], 'targets': ['A']},
        {'where': 'nas', 'tel': 'SLT', 'cam': 'DU934P', 'filter': "r'", 'year': 2025, 'frames': 20, 'exp_h': 1.5,
         'nights': ['2025-01-01', '2025-01-02'], 'targets': ['B']},
        {'where': 'nas', 'tel': 'LOT', 'cam': 'Sophia', 'filter': "g'", 'year': 2025, 'frames': 5, 'exp_h': 0.4,
         'nights': ['2025-01-01'], 'targets': ['B']},
    ]
    return {'generated': '2026-12-14T08:00:00+00:00', 'rows': rows, 'secs': 1.0,
            'where': {'studio': {'ok': True, 'files': 10, 'targets': 1, 'path': '/s', 'first': '2026-01-01', 'last': '2026-01-01', 'unparsed': 0},
                      'nas': {'ok': True, 'files': 25, 'targets': 1, 'path': '/n', 'first': '2025-01-01', 'last': '2025-01-02', 'unparsed': 0}}}


def test_tables_put_lot_first_and_sum_every_way():
    t = ds.tables(_stats())
    assert t['year_inst']['cols'] == ['LOT · Sophia', 'SLT · DZ936', 'SLT · DU934P']
    assert t['total'] == {'frames': 35, 'exp_h': 2.4, 'nights': 3, 'targets': 2}
    assert t['year_inst']['row_tot'][2025]['frames'] == 25
    assert t['filter_inst']['rows'] == ["g'", "r'"]
    assert t['where_year']['cols'] == ['Studio', 'NAS']
    assert ds.tables(_stats(), 'studio')['total']['frames'] == 10


def test_the_pipeline_tabs_are_one_page_for_access():
    assert lab_pages.PAGES.count('pipeline') == 1
    assert lab_pages.PAGE_HREFS['pipeline'] == '/pipeline'
    assert lab_pages.PAGE_LABELS['pipeline'] == 'Pipeline'
    for path in ('/pipeline', '/pipeline/reduction', '/pipeline/data', '/pipeline/workspace/x'):
        assert lab_pages.page_for_path(path) == 'pipeline'


@pytest.fixture
def no_account_rows(monkeypatch):
    from app.core import auth as core_auth
    monkeypatch.setattr(core_auth, '_get_user_cached', lambda email: None)
    monkeypatch.setattr(lab_pages, 'user_can_open', lambda user, key: bool(user))


def test_the_data_tab_renders_the_tables(client_factory, monkeypatch, tmp_path, no_account_rows):
    f = tmp_path / 'data_stats.json'
    f.write_text(json.dumps(_stats()))
    monkeypatch.setattr(ds, 'STATS_FILE', f)
    from app.blueprints.private_area import pipeline as pl
    monkeypatch.setattr(pl, 'can_access_page', lambda key: True)
    r = client_factory('admin').get('/pipeline/data')
    html = r.get_data(as_text=True)
    assert r.status_code == 200, html[:500]
    assert 'By filter and camera' in html and 'LOT · Sophia' in html and 'Count again' in html
    assert 'href="/pipeline/reduction"' in html and 'href="/pipeline/data"' in html   # the three tabs
    r = client_factory('admin').get('/pipeline/data?where=nas')
    assert r.status_code == 200 and 'aria-current="page">NAS<' in r.get_data(as_text=True)


def test_only_admins_count_again(client_factory, no_account_rows):
    r = client_factory('member').post('/pipeline/data/refresh', json={})
    assert r.status_code == 403
