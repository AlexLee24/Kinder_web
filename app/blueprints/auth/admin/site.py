"""Admin › Site (/admin/site): settings for what the website shows. First section: the sky viewer — which server
Kinder's Aladin views load survey tiles from (CDS / ESA / NASA IRSA; the others are automatic backups), with a live
check of each server and of every survey on each (static/js/admin_site.js + js/hips_fallback.js).
Stored by app/services/aladin_source.py."""
from flask import jsonify, render_template, request

from app.core.auth import admin_required, admin_required_page
from app.services import aladin_source

from . import admin_bp
from .helpers import audit


@admin_bp.route('/admin/site')
@admin_required_page
def site_page():
    return render_template('admin_site.html', current_path='/admin/site',
                           servers=aladin_source.SERVERS, preferred=aladin_source.get_preferred())


@admin_bp.route('/admin/site/aladin', methods=['POST'])
@admin_required
def site_aladin_save():
    data = request.get_json(silent=True) or {}
    key = str(data.get('server') or '').strip().lower()
    if key not in aladin_source.SERVER_KEYS:
        return jsonify({'ok': False, 'error': 'Choose CDS, ESA or IRSA.'}), 400
    before = aladin_source.get_preferred()
    if not aladin_source.set_preferred(key):
        return jsonify({'ok': False, 'error': 'Could not save the setting (database).'}), 500
    audit('site_aladin_server', key, f'from={before}')
    return jsonify({'ok': True, 'config': aladin_source.config()})


# ── Temporary API keys for the auto photometry API (app/db/temp_keys.py) ──
TEMP_KEY_HOURS = (1, 6, 24, 168)


@admin_bp.route('/admin/site/temp_keys')
@admin_required
def site_temp_keys():
    from app.db import temp_keys
    return jsonify({'ok': True, 'keys': temp_keys.recent()})


@admin_bp.route('/admin/site/temp_keys', methods=['POST'])
@admin_required
def site_temp_key_create():
    from flask import session
    from app.db import temp_keys
    data = request.get_json(silent=True) or {}
    try:
        hours = int(data.get('hours') or 0)
    except (TypeError, ValueError):
        hours = 0
    if hours not in TEMP_KEY_HOURS:
        return jsonify({'ok': False, 'error': 'Pick 1 h, 6 h, 24 h or 7 days.'}), 400
    key, row = temp_keys.create(session['user']['email'], hours, str(data.get('label') or '').strip(), bool(data.get('rerun')))
    audit('temp_api_key_create', row['id'], f"hours={hours} rerun={row['rerun']} hint={row['hint']}")
    return jsonify({'ok': True, 'key': key, 'row': row})


@admin_bp.route('/admin/site/temp_keys/<int:key_id>/revoke', methods=['POST'])
@admin_required
def site_temp_key_revoke(key_id):
    from app.db import temp_keys
    if not temp_keys.revoke(key_id):
        return jsonify({'ok': False, 'error': 'No such key, or already revoked.'}), 404
    audit('temp_api_key_revoke', key_id)
    return jsonify({'ok': True})
