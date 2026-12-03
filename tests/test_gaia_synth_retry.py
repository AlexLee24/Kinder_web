"""The VizieR Gaia synthetic photometry fallback tries again when every mirror fails once."""
import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts' / 'pipeline'))
import autophot_templates as kt  # noqa: E402

TABLE = ('RA_ICRS\tDE_ICRS\tumag\tFu\te_Fu\tuFlag\n'
         'deg\tdeg\tmag\tW\tW\t\n---\t---\t---\t---\t---\t-\n'
         '80.6\t-11.5\t17.0\t1e-29\t1e-31\t1\n')


def test_retry_after_failures(tmp_path, monkeypatch):
    calls = []

    def fake(url, timeout):
        calls.append(url)
        if len(calls) <= len(kt.VIZIER_MIRRORS):
            raise TimeoutError('timed out')
        return io.BytesIO(TABLE.encode())
    monkeypatch.setattr('urllib.request.urlopen', fake)
    monkeypatch.setattr('time.sleep', lambda s: None)
    assert kt.gaia_synth_csv(80.6, -11.5, 0.35, ['u'], tmp_path / 'g.csv') == 1
    assert len(calls) == len(kt.VIZIER_MIRRORS) + 1
