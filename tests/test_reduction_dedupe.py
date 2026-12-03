"""Reduction uploads skip a frame already in the batch (same name or same header)."""
import json

import numpy as np
from astropy.io import fits

from app.services.pipeline import reduce


def _fits(date='2026-12-02T15:44:10', filt='ip_Astrodon_2018'):
    import io
    h = fits.Header({'IMAGETYP': 'Light', 'OBJECT': 'AT2026alof', 'FILTER': filt,
                     'EXPTIME': 150.0, 'DATE-OBS': date, 'TELESCOP': 'SLT'})
    buf = io.BytesIO()
    fits.PrimaryHDU(np.zeros((4, 4), dtype='int16'), h).writeto(buf)
    return buf.getvalue()


def _batch(tmp_path, monkeypatch):
    d = tmp_path / 'b1'
    (d / 'raw').mkdir(parents=True)
    (d / 'batch.json').write_text(json.dumps({'files': {}}))
    monkeypatch.setattr(reduce, 'bdir', lambda bid, must=True: d)
    monkeypatch.setattr(reduce, '_busy', lambda bid: None)
    return d


def _send(name, data):
    return reduce.upload_chunk('b1', name, 0, len(data), data)


def test_same_name_skipped(tmp_path, monkeypatch):
    d = _batch(tmp_path, monkeypatch)
    assert _send('a.fts', _fits())['name'] == 'a.fts'
    r = _send('a.fts', _fits())
    assert r['skipped'] == 'a.fts' and r['done']


def test_same_header_other_name_skipped(tmp_path, monkeypatch):
    d = _batch(tmp_path, monkeypatch)
    _send('a.fts', _fits())
    r = _send('a_1_.fts', _fits())
    assert r == {'done': True, 'skipped': 'a_1_.fts', 'same_as': 'a.fts'}
    assert not (d / 'raw' / 'a_1_.fts').exists()
    assert list(json.loads((d / 'batch.json').read_text())['files']) == ['a.fts']


def test_different_frames_kept(tmp_path, monkeypatch):
    d = _batch(tmp_path, monkeypatch)
    _send('a.fts', _fits())
    assert 'skipped' not in _send('b.fts', _fits(date='2026-12-02T15:47:01'))
    assert 'skipped' not in _send('c.fts', _fits(filt='gp_Astrodon_2018'))
