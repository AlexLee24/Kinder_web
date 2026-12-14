"""Astronomy tools, planners, LC plotter, CASTOR ETC, finding chart and the public REST API — exposure_time_calculator (split from astronomy_tools_routes.py)."""
import os
import logging
from flask import render_template, request, jsonify, Response
from . import astronomy_tools_bp
from .helpers import (NO_FLATNESS, apply_sky_overrides_doc, _CASTOR_ETC_BODY_PATH, _CASTOR_ETC_SIMPLE_BODY_PATH, _CASTOR_PRESETS_PATH,
                      castor_presets, zero_flatness)

logger = logging.getLogger(__name__)
CAMERA_NAMES = {'SLT_DZ936': 'Andor936', 'SLT_DU934P': 'Andor934'}


@astronomy_tools_bp.route('/exposure_time_calculator')
def exposure_time_calculator():
    # castor_etc_body.html (Advanced) and castor_etc_simple_body.html (Simple) are copied
    # verbatim from CASTOR's src/castorGUI/frontend (etc_body.html, etc_simple_body.html).
    # They are deliberately read as raw text and injected with `| safe` rather than
    # `{% include %}`d: one of their HTML comments contains a literal example
    # `{% include 'castor_etc_body.html' %}` line, which Jinja would execute if it
    # parsed the file — recursing into the file itself. Injecting raw text mirrors how
    # CASTOR's own server.py mounts the partials, and keeps the files byte-for-byte
    # identical to the engine repo's copies.
    with open(_CASTOR_ETC_BODY_PATH, encoding='utf-8') as f:
        castor_etc_body = f.read()
    with open(_CASTOR_ETC_SIMPLE_BODY_PATH, encoding='utf-8') as f:
        castor_etc_simple_body = f.read()
    return render_template(
        'exposure_time_calculator.html',
        current_path='/exposure_time_calculator',
        castor_etc_body=castor_etc_body,
        castor_etc_simple_body=castor_etc_simple_body,
    )

@astronomy_tools_bp.route('/api/exposure_time_calculator/presets')
def api_exposure_time_calculator_presets():
    """Thin passthrough of CASTOR's own hardware preset file — no data duplicated here.
    Served as raw bytes (not jsonify) so the file's key order is preserved; Flask's
    jsonify alphabetizes keys by default, which would scramble the intended
    first-listed-is-default preset order."""
    if not os.path.isfile(_CASTOR_PRESETS_PATH):
        return jsonify({'error': 'Presets file not found'}), 404
    import json
    with open(_CASTOR_PRESETS_PATH, encoding='utf-8') as f:
        doc = json.load(f)                       # dicts keep the file's order
    # the SLT cameras under the names the lab uses (CASTOR's own file keeps its descriptive ones)
    for key, name in CAMERA_NAMES.items():
        for prof in (doc.get('profiles') or {}).values():
            cam = (prof.get('cameras') or {}).get(key)
            if isinstance(cam, dict):
                cam['name'] = name
    apply_sky_overrides_doc(doc)                 # per-filter skies CASTOR lacks (helpers.SKY_OVERRIDES)
    if NO_FLATNESS:                              # the flatness term is left out on Kinder (helpers.NO_FLATNESS)
        for prof in (doc.get('profiles') or {}).values():
            for cam in (prof.get('cameras') or {}).values():
                if isinstance(cam, dict) and isinstance(cam.get('camera'), dict):
                    cam['camera'].pop('background_flatness_fraction', None)
    return Response(json.dumps(doc, ensure_ascii=False), mimetype='application/json')

def _castor_validation_error_response(e):
    messages = [
        '{}: {}'.format('.'.join(str(p) for p in err['loc']), err['msg'])
        for err in e.errors()
    ]
    return jsonify({'error': '; '.join(messages) or 'Invalid input'}), 400

@astronomy_tools_bp.route('/api/exposure_time_calculator', methods=['POST'])
def api_exposure_time_calculator():
    from pydantic import ValidationError
    from castor.schema import ObservationRequest
    from castor.calculator import run_calculation

    data = request.get_json(silent=True)
    if not data:
        return jsonify({'error': 'No data provided'}), 400
    try:
        obs_request = zero_flatness(ObservationRequest.model_validate(data))
        result = run_calculation(obs_request)
        return jsonify(result.model_dump())
    except ValidationError as e:
        return _castor_validation_error_response(e)
    except Exception:
        logger.exception('exposure time calculation failed')
        return jsonify({'error': 'Calculation failed; check the input values.'}), 400

def _limit_mag(catalogue, common, exp_s, frames, snr):
    """The magnitude at which `frames` × `exp_s` s reach `snr`, from one CASTOR run: its per-frame noise budget
    (signal and source variance scale with the flux; sky, dark and readout do not; flatness adds per stack) solved
    for the flux.  Checked against CASTOR at the answer to 1e-12 (SLT u, LOT r)."""
    import math
    from castorCLI import plan
    mag0 = 20.0
    _labels, _caveats, run = plan._setup(catalogue, **{**common, 'mag': mag0})
    resp = run({'type': 'solve_snr', 'num_exposures': int(frames), 'single_exp_time': float(exp_s)})
    if resp.ephemeris.target_elevation_deg <= 0:
        return None, resp
    n = resp.noise.single.model_dump()
    s0 = n['signal']
    if not s0 or s0 <= 0:
        return None, resp
    k = n['source_variance'] / s0
    bkg = n['sky_variance'] + n['dark_variance'] + n['readout_variance']
    c = n.get('flatness_variance') or 0.0
    N, S = float(frames), float(snr)
    s = (S * S * N * k + math.sqrt((S * S * N * k) ** 2 + 4 * N * N * S * S * (N * bkg + N * N * c))) / (2 * N * N)
    return mag0 - 2.5 * math.log10(s / s0), resp


@astronomy_tools_bp.route('/api/exposure_time_calculator/quick', methods=['POST'])
def api_exposure_time_calculator_quick():
    """Simple mode: hardware + target, then a goal, for one filter or several (``filters``: a list).
    ``solve_time`` (default) takes target_snr and answers with a frame length and count; ``solve_snr`` takes
    single_exp_time and num_exposures and answers with the SNR they reach; ``solve_limit`` takes the frames and
    limit_snr and answers with the faintest magnitude they reach.  Every answer also carries ``limit_mag``: the
    magnitude reaching limit_snr (default 5) with the frames given or planned.  One filter (and not solve_limit)
    answers as before plus limit_mag; several answer ``{multi: true, results: [one per filter]}``.
    The planner is CASTOR's (castorCLI/plan.py), as in its own server.py."""
    from pydantic import ValidationError
    from castorCLI import plan

    data = request.get_json(silent=True)
    if not data:
        return jsonify({'error': 'No data provided'}), 400
    goal = data.get('goal') or 'solve_time'
    if goal not in ('solve_time', 'solve_snr', 'solve_limit'):
        return jsonify({'error': f'Unknown goal {goal!r}: use solve_time, solve_snr or solve_limit.'}), 400
    filters = data.get('filters')
    if not isinstance(filters, list) or not filters:
        filters = [data.get('filter') or None]
    filters = [str(f) for f in filters if f][:8] or [None]
    try:
        limit_snr = float(data.get('limit_snr') or 5)
        if limit_snr <= 0:
            raise plan.QuickInputError('The S/N of the limiting magnitude must be positive.')
        ra, dec = plan.parse_coordinates(data.get('ra'), data.get('dec'))
        common = dict(
            site=data.get('site'),
            telescope=data.get('telescope') or None,
            camera=data.get('camera') or None,
            ra=ra, dec=dec,
            observing_time_utc=data.get('observing_time_utc'),
            fwhm=float(data['fwhm']),
        )
        if goal != 'solve_limit':
            common['mag'] = float(data['mag'])
        catalogue = castor_presets()
        results = []
        for f in filters:
            one = {**common, 'optic_filter': f}
            if goal == 'solve_limit':
                exp_s, frames = float(data['single_exp_time']), float(data.get('num_exposures', 1))
                if not (exp_s > 0) or not (frames >= 1 and frames.is_integer()):
                    raise plan.QuickInputError('Give a positive exposure time and a whole number of exposures.')
                lim, resp = _limit_mag(catalogue, one, exp_s, frames, limit_snr)
                labels = catalogue.labels(one['site'], one['telescope'], one['camera'], f)
                result = {'goal': 'solve_limit', 'labels': labels, 'conditions': plan._conditions(resp, common['fwhm']),
                          'status': 'ok' if lim is not None else 'below_horizon',
                          'chosen': {'exp_s': exp_s, 'frames': int(frames), 'total_s': exp_s * frames,
                                     'elapsed_s': (exp_s + plan.READOUT_OVERHEAD_S) * frames,
                                     'saturates': exp_s >= float(resp.core.saturation_time_limit)},
                          'readout_overhead_s': plan.READOUT_OVERHEAD_S,
                          'warnings': list(resp.flags.warnings)}
            elif goal == 'solve_snr':
                result = plan.compute_snr(catalogue, **one,
                                          single_exp_time=float(data['single_exp_time']),
                                          num_exposures=float(data.get('num_exposures', 1)))
                lim = None
                if result.get('status') != 'below_horizon':
                    lim, _ = _limit_mag(catalogue, one, result['chosen']['exp_s'], result['chosen']['frames'], limit_snr)
            else:
                result = plan.compute_plan(catalogue, **one, target_snr=float(data['target_snr']))
                lim = None
                rec = result.get('recommended')
                if rec:
                    lim, _ = _limit_mag(catalogue, one, rec['exp_s'], rec['frames'], limit_snr)
            result['filter'] = f
            result['limit_mag'] = lim
            result['limit_snr'] = limit_snr
            results.append(result)
        if len(results) == 1 and goal != 'solve_limit':
            return jsonify(results[0])
        return jsonify({'multi': True, 'goal': goal, 'limit_snr': limit_snr, 'results': results})
    except plan.QuickInputError as e:
        return jsonify({'error': str(e)}), 400
    except ValidationError as e:
        return _castor_validation_error_response(e)
    except (KeyError, TypeError, ValueError):
        wanted = {'solve_snr': 'magnitude, exposure time', 'solve_limit': 'exposure time, S/N',
                  'solve_time': 'magnitude, target SNR'}[goal]
        return jsonify({'error': f'Fill in the {wanted} and seeing.'}), 400
    except Exception:
        logger.exception('quick exposure time calculation failed')
        return jsonify({'error': 'Calculation failed; check the input values.'}), 400

@astronomy_tools_bp.route('/api/exposure_time_calculator/batch', methods=['POST'])
def api_exposure_time_calculator_batch():
    from pydantic import ValidationError
    from castor.schema import BatchObservationRequest
    from castor.batch_calculator import run_batch_calculation

    data = request.get_json(silent=True)
    if not data:
        return jsonify({'error': 'No data provided'}), 400
    try:
        batch_request = zero_flatness(BatchObservationRequest.model_validate(data))
        result = run_batch_calculation(batch_request)
        return jsonify(result.model_dump())
    except ValidationError as e:
        return _castor_validation_error_response(e)
    except Exception:
        logger.exception('exposure time calculation failed')
        return jsonify({'error': 'Calculation failed; check the input values.'}), 400
