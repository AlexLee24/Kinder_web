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


def _targets_file(tmp_path, monkeypatch):
    targets = [
        {'name': 'AT2026afqt', 'where': 'studio', 'path': '/s/AT2026afqt',
         'items': [['SLT', 'DZ936', "g'", '2026-11-21', 3, 450.0], ['SLT', 'DZ936', "r'", '2026-11-21', 1, 150.0],
                   ['SLT', 'DZ936', "g'", '2026-12-01', 2, 300.0]]},
        {'name': 'AT2026afqt', 'where': 'nas', 'path': '/n/AT2026afqt',
         'items': [['LOT', 'Sophia', "i'", '2026-09-01', 4, 1200.0]]},
        {'name': 'SN 2024ggi', 'where': 'nas', 'path': '/n/SN 2024ggi',
         'items': [['SLT', 'DU934P', "g'", '2024-04-14', 40, 12000.0]]},
    ] + [{'name': f'T{i:03d}', 'where': 'nas', 'path': f'/n/T{i:03d}',
          'items': [['SLT', 'DU934P', "r'", f'2025-01-{1 + i % 28:02d}', 1, 60.0]]} for i in range(30)]
    f = tmp_path / 'data_targets.json'
    f.write_text(json.dumps({'generated': '2026-12-14T08:00:00+00:00', 'targets': targets}))
    monkeypatch.setattr(ds, 'TARGETS_FILE', f)
    ds._targets_cache.clear()


def test_search_ignores_case_spaces_and_tns_prefixes(tmp_path, monkeypatch):
    _targets_file(tmp_path, monkeypatch)
    for q in ('afqt', 'AT 2026AFQT', 'SN2026afqt', '2026afqt'):
        assert [r['name'] for r in ds.search(q)['results']] == ['AT2026afqt'], q
    assert [r['name'] for r in ds.search('2024ggi')['results']] == ['SN 2024ggi']
    hit = ds.search('afqt')['results'][0]
    assert hit['where'] == ['studio', 'nas'] and hit['frames'] == 10 and hit['nights'] == 3
    assert hit['filters'] == ["g'", "r'", "i'"] and hit['first'] == '2026-09-01' and hit['last'] == '2026-12-01'


def test_search_narrows_by_telescope_filter_year_and_place(tmp_path, monkeypatch):
    _targets_file(tmp_path, monkeypatch)
    assert ds.search('afqt', tel='LOT')['results'][0]['frames'] == 4
    assert ds.search('afqt', filt="r'")['results'][0]['frames'] == 1
    assert ds.search('afqt', where='studio')['results'][0]['where'] == ['studio']
    assert ds.search('', year='2024')['total'] == 1
    assert ds.search('afqt', year='2023')['total'] == 0


def test_search_pages_newest_first(tmp_path, monkeypatch):
    _targets_file(tmp_path, monkeypatch)
    first = ds.search('', limit=10)
    assert first['total'] == 32 and len(first['results']) == 10 and first['results'][0]['name'] == 'AT2026afqt'
    rest = ds.search('', limit=10, offset=30)
    assert len(rest['results']) == 2 and rest['offset'] == 30


def test_a_target_lists_its_places_filters_and_nights(tmp_path, monkeypatch):
    _targets_file(tmp_path, monkeypatch)
    d = ds.detail('AT2026afqt')
    assert {p['where']: p['path'] for p in d['places']} == {'studio': '/s/AT2026afqt', 'nas': '/n/AT2026afqt'}
    assert [n['night'] for n in d['nights_list']] == ['2026-12-01', '2026-11-21', '2026-09-01']
    assert d['nights_list'][1]['rows'] == [{'tel': 'SLT', 'cam': 'DZ936', 'filter': "g'", 'frames': 3, 'exp_s': 450.0},
                                           {'tel': 'SLT', 'cam': 'DZ936', 'filter': "r'", 'frames': 1, 'exp_s': 150.0}]
    g = next(f for f in d['by_filter'] if f['filter'] == "g'")
    assert g['frames'] == 5 and g['nights'] == 2
    assert ds.detail('nothing') is None


def test_most_observed_targets(tmp_path, monkeypatch):
    _targets_file(tmp_path, monkeypatch)
    assert [r['name'] for r in ds.top_targets('frames', 'all', 2)] == ['SN 2024ggi', 'AT2026afqt']
    assert ds.top_targets('nights', 'all', 1)[0]['name'] == 'AT2026afqt'
    assert ds.top_targets('frames', 'studio', 5)[0]['frames'] == 6


def test_search_api_and_detail_api(client_factory, monkeypatch, tmp_path, no_account_rows):
    _targets_file(tmp_path, monkeypatch)
    from app.blueprints.private_area import pipeline as pl
    monkeypatch.setattr(pl, 'can_access_page', lambda key: True)
    c = client_factory('member')
    r = c.get('/pipeline/data/targets?q=afqt').get_json()
    assert r['success'] and r['total'] == 1 and r['results'][0]['name'] == 'AT2026afqt'
    r = c.get('/pipeline/data/targets?offset=10').get_json()
    assert r['offset'] == 10 and len(r['results']) == 10
    r = c.get('/pipeline/data/target?name=AT2026afqt').get_json()
    assert r['success'] and len(r['target']['nights_list']) == 3
    assert c.get('/pipeline/data/target?name=nope').status_code == 404


def test_one_target_however_its_folders_are_spelled(tmp_path, monkeypatch):
    f = tmp_path / 'data_targets.json'
    f.write_text(json.dumps({'generated': 'x', 'targets': [
        {'name': 'SN2025wny', 'where': 'studio', 'path': '/s/SN2025wny', 'items': [['LOT', 'Sophia', "r'", '2025-12-01', 5, 1500.0]]},
        {'name': '2025wny', 'where': 'nas', 'path': '/n/2025wny', 'items': [['LOT', 'Sophia', "g'", '2025-11-06', 2, 600.0]]},
    ]}))
    monkeypatch.setattr(ds, 'TARGETS_FILE', f)
    ds._targets_cache.clear()
    hit, = ds.search('wny')['results']
    assert hit['name'] == 'SN2025wny' and hit['frames'] == 7 and hit['where'] == ['studio', 'nas']
    d = ds.detail('2025wny')
    assert d['name'] == 'SN2025wny' and {p['folder'] for p in d['places']} == {'SN2025wny', '2025wny'}
    assert len(ds.top_targets()) == 1


def test_search_sorts_as_asked(tmp_path, monkeypatch):
    _targets_file(tmp_path, monkeypatch)
    names = lambda sort: [r['name'] for r in ds.search('', limit=40, sort=sort)['results']]  # noqa: E731
    assert names('newest')[0] == 'AT2026afqt'
    assert names('oldest')[0] == 'SN 2024ggi'
    assert names('frames')[0] == 'SN 2024ggi' and names('frames')[1] == 'AT2026afqt'
    assert names('nights')[0] == 'AT2026afqt'
    assert names('exposure')[0] == 'SN 2024ggi'
    assert names('name')[:2] == ['SN 2024ggi', 'AT2026afqt']          # 2024ggi < 2026afqt < T000…
    assert names('bogus') == names('newest')


def test_the_leader_board_sorts_every_way(tmp_path, monkeypatch):
    _targets_file(tmp_path, monkeypatch)
    top = lambda by: [r['name'] for r in ds.top_targets(by, 'all', 40)]  # noqa: E731
    assert top('frames')[0] == 'SN 2024ggi'
    assert top('nights')[0] == 'AT2026afqt'
    assert top('exp_h')[0] == 'SN 2024ggi'
    assert top('filters')[0] == 'AT2026afqt'                        # g', r', i'
    assert top('span')[0] == 'AT2026afqt'                           # 2026-09-01 … 2026-12-01
    assert top('newest')[0] == 'AT2026afqt'
    assert top('oldest')[0] == 'SN 2024ggi'
    assert ds.top_targets('span', 'all', 1)[0]['span_days'] == 91
    assert top('bogus') == top('frames')


def test_every_nas_mount_saves_its_space_for_admin_system(tmp_path, monkeypatch):
    from app.services.bots import nas_backup as nb
    from app.services.system import monitor
    monkeypatch.setattr(nb, 'SPACE_FILE', tmp_path / 'nas_space.json')
    monkeypatch.setenv('NAS_IP', '10.0.0.9')
    monkeypatch.setenv('NAS_PATH', 'great_data/Auto_Backup')
    monkeypatch.setattr(nb, 'find_mount', lambda ip, share: tmp_path)     # already mounted (e.g. Finder)
    monkeypatch.setattr(monitor, '_nas_check_file', lambda: tmp_path / 'nas_check.json')
    assert monitor.nas() == {'configured': True, 'target': 'smb://10.0.0.9/great_data/Auto_Backup',
                             'checking': False, 'check_error': ''}
    mp, ours = nb.mount(nb.settings())
    assert (mp, ours) == (tmp_path, False)
    n = monitor.nas()
    assert n['total'] > 0 and 0 <= n['used_pct'] <= 100 and n['target'] == 'smb://10.0.0.9/great_data/Auto_Backup' and n['at']
    monkeypatch.delenv('NAS_IP')
    monkeypatch.delenv('NAS_PATH')
    assert monitor.nas() is None


def test_nas_space_comes_from_df_not_the_32_bit_statvfs(monkeypatch):
    """macOS statvfs on the 76 TB share gave total 25 GB, free 34 GB; df -k is right."""
    import subprocess as sp
    from app.services.bots import nas_backup as nb
    df = ('Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n'
          '//u@100.77.208.119/great_data 81629411632 8581542744 73047868888 11% 8581542742 73047868888 11% /x\n')
    monkeypatch.setattr(nb.subprocess, 'run', lambda *a, **k: sp.CompletedProcess(a, 0, stdout=df, stderr=''))
    assert nb.disk_space('/x') == (81629411632 * 1024, 73047868888 * 1024)
    monkeypatch.setattr(nb.subprocess, 'run', lambda *a, **k: sp.CompletedProcess(a, 1, stdout='', stderr='no'))
    monkeypatch.setattr(nb.shutil, 'disk_usage', lambda p: type('U', (), {'total': 25633800192, 'free': 34227052544})())
    assert nb.disk_space('/x') is None                                  # free > total: not believed


def test_check_now_mounts_measures_and_unmounts(tmp_path, monkeypatch):
    from app.services.bots import nas_backup as nb
    from app.services.system import monitor
    monkeypatch.setattr(nb, 'SPACE_FILE', tmp_path / 'nas_space.json')
    monkeypatch.setattr(monitor, '_nas_check_file', lambda: tmp_path / 'nas_check.json')
    monkeypatch.setenv('NAS_IP', '10.0.0.9')
    monkeypatch.setenv('NAS_PATH', 'great_data/Auto_Backup')
    monkeypatch.setenv('NAS_USER', 'u')
    monkeypatch.setenv('NAS_PWD', 'p')
    calls = []
    def fake_mount(s):
        nb.record_space(tmp_path)
        calls.append('mount')
        return tmp_path, True
    monkeypatch.setattr(nb, 'mount', fake_mount)
    monkeypatch.setattr(nb, 'unmount', lambda mp: calls.append('unmount'))
    monkeypatch.setattr(monitor.threading, 'Thread', lambda target, **k: type('T', (), {'start': lambda self: target()})())
    assert monitor.check_nas() is True
    assert calls == ['mount', 'unmount']
    n = monitor.nas()
    assert n['total'] > 0 and n['checking'] is False and n['check_error'] == ''

    def failing(s):
        raise RuntimeError('Mounting smb://10.0.0.9/great_data timed out')
    monkeypatch.setattr(nb, 'mount', failing)
    assert monitor.check_nas() is True
    assert 'timed out' in monitor.nas()['check_error']


def test_check_now_is_admin_only(client_factory, no_account_rows):
    assert client_factory('member').post('/api/admin/system/nas_check').status_code == 403


def _two_places(tmp_path, monkeypatch):
    """SN2025wny: 2 frames in the studio folder, 1 in the NAS folder (spelled 2025wny), plus a stray non-FITS."""
    import contextlib
    studio, nas = tmp_path / 'studio', tmp_path / 'nas'
    a = 'Calibrated_SN2025wny_D2025-12-01T101010_T101010_rp_Astrodon_2019_LOT_SOPHIA-2048BX-S-N-04396017_bin1_gain0_92_300sec_MJD1.fits'
    b = a.replace('T101010_T101010_rp', 'T111111_T111111_gp')
    c = 'Calibrated_2025wny_D2025-11-06T120000_T120000_gp_Astrodon_2019_LOT_SOPHIA-2048BX-S-N-04396017_bin1_gain0_92_300sec_MJD1.fits'
    (studio / 'SN2025wny').mkdir(parents=True)
    (studio / 'SN2025wny' / a).write_bytes(b'A' * 3000)
    (studio / 'SN2025wny' / b).write_bytes(b'B' * 10)
    (studio / 'SN2025wny' / 'notes.txt').write_text('x')
    (nas / '2025wny' / 'sub').mkdir(parents=True)
    (nas / '2025wny' / 'sub' / c).write_bytes(b'C' * 20)
    (tmp_path / 'secret.fits').write_bytes(b'S')
    f = tmp_path / 'data_targets.json'
    f.write_text(json.dumps({'generated': 'x', 'targets': [
        {'name': 'SN2025wny', 'where': 'studio', 'path': str(studio / 'SN2025wny'), 'items': [['LOT', 'Sophia', "r'", '2025-12-01', 2, 600.0]]},
        {'name': '2025wny', 'where': 'nas', 'path': str(nas / '2025wny'), 'items': [['LOT', 'Sophia', "g'", '2025-11-06', 1, 300.0]]},
    ]}))
    monkeypatch.setattr(ds, 'TARGETS_FILE', f)
    ds._targets_cache.clear()

    @contextlib.contextmanager
    def place(where):
        yield studio if where == 'studio' else nas
    monkeypatch.setattr(ds, '_place', place)
    return a, b, c


def test_files_lists_every_frame_in_both_places(tmp_path, monkeypatch):
    a, b, c = _two_places(tmp_path, monkeypatch)
    d = ds.files('2025wny')
    assert [p['ok'] for p in d['places']] == [True, True]
    got = {(f['where'], f['rel']) for f in d['files']}
    assert got == {('studio', a), ('studio', b), ('nas', f'sub/{c}')}
    first = d['files'][0]
    assert first['night'] == '2025-12-01' and first['time'] == '11:11:11' and first['filter'] == "g'" and first['cam'] == 'Sophia'
    assert ds.files('nope') is None


def test_the_zip_holds_only_the_picked_frames_inside_the_folder(tmp_path, monkeypatch):
    import io
    import zipfile
    a, b, c = _two_places(tmp_path, monkeypatch)
    sel = ds.resolve_selection('SN2025wny', [f'studio:{a}', f'nas:sub/{c}', 'studio:../secret.fits', 'studio:notes.txt',
                                             'elsewhere:x.fits', f'studio:/{a}'])
    assert sel == [('studio', 'SN2025wny', a), ('nas', '2025wny', f'sub/{c}')]
    z = zipfile.ZipFile(io.BytesIO(b''.join(ds.stream_zip(sel))))
    assert sorted(z.namelist()) == sorted([f'SN2025wny/{a}', f'2025wny/sub/{c}'])
    assert z.read(f'SN2025wny/{a}') == b'A' * 3000 and z.testzip() is None


def test_files_and_download_api(client_factory, monkeypatch, tmp_path, no_account_rows):
    a, b, c = _two_places(tmp_path, monkeypatch)
    from app.blueprints.private_area import pipeline as pl
    monkeypatch.setattr(pl, 'can_access_page', lambda key: True)
    cl = client_factory('member')
    r = cl.get('/pipeline/data/files?name=SN2025wny').get_json()
    assert r['success'] and len(r['files']) == 3
    r = cl.post('/pipeline/data/download', data={'name': 'SN2025wny', 'f': [f'studio:{b}']})
    assert r.status_code == 200 and r.mimetype == 'application/zip'
    assert 'SN2025wny_frames.zip' in r.headers['Content-Disposition']
    assert cl.post('/pipeline/data/download', data={'name': 'SN2025wny', 'f': ['studio:../secret.fits']}).status_code == 400
