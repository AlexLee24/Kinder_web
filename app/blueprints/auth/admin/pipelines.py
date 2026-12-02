"""Admin › Pipelines (/admin/pipelines): AutoPhOT and Reduction on this server — slots used and free, what runs,
the auto photometry queue, CPU / memory / disk (app/services/pipeline/status.py)."""
from flask import jsonify, render_template

from app.core.auth import admin_required, admin_required_page

from . import admin_bp


@admin_bp.route('/admin/pipelines')
@admin_required_page
def pipelines_page():
    return render_template('admin_pipelines.html', current_path='/admin/pipelines')


@admin_bp.route('/admin/pipelines/status')
@admin_required
def pipelines_status():
    from app.services.pipeline import status
    try:
        return jsonify({'success': True, **status.view()})
    except Exception as e:
        return jsonify({'success': False, 'error': f'{type(e).__name__}: {e}'[:300]}), 500
