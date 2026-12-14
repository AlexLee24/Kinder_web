"""Astronomy tools, planners, LC plotter, CASTOR ETC, finding chart and the public REST API — finding_chart (split from astronomy_tools_routes.py)."""
import re
import io
import logging
import numpy as np
from PIL import Image
from flask import render_template, request, jsonify, Response
from astropy.coordinates import SkyCoord
import astropy.units as u
from . import astronomy_tools_bp
from .helpers import _client_ip, _rate_ok_burst
from .finding_chart_render import (
    _fetch_survey_fits,
    _fetch_survey_image,
    _query_nearby_stars,
    _render_finding_chart,
)

logger = logging.getLogger(__name__)


# ===============================================================================
# FINDING CHART
# ===============================================================================
@astronomy_tools_bp.route('/finding_chart')
def finding_chart():
    return render_template('finding_chart.html', current_path='/finding_chart')

def _resolve_target_coord(target_name, ra_str, dec_str):
    """Resolve target coordinates from RA/Dec strings or object name."""
    def _parse_coord(ra_s, dec_s):
        """Try sensible unit combinations; return SkyCoord or raise."""
        # A minus pasted from a document is often U+2212 (or a dash): read it as '-', else the Dec is not a
        # number and a decimal RA was tried as hours first (39.97 -> 15:58:12).
        dashes = str.maketrans({'\u2212': '-', '\u2013': '-', '\u2014': '-', '\u2012': '-', '\ufe63': '-',
                                '\uff0d': '-', '\uff0b': '+'})
        ra_s = str(ra_s).strip().translate(dashes)
        dec_s = str(dec_s).strip().translate(dashes)
        ra_is_decimal = bool(re.match(r'^[+-]?[\d]+\.?[\d]*$', ra_s))
        if ra_is_decimal:                   # a bare number RA is degrees, whatever the Dec looks like
            attempts = [(u.deg, u.deg), (u.hourangle, u.deg)]
        else:
            attempts = [(u.hourangle, u.deg), (u.deg, u.deg)]
        for ra_unit, dec_unit in attempts:
            try:
                return SkyCoord(ra_s, dec_s, unit=(ra_unit, dec_unit))
            except Exception:
                continue
        raise ValueError(f'Cannot parse coordinates: RA={ra_s!r} Dec={dec_s!r}')

    if ra_str or dec_str:
        try:
            return _parse_coord(ra_str, dec_str)
        except Exception:
            if not target_name:
                raise
    if target_name:
        return SkyCoord.from_name(target_name)
    raise ValueError(f'Cannot parse coordinates: RA={ra_str} Dec={dec_str}')

_FOV_MIN_ARCMIN, _FOV_MAX_ARCMIN = 0.5, 60.0
_MAG_LIMIT_MIN, _MAG_LIMIT_MAX = 5.0, 22.0


def _clamp(value, lo, hi):
    return max(lo, min(hi, value))


def _parse_fov(data):
    fov = float(data.get('fov', 10))
    if not np.isfinite(fov):
        raise ValueError('Invalid fov')
    return _clamp(fov, _FOV_MIN_ARCMIN, _FOV_MAX_ARCMIN)


def _safe_chart_basename(name):
    safe = re.sub(r'[^A-Za-z0-9._-]+', '_', str(name or 'target')).strip('_')
    return safe or 'target'

@astronomy_tools_bp.route('/api/simbad/resolve')
def api_simbad_resolve():
    """Finding chart's SIMBAD button: name -> main id, RA/Dec (deg), object type."""
    if not _rate_ok_burst(_client_ip(), 'simbad_resolve', 10, 30.0):
        return jsonify({'error': 'Too many requests; wait a few seconds.'}), 429
    from app.services.astro.simbad_resolve import resolve, SimbadError
    try:
        return jsonify(resolve(request.args.get('name', '')))
    except SimbadError as e:
        return jsonify({'error': str(e)}), 404
    except RuntimeError as e:
        return jsonify({'error': str(e)}), 502


@astronomy_tools_bp.route('/api/finding_chart', methods=['POST'])
def generate_finding_chart():
    """
    Generate a finding chart PNG and return base64 encoded image.
    Fetches base image from DSS/DESI LS/Pan-STARRS, overlays
    target marker and nearby bright star annotations.
    """
    if not _rate_ok_burst(_client_ip(), 'finding_chart', 6, 30.0):
        return jsonify({'error': 'Too many requests; please wait a few seconds.'}), 429
    try:
        data = request.get_json(silent=True)
        if not data or not isinstance(data, dict):
            return jsonify({'error': 'No data provided'}), 400

        # ---- Parse parameters ----
        target_name = data.get('name', 'Target')
        ra_str = data.get('ra', '')
        dec_str = data.get('dec', '')
        survey = data.get('survey', 'DSS2 Red')
        try:
            fov_arcmin = _parse_fov(data)
            mag_limit = float(data.get('mag_limit', 15.0))
            name_limit = float(data.get('name_limit', 10.0))
            if not (np.isfinite(mag_limit) and np.isfinite(name_limit)):
                raise ValueError('non-finite')
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid fov / mag_limit / name_limit'}), 400
        mag_limit = _clamp(mag_limit, _MAG_LIMIT_MIN, _MAG_LIMIT_MAX)
        name_limit = _clamp(name_limit, 0.0, _MAG_LIMIT_MAX)
        invert = data.get('invert', False)
        show_mag   = data.get('show_mag', True)
        show_names = data.get('show_names', True)
        _ms = data.get('max_stars')
        max_stars  = _clamp(int(_ms), 1, 500) if _ms else None
        show_slit       = data.get('show_slit', False)
        slit_length     = float(data.get('slit_length', 20.0))
        slit_width      = float(data.get('slit_width', 1.5))
        slit_pa         = float(data.get('slit_pa', 0.0))
        logs_pre = [f'[INFO] show_mag={show_mag}  show_names={show_names}  max_stars={max_stars}']

        try:
            coord = _resolve_target_coord(target_name, ra_str, dec_str)
        except Exception:
            return jsonify({'error': f'Cannot parse coordinates: RA={ra_str} Dec={dec_str}'}), 400

        ra_deg = coord.ra.deg
        dec_deg = coord.dec.deg

        logs = logs_pre
        logs.append(f'[INFO] Target: {target_name}  RA={ra_deg:.5f}  Dec={dec_deg:.5f}')
        logs.append(f'[INFO] Survey={survey}  FOV={fov_arcmin}\' Invert={invert}')

        # ---- Fetch base image ----
        img_data, fetch_logs = _fetch_survey_image(survey, ra_deg, dec_deg, fov_arcmin)
        logs.extend(fetch_logs)
        if img_data is None:
            logs.append(f'[ERROR] Failed to fetch image from {survey}')
            return jsonify({'error': f'Failed to fetch image from {survey}', 'logs': logs}), 500

        img = Image.open(io.BytesIO(img_data))
        if img.mode != 'RGB':
            img = img.convert('RGB')
        logs.append(f'[OK] Image loaded: {img.size[0]}x{img.size[1]} px')

        if invert and 'color' not in survey.lower():
            img_arr = np.array(img)
            img_arr = 255 - img_arr
            img = Image.fromarray(img_arr)
            logs.append('[INFO] Image inverted')

        # ---- Query nearby bright stars from UCAC4 ----
        star_data, band_used, star_logs = _query_nearby_stars(ra_deg, dec_deg, fov_arcmin, mag_limit)
        logs.extend(star_logs)

        # ---- Render the finding chart ----
        png_b64 = _render_finding_chart(
            img, ra_deg, dec_deg, fov_arcmin, target_name,
            star_data, band_used, mag_limit, name_limit, invert, survey,
            show_mag=show_mag, show_names=show_names, max_stars=max_stars,
            show_slit=show_slit, slit_length=slit_length,
            slit_width=slit_width, slit_pa=slit_pa
        )
        logs.append('[OK] Chart rendered successfully')

        return jsonify({
            'success': True,
            'image': png_b64,
            'ra_deg': round(ra_deg, 6),
            'dec_deg': round(dec_deg, 6),
            'fov_arcmin': fov_arcmin,
            'logs': logs
        })

    except Exception:
        logger.exception('finding chart generation failed')
        return jsonify({'error': 'Finding chart generation failed.', 'logs': ['[ERROR] Finding chart generation failed.']}), 500

@astronomy_tools_bp.route('/api/finding_chart/fits', methods=['POST'])
def download_finding_chart_fits():
    """Download FOV-matched raw FITS cutout with WCS metadata when available."""
    if not _rate_ok_burst(_client_ip(), 'finding_chart_fits', 3, 30.0):
        return jsonify({'error': 'Too many requests; please wait a few seconds.'}), 429
    try:
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            return jsonify({'error': 'No data provided'}), 400
        target_name = data.get('name', 'target')
        ra_str = data.get('ra', '')
        dec_str = data.get('dec', '')
        survey = data.get('survey', 'DSS2 Red')
        try:
            fov_arcmin = _parse_fov(data)
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid fov'}), 400

        try:
            coord = _resolve_target_coord(target_name, ra_str, dec_str)
        except Exception:
            return jsonify({'error': f'Cannot parse coordinates: RA={ra_str} Dec={dec_str}'}), 400

        ra_deg = coord.ra.deg
        dec_deg = coord.dec.deg

        fits_bytes, logs = _fetch_survey_fits(survey, ra_deg, dec_deg, fov_arcmin)
        if not fits_bytes:
            return jsonify({
                'error': f'Raw FITS is unavailable for survey {survey}',
                'logs': logs,
            }), 400

        survey_tag = _safe_chart_basename(survey).lower()
        target_tag = _safe_chart_basename(target_name)
        filename = f'{target_tag}_{survey_tag}_{fov_arcmin:.1f}arcmin.fits'

        response = Response(fits_bytes, mimetype='application/fits')
        response.headers['Content-Disposition'] = f'attachment; filename="{filename}"'
        return response
    except Exception:
        logger.exception('finding chart FITS download failed')
        return jsonify({'error': 'FITS download failed.', 'logs': ['[ERROR] FITS download failed.']}), 500
