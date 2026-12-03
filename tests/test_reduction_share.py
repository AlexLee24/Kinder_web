"""Calibrated frames shared by a link + password, no login."""
import json

from app.services.pipeline import reduce


def _batch(tmp_path, monkeypatch):
    root = tmp_path / 'red'
    d = root / '20261203-003646-314b'
    (d / 'results').mkdir(parents=True)
    (d / 'results' / 'a.fits').write_bytes(b'SIMPLE')
    (d / 'batch.json').write_text(json.dumps({'id': d.name, 'owner': 'o', 'files': {}}))
    monkeypatch.setattr(reduce, 'root', lambda: root)
    return d.name


def test_share_flow(app, tmp_path, monkeypatch):
    bid = _batch(tmp_path, monkeypatch)
    s = reduce.share_create(bid, 'abcd', user='o')
    assert reduce.find_share(s['token'])[0] == bid
    assert 'hash' not in reduce.shares(bid)[0]
    c = app.test_client()
    url = f"/pipeline/calibrated/{s['token']}"
    r = c.get(url + '/file/a.fits')
    assert r.status_code == 302 and r.headers['Location'].endswith(url)
    assert c.post(url, data={'password': 'nope'}).status_code == 403
    assert c.post(url, data={'password': 'abcd'}).status_code == 302
    page = c.get(url)
    assert page.status_code == 200 and b'a.fits' in page.data
    assert c.get(url + '/file/a.fits').data == b'SIMPLE'
    reduce.share_stop(bid, s['id'])
    assert c.get(url).status_code == 404


def test_shared_links_skip_lab_gate():
    from app.blueprints.private_area.lab_pages import page_for_path
    assert page_for_path('/pipeline/results/abc') is None
    assert page_for_path('/pipeline/calibrated/abc/file/x.fits') is None
    assert page_for_path('/pipeline/reduction/b1') == 'pipeline'
