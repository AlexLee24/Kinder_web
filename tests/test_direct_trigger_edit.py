"""Direct Trigger: a target on tonight's list can be edited (PUT, same checks as adding)."""
from app.blueprints.private_area import direct_trigger as dt
import app.db.obs as obs
import pytest
from app.blueprints.private_area import lab_pages


@pytest.fixture
def no_account_rows(monkeypatch):
    from app.core import auth as core_auth
    monkeypatch.setattr(core_auth, '_get_user_cached', lambda email: None)
    monkeypatch.setattr(lab_pages, 'user_can_open', lambda user, key: bool(user))

BODY = {'telescope': 'SLT', 'name': 'CASTOR', 'ra': '151.1455', 'dec': '41.2119', 'mag': '', 'priority': 'High',
        'repeat_count': 0, 'auto_exp': False, 'note_gl': 'CASTOR test', 'filters': [{'filter': 'up', 'exp': 300, 'count': 2}]}


def test_edit_saves_the_checked_fields(client_factory, monkeypatch, no_account_rows):
    monkeypatch.setattr(dt, 'can_access_page', lambda key: True)
    seen = {}

    def fake_update(tid, t):
        seen.update(id=tid, **t)
        return {'id': tid, **t}
    monkeypatch.setattr(obs, 'update_direct_trigger_target', fake_update)
    c = client_factory('member')
    r = c.put('/api/direct_trigger/targets/7', json=BODY)
    assert r.status_code == 200 and r.get_json()['target']['priority'] == 'High'
    assert seen['id'] == 7 and seen['ra'] == '151.1455' and seen['filters'] == [{'filter': 'up', 'exp': 300, 'count': 2}]
    assert c.put('/api/direct_trigger/targets/7', json={**BODY, 'note_gl': ''}).status_code == 400
    monkeypatch.setattr(obs, 'update_direct_trigger_target', lambda tid, t: None)
    assert c.put('/api/direct_trigger/targets/8', json=BODY).status_code == 404
