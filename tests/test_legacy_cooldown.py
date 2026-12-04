"""Legacy Survey: a timeout makes later bands / runs skip it for LEGACY_COOLDOWN and go straight to Pan-STARRS."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts' / 'pipeline'))
import autophot_templates as at  # noqa: E402


def test_timeout_then_skip(tmp_path, monkeypatch):
    monkeypatch.setattr(at, 'LEGACY_HEALTH', tmp_path / 'health.json')
    calls = []

    def slow(url, params, deadline):
        calls.append(params['layer'])
        raise TimeoutError('not done after 240 s')
    monkeypatch.setattr(at, '_get_within', slow)
    assert at.fetch_legacy(10.0, 5.0, 10, tmp_path, 'g') is None
    assert calls == ['ls-dr10']
    assert at._legacy_bad_since()
    assert at.fetch_legacy(10.0, 5.0, 10, tmp_path, 'r') is None
    assert calls == ['ls-dr10']                       # skipped: no second request
    at._legacy_mark(False)
    assert at._legacy_bad_since() is None
