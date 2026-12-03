"""AT2026abc finds SN2026abc in Kinder (prefix ignored), and Look up uses Kinder before Sesame."""
from app.blueprints.astronomy_tools import planner


def test_prefix_ignored(app, monkeypatch):
    seen = []

    def fake(search_term, **k):
        seen.append(search_term)
        return [{'name_prefix': 'SN', 'name': '2026alof', 'ra': 80.6, 'declination': -11.5,
                 'internal_names': 'GOTO26nfg'}] if search_term in ('2026alof', 'GOTO26nfg') else []
    monkeypatch.setattr('app.db.transient.search_tns_objects', fake)
    with app.test_request_context('/'):
        rows = planner.kinder_targets('AT2026alof')
        assert seen[0] == '2026alof' and rows[0]['name'] == 'SN2026alof'
        from app.blueprints.private_area.pipeline import _kinder_target
        assert _kinder_target('AT 2026alof')['name'] == 'SN2026alof'
        assert _kinder_target('GOTO26nfg')['ra'] == '80.6'
        assert _kinder_target('AT2026zzzz') is None
