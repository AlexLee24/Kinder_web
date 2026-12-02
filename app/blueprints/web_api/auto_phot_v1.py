"""Auto photometry results for API-key clients (GREAT Lab members and admins, or a temporary key from Admin › Site): what each night's run measured, why a
point is TS or w/o TS, a point's cutouts (frame, aligned template, difference), and a rerun of one night's target.

    GET  /api/v1/auto_phot?night=YYYY-MM-DD[&target=NAME]   rows of a night (default: last night), or a target's newest
    GET  /api/v1/auto_phot/<id>                               one row + its run details (failed images, log tail)
    GET  /api/v1/auto_phot/<id>/point?image=NAME             one point: stored values, AutoPhOT's numbers, cutouts
    GET  /api/v1/auto_phot/<id>/point.png?image=NAME&kind=sci|tmpl|diff
    POST /api/v1/auto_phot/<id>/rerun                         measure that night's target again (stacked frames)
    POST /api/v1/auto_phot/<id>/stop                          stop it (every run of that night), e.g. one left after a restart
"""
import logging
from datetime import date

from flask import abort, jsonify, request, send_file, url_for

from . import web_api_bp
from .observation_v1 import _FORBIDDEN, _authenticate_api_key, _is_great_lab_or_admin

logger = logging.getLogger(__name__)


def _user(rerun=False):
    """A temporary key from Admin › Site (ktmp_…), else a user's key or session of a GREAT Lab member or admin."""
    key = (request.headers.get('X-API-Key') or request.args.get('api_key') or '').strip()
    from app.db import temp_keys
    if key.startswith(temp_keys.PREFIX):
        t = temp_keys.lookup(key)
        if not t:
            return None, (jsonify({'success': False, 'error': 'Temporary key unknown, expired or revoked.'}), 401)
        if rerun and not t['rerun']:
            return None, (jsonify({'success': False, 'error': 'This temporary key cannot rerun.'}), 403)
        return {'email': f"temp-key:{t['id']}:{t['created_by']}", 'temp': True}, None
    user, err = _authenticate_api_key()
    if err:
        return None, err
    if not _is_great_lab_or_admin(user):
        return None, (jsonify(_FORBIDDEN), 403)
    return user, None


def _row(row_id):
    from app.db import auto_phot as db
    return db.get(row_id)


@web_api_bp.route('/api/v1/auto_phot', methods=['GET'])
def api_v1_auto_phot():
    _, err = _user()
    if err:
        return err
    from app.db import auto_phot as db
    from app.services import auto_phot
    target = (request.args.get('target') or '').strip()
    try:
        if target:
            rows = db.latest_by_target([target]).get(target) or []
            night = None
        else:
            night = date.fromisoformat(request.args['night']) if request.args.get('night') else auto_phot.last_night()
            rows = db.for_night(night)
    except ValueError:
        return jsonify({'success': False, 'error': 'night must be YYYY-MM-DD'}), 400
    return jsonify({'success': True, 'night': night.isoformat() if night else None,
                    'rows': [auto_phot.api_row(r) for r in rows], 'nights': db.nights(30)})


@web_api_bp.route('/api/v1/auto_phot/<int:row_id>', methods=['GET'])
def api_v1_auto_phot_row(row_id):
    _, err = _user()
    if err:
        return err
    from app.services import auto_phot
    r = _row(row_id)
    if not r:
        return jsonify({'success': False, 'error': 'No such row.'}), 404
    return jsonify({'success': True, 'row': auto_phot.api_row(r), 'details': auto_phot.details(r)})


@web_api_bp.route('/api/v1/auto_phot/<int:row_id>/point', methods=['GET'])
def api_v1_auto_phot_point(row_id):
    _, err = _user()
    if err:
        return err
    from app.services import auto_phot
    r = _row(row_id)
    image = request.args.get('image') or ''
    d = auto_phot.point_detail(r, image) if r else None
    if d is None:
        return jsonify({'success': False, 'error': 'No such point.'}), 404
    d['urls'] = {k: url_for('web_api.api_v1_auto_phot_point_png', row_id=row_id, image=image, kind=k)
                 for k in d['images']}
    return jsonify({'success': True, **d})


@web_api_bp.route('/api/v1/auto_phot/<int:row_id>/point.png', methods=['GET'])
def api_v1_auto_phot_point_png(row_id):
    _, err = _user()
    if err:
        return err
    from app.services import auto_phot
    r = _row(row_id)
    p = auto_phot.point_png(r, request.args.get('image') or '', request.args.get('kind') or '') if r else None
    if not p:
        abort(404)
    resp = send_file(p, mimetype='image/png', max_age=3600)
    resp.headers['X-Content-Type-Options'] = 'nosniff'
    return resp


@web_api_bp.route('/api/v1/auto_phot/<int:row_id>/rerun', methods=['POST'])
def api_v1_auto_phot_rerun(row_id):
    user, err = _user(rerun=True)
    if err:
        return err
    from app.core import rate_limit
    from app.services import auto_phot
    if not rate_limit.allow(f"auto-phot-retry:{user.get('email')}", 10, 600):
        return jsonify({'success': False, 'error': 'Too many reruns; wait a few minutes.'}), 429
    r = _row(row_id)
    if not r:
        return jsonify({'success': False, 'error': 'No such row.'}), 404
    if r['status'] in ('queued', 'running'):
        return jsonify({'success': False, 'error': 'Already measuring.'}), 409
    if r['status'] == 'skipped':
        return jsonify({'success': False, 'error': 'EP targets are left to the EP pipeline.'}), 400
    night = r['night'] if isinstance(r['night'], date) else date.fromisoformat(str(r['night']))
    auto_phot.queue_retry(night, r['target'], r['telescope'])
    logger.info('auto_phot: %s asked (API) to measure %s %s %s again', user.get('email'), night, r['target'], r['telescope'])
    return jsonify({'success': True, 'queued': {'night': night.isoformat(), 'target': r['target'], 'telescope': r['telescope']}})


@web_api_bp.route('/api/v1/auto_phot/<int:row_id>/stop', methods=['POST'])
def api_v1_auto_phot_stop(row_id):
    user, err = _user(rerun=True)
    if err:
        return err
    from app.services import auto_phot
    r = _row(row_id)
    if not r:
        return jsonify({'success': False, 'error': 'No such row.'}), 404
    night = r['night'] if isinstance(r['night'], date) else date.fromisoformat(str(r['night']))
    auto_phot.request_stop(night, r['target'], r['telescope'])
    logger.info('auto_phot: %s stopped (API) %s %s %s', user.get('email'), night, r['target'], r['telescope'])
    return jsonify({'success': True})
