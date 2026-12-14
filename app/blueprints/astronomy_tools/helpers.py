"""Astronomy tools, planners, LC plotter, CASTOR ETC, finding chart and the public REST API — helpers (split from astronomy_tools_routes.py)."""
import os
import re

import matplotlib
from flask import request

from app.core import rate_limit

matplotlib.use('Agg')

# ── Public API rate limiter (shared across worker processes) ───────────────────
_RL_INTERVAL = 1.0  # seconds

def _client_ip():
    # ProxyFix (configured app-wide) already resolves the real client into remote_addr;
    # never trust the raw X-Forwarded-For header, which the client can spoof.
    return request.remote_addr or ''

def _rate_ok(ip, key, interval=None):
    """Return True and record the timestamp if the request is allowed.
    interval overrides _RL_INTERVAL for this specific call."""
    window = interval if interval is not None else _RL_INTERVAL
    return rate_limit.allow(f'astro:{key}:{ip}', 1, window)

def _rate_ok_burst(ip, key, burst, interval):
    """Allow up to `burst` requests per `interval` seconds for (ip, key), so pages
    that fire a few requests at once aren't rejected."""
    return rate_limit.allow(f'astro:{key}:{ip}', burst, interval)

from app.paths import BLUEPRINTS_DIR, CASTOR_SRC, SHARED_PLOTS_DIR

_SHARE_DIR = str(SHARED_PLOTS_DIR)   # app/data/shared_plots

_SHARE_ID_RE = re.compile(r'^[a-f0-9]{24}$')

_SHARE_TTL_SECS = 60 * 86400  # 60 days

# ===============================================================================
# EXPOSURE TIME CALCULATOR (CASTOR engine)
# ===============================================================================
_CASTOR_ETC_BODY_PATH = os.path.join(
    os.path.dirname(__file__), 'templates', 'castor_etc_body.html'
)
_CASTOR_ETC_SIMPLE_BODY_PATH = os.path.join(
    os.path.dirname(__file__), 'templates', 'castor_etc_simple_body.html'
)

_CASTOR_PRESETS_PATH = str(CASTOR_SRC / 'castorGUI' / 'data' / 'presets.json')

# Kinder leaves CASTOR's background-flatness term out (2026-11-26): CASTOR's 2% comes from one undithered night on
# a large galaxy at 12" apertures (SLT/DU934P, NGC 3621) and caps faint point sources at S/N ~6; it is not applied
# until it is tested on Lulin point-source photometry. CASTOR's own files keep it.
NO_FLATNESS = True


# Per-filter moonless sky that CASTOR's presets do not give yet (environment.mu_dark / zodiacal_share, as g r i
# have). Without one a filter falls back to the site's mu_dark (Lulin 21.5), which made z' darker than i' (20.04):
# wrong way round, z' sky is about a magnitude brighter. 2026-12-14: z' ~18.9 mag/arcsec^2 moonless total, the
# typical dark-site value (SDSS APO 18.8, DES 18.7) shifted by Lulin's i' offset; not measured at Lulin.
# mu_dark is the local part with the zodiacal share split out, as CASTOR's g r i entries are.
# Inert since CASTOR #61 measured Lulin's z' sky on 1267 frames (18.71 band, LOT 18.89): kept for a CASTOR without it.
SKY_OVERRIDES = {
    'lulin': {
        'Sloan_z': {'mu_dark': 19.01, 'zodiacal_share': 0.10},
    },
}


def apply_sky_overrides_doc(doc):
    """SKY_OVERRIDES into the raw presets document (what the browser's Advanced mode reads)."""
    for site, filters in SKY_OVERRIDES.items():
        prof = (doc.get('profiles') or {}).get(site) or {}
        for key, env in filters.items():
            f = (prof.get('filters') or {}).get(key)
            if isinstance(f, dict) and not (f.get('environment') or {}).get('mu_dark'):
                f['environment'] = {**(f.get('environment') or {}), **env}
    return doc


def castor_presets():
    """CASTOR's preset catalogue as Kinder uses it (castorCLI.presets.load), the flatness term zeroed and
    SKY_OVERRIDES filled in."""
    from castorCLI import presets
    cat = presets.load(_CASTOR_PRESETS_PATH)
    for site, filters in SKY_OVERRIDES.items():
        prof = cat.profiles.get(site)
        for key, env in filters.items():
            f = prof.filters.get(key) if prof else None
            if f is not None and not (f.environment and f.environment.mu_dark):
                f.environment = presets.BandSky(**{**(f.environment.model_dump() if f.environment else {}), **env})
    if NO_FLATNESS:
        for prof in cat.profiles.values():
            for cam in prof.cameras.values():
                if getattr(cam, 'camera', None) is not None and hasattr(cam.camera, 'background_flatness_fraction'):
                    cam.camera.background_flatness_fraction = 0.0
    return cat


def zero_flatness(request):
    """An ETC request (ObservationRequest / BatchObservationRequest) with the flatness term zeroed."""
    cam = getattr(getattr(request, 'instrument', None), 'camera', None)
    if NO_FLATNESS and cam is not None and hasattr(cam, 'background_flatness_fraction'):
        cam.background_flatness_fraction = 0.0
    return request

# Absolute path to planners/ov_plot/ (sibling blueprint folder)
_PLANNERS_OV_PLOT_DIR = str(BLUEPRINTS_DIR / 'planners' / 'ov_plot')

# ===============================================================================
# PUBLIC JSON API  (no key required · 1 request / second / IP / endpoint)
# ===============================================================================

_API_DOCS = {
    'api': 'Kinder Astronomy Tools — Public JSON API',
    'rate_limit': '1 request per second per IP per endpoint',
    'cosmology_defaults': {
        'H0': 67.7, 'Om0': 0.309, 'Tcmb0': 2.725,
        'reference': 'Planck 2018 (A&A 641 A6)'
    },
    'endpoints': {
        'GET /api/distance': {
            'description': 'Luminosity distance and/or absolute magnitude from redshift',
            'params': {
                'z':      '(required) redshift',
                'z_err':  '(optional) redshift uncertainty',
                'm':      '(optional) apparent magnitude → enables absolute magnitude output',
                'A':      '(optional) extinction, default 0',
                'H0':     '(optional) Hubble constant km/s/Mpc, default 67.7',
                'Om0':    '(optional) matter density Ω_m, default 0.309',
                'Tcmb0':  '(optional) CMB temperature K, default 2.725',
            },
            'example': '/api/distance?z=0.039&m=15.3&A=0.1',
        },
        'GET /api/coords': {
            'description': 'Convert RA or DEC between HMS/DMS and decimal degrees',
            'params': {
                'ra_hms':  '(optional) RA in hh:mm:ss.s  → returns decimal degrees',
                'ra_deg':  '(optional) RA in decimal °   → returns HMS',
                'dec_dms': '(optional) DEC in ±dd:mm:ss  → returns decimal degrees',
                'dec_deg': '(optional) DEC in decimal °  → returns DMS',
            },
            'note': 'Provide ra_hms OR ra_deg, and/or dec_dms OR dec_deg in one call',
            'example': '/api/coords?ra_hms=12:34:56.78&dec_dms=-23:45:12.34',
        },
        'GET /api/date': {
            'description': 'Convert between MJD, JD and calendar date (UTC)',
            'params': {
                'mjd':  '(optional) Modified Julian Date',
                'jd':   '(optional) Julian Date',
                'date': '(optional) ISO date string, e.g. 2024-06-01T12:00:00',
            },
            'note': 'Provide exactly one of the three parameters',
            'example': '/api/date?mjd=59000.5',
        },
        'GET /api/finding_chart/image': {
            'description': 'Finding chart PNG image returned directly (Content-Type: image/png). Rate limit: 1 req/30s.',
            'params': {
                'ra':         '(required) Right Ascension — HMS or decimal degrees',
                'dec':        '(required) Declination — DMS or decimal degrees',
                'name':       '(optional) Object name label, default "Target"',
                'survey':     '(optional) Image source: DSS2 Red | DESI-color | DESI-r | PS1-color | … (default DESI-color)',
                'fov':        '(optional) Field of view in arcmin, default 10',
                'invert':     '(optional) 1 = white background (single-band surveys only), default 0',
                'mag_limit':  '(optional) Faintest star to annotate (mag), default 15',
                'show_names': '(optional) 0/1 show star names, default 1',
                'show_mag':   '(optional) 0/1 show magnitude labels, default 1',
            },
            'example': '/api/finding_chart/image?ra=12:34:56.78&dec=-23:45:12.34&survey=DESI-color&fov=10',
        },
        'GET /api/objects/<name>': {
            'description': 'Object metadata. Add ?api_key= to also receive photometry and spectroscopy filtered by your access permissions.',
            'auth': 'No key → metadata only (public). Valid api_key → + photometry + spectroscopy.',
            'params': {
                'name':    '(path) Object name: full (AT2025wny, SN2024abc) or year+letters (2025wny)',
                'api_key': '(optional) Your API key — enables photometry and spectroscopy in the response',
            },
            'example': '/api/objects/2025wny',
            'example_auth': '/api/objects/2025wny?api_key=YOUR_KEY',
        },
        'GET /api/query': {
            'description': 'What /api/query/objects can search on: parameters, the classifications with counts, '
                           'sort keys, CSV columns, limits and example URLs',
            'params': {},
            'example': '/api/query',
        },
        'GET /api/query/objects': {
            'description': 'Find objects by type, redshift, discovery date, magnitude, discoverer or position, as '
                           'CSV (default) or JSON. Metadata only, no photometry or spectra. No login: public '
                           'objects; api_key adds the restricted ones you may open. Rate limit: 10 req/10 s.',
            'params': {
                'type': '(optional) e.g. SLSN-I; comma list; SLSN* prefix; AT / Classified',
                'z_min, z_max, discovered_after, discovered_before, mag_min, mag_max, peak_mag_min, '
                'peak_mag_max, peak_abs_mag_min, peak_abs_mag_max, name, discoverer, status':
                    '(optional) filters, see /api/query',
                'ra, dec, radius': '(optional) cone search, radius in arcsec',
                'sort, order, limit, offset, format': '(optional) default discovery_date desc, 1000 rows, csv',
            },
            'example': '/api/query/objects?type=SLSN-I',
        },
        'GET /api/v1/robot/alert': {
            'description': 'For the Lulin observing robot: at most one alert, the newest active and unexpired one '
                           '(Einstein Probe for now), with its ACP script; alert is null when there is none. Run it '
                           'only when its id is larger than the one you ran last (ids only grow). Rate limit: 60 req/min.',
            'params': {},
            'returns': 'alert{id, uid, source, name, telescope, ra, dec, trigger_time, created_at, expires_at, status, '
                       'observable_tonight, max_alt_deg, moon_sep_deg, script, script_sha256} or null',
            'example': '/api/v1/robot/alert',
        },
        'GET /api/v1/robot/alert-run': {
            'description': 'Like /api/v1/robot/alert, but the newest alert shows only while it can be taken right now '
                           'at Lulin: astronomical night (Sun below -18°) and the target at least 30° up. Its script '
                           '#COUNT is cut so the frames (#INTERVAL + 30 s each) end before the target sinks under 20° '
                           'or 30 min after astronomical dawn, whichever is first. alert is null otherwise (reason says '
                           'why). Run it only when its id is larger than the one you ran last. Rate limit: 60 req/min.',
            'params': {},
            'returns': 'alert{...same as /api/v1/robot/alert, script cut to fit, alt_now_deg, count, run_until, '
                       'run_until_reason ("alt" | "dawn")} or null, reason',
            'example': '/api/v1/robot/alert-run',
        },
        'GET /api/visibility/image': {
            'description': 'Nightly visibility (altitude vs time) plot returned as JPEG. Rate limit: 1 req/15s.',
            'params': {
                'date': '(required) Observation date YYYY-MM-DD',
                'ra':   '(required) Target RA — HMS or decimal degrees',
                'dec':  '(required) Target Dec — DMS or decimal degrees',
                'name': '(optional) Target name, default "Target"',
                'lon':  '(optional) Observatory longitude ddd:mm:ss or decimal (default Lulin 120:52:21.5)',
                'lat':  '(optional) Observatory latitude ±dd:mm:ss or decimal (default Lulin 23:28:10.0)',
                'alt':  '(optional) Observatory altitude in metres, default 2800',
                'tz':   '(optional) UTC offset integer, default 8',
            },
            'example': '/api/visibility/image?date=2026-06-07&ra=12:34:56.78&dec=-23:45:12.34',
        },
    },
}

_FINDING_CHART_SURVEYS = [
    {'value': 'DSS2 Red',   'group': 'DSS', 'label': 'DSS2 Red'},
    {'value': 'DSS2 Blue',  'group': 'DSS', 'label': 'DSS2 Blue'},
    {'value': 'DSS2 IR',    'group': 'DSS', 'label': 'DSS2 IR'},
    {'value': 'DSS',        'group': 'DSS', 'label': 'DSS1'},
    {'value': 'DESI-color', 'group': 'DESI Legacy Survey DR10', 'label': 'DESI LS — Color (grz)', 'default': True},
    {'value': 'DESI-g',     'group': 'DESI Legacy Survey DR10', 'label': 'DESI LS — g-band'},
    {'value': 'DESI-r',     'group': 'DESI Legacy Survey DR10', 'label': 'DESI LS — r-band'},
    {'value': 'DESI-z',     'group': 'DESI Legacy Survey DR10', 'label': 'DESI LS — z-band'},
    {'value': 'DESI-i',     'group': 'DESI Legacy Survey DR10', 'label': 'DESI LS — i-band'},
    {'value': 'PS1-color',  'group': 'Pan-STARRS (PS1)',        'label': 'PS1 — Color (gri)'},
    {'value': 'PS1-g',      'group': 'Pan-STARRS (PS1)',        'label': 'PS1 — g-band'},
    {'value': 'PS1-r',      'group': 'Pan-STARRS (PS1)',        'label': 'PS1 — r-band'},
    {'value': 'PS1-i',      'group': 'Pan-STARRS (PS1)',        'label': 'PS1 — i-band'},
    {'value': 'PS1-z',      'group': 'Pan-STARRS (PS1)',        'label': 'PS1 — z-band'},
    {'value': 'PS1-y',      'group': 'Pan-STARRS (PS1)',        'label': 'PS1 — y-band'},
]
