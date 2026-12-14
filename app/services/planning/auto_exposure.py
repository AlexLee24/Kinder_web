"""Auto exposure of Daily Trigger SLT targets, from CASTOR.

Each filter gets CASTOR's Simple-mode plan (castorCLI.plan.compute_plan, the calculator on /exposure_time_calculator):
the frame length and count that reach the target's S/N (default 20) for the magnitude it had last, at the hour
tonight the target stands highest at Lulin.

Magnitudes (from the target's Transient page, detections only): each filter its latest detection of the last 3 days,
else the brightest detection of those 3 days in any filter; only with nothing in 3 days, going back: the filter's
latest, else the latest in any filter; with no photometry, the magnitude typed on the target (none: no auto exposure).

Filters: the ones picked on the target (auto_plan, e.g. 'up,gp,rp,ip,zp'; default all five), however long they take;
a plan over MAX_TOTAL_S is flagged, with what g + r or r alone would take. Every filter is computed, so the form can
change the pick without asking CASTOR again.

update_all() refreshes every SLT auto target (magnitude, plan, filters): daily at 12:00 UTC+8 and after the
auto photometry bot has measured last night.
"""
import logging
import math
import re
from datetime import datetime, timedelta, timezone

logger = logging.getLogger(__name__)

# (script filter, band, CASTOR filter)
BANDS = (('up', 'u', 'Sloan_u'), ('gp', 'g', 'Sloan_g'), ('rp', 'r', 'Sloan_r'), ('ip', 'i', 'Sloan_i'), ('zp', 'z', 'Sloan_z'))
ALL = tuple(sf for sf, _, _ in BANDS)
PLANS = {'all': ALL, 'gri': ('gp', 'rp', 'ip'), 'gr': ('gp', 'rp'), 'r': ('rp',)}     # the shorter plans offered when the pick runs long
DEFAULT_SNR = 20.0
# S/N when the target sets none (the user's rule, 2026-11-26): from its brightest magnitude in the plan
AUTO_SNR_SPLIT_MAG = 19.0
AUTO_SNR_BRIGHT = AUTO_SNR_FAINT = 10.0     # blank S/N: always 10 (user rule 2026-11-26; was 20 fainter than 19 mag)


def auto_snr(mags):
    """(S/N, brightest magnitude) for a target without its own S/N, from the magnitudes its plan uses."""
    brightest = min(m['mag'] for m in mags.values())
    return (AUTO_SNR_BRIGHT if brightest <= AUTO_SNR_SPLIT_MAG else AUTO_SNR_FAINT), brightest
MAX_TOTAL_S = 30 * 60          # a plan longer than this at the telescope is flagged
# Shortest frame per filter: CASTOR answers for the target alone and would give a 17 mag target 60 s or less, but
# template subtraction needs field stars to align on. What SLT frames did, 2026-11-15..25 auto photometry: z TS
# needs ~19 mag (3 sigma) of depth: 150 s failed 2 of 3 (16.8-16.9 mag), 300 s worked 4 of 6 (the 2 failures were a
# Pan-STARRS alignment, 19.4-19.7 mag deep), stacks always; g r i at 150 s always worked (60 s never tried); u is
# stacked two by two at 300 s. A target bright enough to saturate gets shorter frames (SAT_MARGIN).
MIN_EXP_S = {'up': 300, 'gp': 150, 'rp': 150, 'ip': 150, 'zp': 300}
MAX_EXP_S = 300               # longest single frame: a fainter target gets more 300 s frames, not longer ones
FRAME_STEPS = (150,)          # frame lengths besides CASTOR's own (150 s: what SLT has been taking)
SAT_MARGIN = 0.7              # a frame at most 70% of CASTOR's saturation time for the target
SITE, TELESCOPE = 'lulin', 'SLT'
# CASTOR camera presets per telescope, with the names the lab uses; SLT has had several, the target picks one
# (default Andor934). LOT (1 m, Sophia) reaches SLT's depth ~10x sooner, so 60 s is its shortest frame in every filter.
CAMERAS = {'SLT': {'SLT_DU934P': 'Andor934', 'SLT_DZ936': 'Andor936'}, 'LOT': {'Sophia': 'Sophia'}}
DEFAULT_CAMERA = {'SLT': 'SLT_DU934P', 'LOT': 'Sophia'}
CAMERA = DEFAULT_CAMERA['SLT']
MIN_EXP_LOT_S = 60


_last_cache = {}
LAST_TTL_S = 3600


def last_camera(telescope):
    """(CASTOR preset, last frames) for a target without its own camera: the camera the telescope's last measured
    night was taken with (cached an hour); the telescope's default when that is unknown."""
    import time
    hit = _last_cache.get(telescope)
    if not hit or time.time() - hit[0] > LAST_TTL_S:
        try:
            hit = (time.time(), last_frames(telescope))
        except Exception:
            logger.exception('auto exposure: last frames of %s', telescope)
            hit = (time.time(), None)
        _last_cache[telescope] = hit
    last = hit[1]
    by_name = {v: k for k, v in CAMERAS.get(telescope, {}).items()}
    return (by_name.get((last or {}).get('camera')) or DEFAULT_CAMERA.get(telescope, CAMERA)), last


def camera_for(telescope, camera=None):
    """The CASTOR camera preset for a target: its own when the telescope has it, else the telescope's default."""
    tel = telescope if telescope in CAMERAS else TELESCOPE
    return camera if camera in CAMERAS[tel] else DEFAULT_CAMERA[tel]


# a frame's camera, from its file name (..._SLT_Andor-DZ936_bin1_...): the lab's name for it
FRAME_CAMERA_RE = re.compile(r'_(SLT|LOT)_([^_]+)_bin', re.I)


def camera_name(token):
    t = str(token or '')
    for key, name in (('DZ936', 'Andor936'), ('DU934', 'Andor934'), ('U9000', 'Apogee U9000'), ('SOPHIA', 'Sophia')):
        if key in t.upper():
            return name
    return t


def last_frames(telescope, name=None):
    """{'night', 'camera'} of the last night the automatic photometry measured frames of this telescope (of this
    target, with name); None when there is none. All filters of a night come from the same camera."""
    from app.db import get_db_connection
    sql = ("SELECT night, phot FROM obs.auto_phot WHERE telescope = %s AND jsonb_array_length(phot) > 0"
           + (r" AND regexp_replace(target, '\s+', '', 'g') = %s" if name else '') + " ORDER BY night DESC LIMIT 5")
    args = [telescope] + ([re.sub(r'\s+', '', name)] if name else [])
    with get_db_connection() as conn:
        cur = conn.cursor()
        cur.execute(sql, args)
        rows = cur.fetchall()
    for night, phot in rows:
        for p in phot or []:
            m = FRAME_CAMERA_RE.search(str(p.get('image') or ''))
            if m:
                return {'night': night.isoformat(), 'camera': camera_name(m.group(2))}
    return None
LULIN = ('120:52:21.5', '23:28:10.0', 2800)
TZ8 = timezone(timedelta(hours=8))
MIN_ALT_DEG = 20


class NoMagnitude(ValueError):
    pass


def selection(choice):
    """The script filters picked for a target, in u g r i z order: 'up,rp' (or a list); the old plan names (auto,
    all, gr, r) still read; nothing valid means all five."""
    if isinstance(choice, str) and choice in PLANS:
        return list(PLANS[choice])
    items = choice.split(',') if isinstance(choice, str) else list(choice or [])
    picked = {str(x).strip().lower() for x in items}
    out = [sf for sf in ALL if sf in picked]
    return out or list(ALL)


def _band(f):
    s = str(f or '').strip().lower()
    return s[:-1] if len(s) > 1 and s.endswith('p') else s


# ── magnitudes ──────────────────────────────────────────────────────────────

def _obj_id(cur, name):
    from app.db.transient import _resolve_obj_id_with_prefix
    name = re.sub(r'\s+', '', str(name or ''))
    if not name:
        return None
    if not name.upper().startswith('EP'):
        return _resolve_obj_id_with_prefix(cur, name)
    cur.execute("SELECT obj_id FROM transient.objects WHERE internal_name ILIKE %s "
                "OR EXISTS (SELECT 1 FROM unnest(tag) t(v) WHERE t.v ILIKE %s) LIMIT 1", (f'%{name}%', f'%{name}%'))
    row = cur.fetchone()
    return row[0] if row else None


def latest_detections(name):
    """The target's detections on its Transient page, newest first: [{'mag', 'mjd', 'filter', 'source'}]. Detections
    only (a limit has no error)."""
    from app.db import get_db_connection
    with get_db_connection() as conn:
        cur = conn.cursor()
        oid = _obj_id(cur, name)
        if oid is None:
            return []
        cur.execute('SELECT mag, "MJD", filter, source FROM transient.photometry WHERE obj_id = %s AND mag IS NOT NULL '
                    'AND mag > 0 AND mag_err IS NOT NULL ORDER BY "MJD" DESC', (oid,))
        rows = cur.fetchall()
    return [{'mag': float(m), 'mjd': float(t), 'filter': f, 'source': src or ''} for m, t, f, src in rows]


def latest_by_object(names):
    """{object name (bare, as in transient.objects): its latest detection's magnitude}, in one query: the Newest Mag
    the target form fills in when an object is picked (the same one the daily update writes)."""
    from app.db import get_db_connection
    names = [n for n in set(names or []) if n]
    if not names:
        return {}
    with get_db_connection() as conn:
        cur = conn.cursor()
        cur.execute('SELECT DISTINCT ON (o.name) o.name, p.mag FROM transient.photometry p JOIN transient.objects o '
                    'ON o.obj_id = p.obj_id WHERE o.name = ANY(%s) AND p.mag IS NOT NULL AND p.mag > 0 '
                    'AND p.mag_err IS NOT NULL ORDER BY o.name, p."MJD" DESC', (names,))
        return {n: float(m) for n, m in cur.fetchall()}


RECENT_DAYS = 3               # 'recent' photometry: the last 3 days
MAX_AGE_DAYS = 30             # older detections are not used at all (the user's rule, 2026-11-26)


def _mjd_now():
    return datetime.now(timezone.utc).timestamp() / 86400 + 40587


def magnitudes(name, typed_mag=None, detections=None, now_mjd=None):
    """{script filter: {'mag', 'from', 'filter', 'mjd', 'source'}} for the five filters. Per filter:
    'own'     its latest detection in that filter within RECENT_DAYS;
    'bright'  else the brightest detection in any filter within RECENT_DAYS;
    only with no detection at all in RECENT_DAYS, going back: 'own_old' its latest in that filter, else 'other' the
    latest in any filter; else 'typed' the magnitude typed on the target. Nothing: NoMagnitude."""
    det = latest_detections(name) if detections is None else list(detections)
    now = _mjd_now() if now_mjd is None else now_mjd
    det = sorted((d for d in det if d['mjd'] >= now - MAX_AGE_DAYS), key=lambda d: -d['mjd'])
    recent = [d for d in det if d['mjd'] >= now - RECENT_DAYS]
    typed = None
    try:
        typed = float(str(typed_mag).lstrip('>').strip()) if typed_mag not in (None, '') else None
    except ValueError:
        typed = None
    out = {}
    for sf, b, _ in BANDS:
        mine = [d for d in det if _band(d['filter']) == b]
        if recent:
            own = [d for d in recent if _band(d['filter']) == b]
            d, how = (own[0], 'own') if own else (min(recent, key=lambda x: x['mag']), 'bright')
        elif mine:
            d, how = mine[0], 'own_old'
        elif det:
            d, how = det[0], 'other'
        elif typed is not None:
            out[sf] = {'mag': typed, 'from': 'typed'}
            continue
        else:
            raise NoMagnitude(f'{name} has no photometry on Kinder in the last {MAX_AGE_DAYS} days: type a magnitude in the Mag column')
        out[sf] = {'mag': d['mag'], 'from': how, 'filter': d['filter'], 'mjd': d['mjd'], 'source': d['source']}
    return out


# ── tonight ─────────────────────────────────────────────────────────────────

def best_time(ra, dec, day=None):
    """(UTC datetime, altitude in degrees) of the target's highest point at Lulin between the evening and morning
    astronomical twilight of the night starting on `day` (UTC+8; default today)."""
    import ephem
    day = day or datetime.now(TZ8).date()
    o = ephem.Observer()
    o.lon, o.lat, o.elevation = LULIN
    o.horizon = '-18'
    o.date = ephem.Date(datetime(day.year, day.month, day.day, 4, 0))          # 12:00 UTC+8
    sun = ephem.Sun()
    try:
        start, end = o.next_setting(sun, use_center=True), o.next_rising(sun, use_center=True)
    except (ephem.AlwaysUpError, ephem.NeverUpError):
        start, end = ephem.Date(o.date + 7 / 24), ephem.Date(o.date + 17 / 24)
    star = ephem.FixedBody()
    star._ra, star._dec, star._epoch = ephem.degrees(math.radians(float(ra))), ephem.degrees(math.radians(float(dec))), ephem.J2000
    best = None
    t = start
    while t <= end:
        o.date = t
        star.compute(o)
        alt = math.degrees(star.alt)
        if best is None or alt > best[1]:
            best = (t, alt)
        t = ephem.Date(t + 10 * ephem.minute)
    when = best[0].datetime().replace(tzinfo=timezone.utc, microsecond=0)
    return when, best[1]


# ── CASTOR ──────────────────────────────────────────────────────────────────

_catalogue = None


def _castor():
    global _catalogue
    import app.paths  # noqa: F401  (puts the vendored CASTOR on sys.path)
    from castorCLI import plan, presets
    if _catalogue is None:
        from app.blueprints.astronomy_tools.helpers import castor_presets
        _catalogue = castor_presets()             # the flatness term left out (helpers.NO_FLATNESS)
    return plan, _catalogue


class _NoMoon:
    """The preset catalogue with CASTOR's moonlight left out (environment.auto_calc_background False): the sky is
    the site's moonless mu_dark. Everything else is the catalogue's own."""
    def __init__(self, cat):
        self._cat = cat

    def __getattr__(self, k):
        return getattr(self._cat, k)

    def resolve(self, *a, **kw):
        frag = self._cat.resolve(*a, **kw)
        frag.setdefault('environment', {})['auto_calc_background'] = False
        return frag


class _Env:
    """The preset catalogue with environment fields set for this plan (transparency from the form, …)."""
    def __init__(self, cat, **env):
        self._cat, self._env = cat, env

    def __getattr__(self, k):
        return getattr(self._cat, k)

    def resolve(self, *a, **kw):
        frag = self._cat.resolve(*a, **kw)
        frag.setdefault('environment', {}).update(self._env)
        return frag


def _fwhm(cat, telescope=TELESCOPE):
    """The typical delivered FWHM on that telescope (CASTOR TelescopeEntry.median_fwhm), else the site's seeing."""
    try:
        rig = cat.profile(SITE).telescopes.get(telescope)
        if rig is not None and getattr(rig, 'median_fwhm', None):
            return float(rig.median_fwhm)
        return float(cat.profile(SITE).median_seeing_fwhm or 1.4)
    except Exception:
        return 1.4


def _transparency(cat):
    """The site's typical-night transparency (CASTOR environment.transparency), 1 = clear."""
    try:
        return float(cat.profile(SITE).environment.transparency or 1.0)
    except Exception:
        return 1.0


FWHM_RANGE, TRANSPARENCY_RANGE = (0.5, 10.0), (0.05, 1.0)


def clean_conditions(raw):
    """{'fwhm', 'transparency'} a person set for a target (blank: the telescope's typical value), or {}."""
    out = {}
    for key, (lo, hi) in (('fwhm', FWHM_RANGE), ('transparency', TRANSPARENCY_RANGE)):
        try:
            v = float((raw or {}).get(key))
        except (TypeError, ValueError):
            continue
        if lo <= v <= hi:
            out[key] = round(v, 3)
    return out


def conditions(telescope=TELESCOPE, cond=None):
    """(fwhm, transparency, defaults) a plan uses: what the person set, else the telescope's typical values."""
    _, cat = _castor()
    d = {'fwhm': _fwhm(cat, telescope), 'transparency': _transparency(cat)}
    c = clean_conditions(cond)
    return c.get('fwhm', d['fwhm']), c.get('transparency', d['transparency']), d


def _castor_has_transparency():
    try:
        from castor import schema
        return 'transparency' in schema.EnvironmentCondition.model_fields
    except Exception:
        return False


def _catalogue_for(cat, moon, transparency):
    if _castor_has_transparency():          # CASTOR #63; an older CASTOR plans for a clear night
        cat = _Env(cat, transparency=transparency)
    return cat if moon else _NoMoon(cat)


def plan_filter(castor_filter, ra, dec, mag, snr, when, min_exp=None, telescope=TELESCOPE, camera=None, moon=True, cond=None):
    """CASTOR's plan for one filter on SLT (or LOT), frames at least min_exp s (default: MIN_EXP_S of that filter on
    SLT, MIN_EXP_LOT_S on LOT): {'status', 'exp', 'count', 'elapsed', 'snr', 'sat_s'} (exp None when no frame works)."""
    if min_exp is None:
        min_exp = MIN_EXP_LOT_S if telescope == 'LOT' else next((MIN_EXP_S[sf] for sf, _, cf in BANDS if cf == castor_filter), 60)
    plan, cat = _castor()
    fwhm, transparency, _ = conditions(telescope, cond)
    cat = _catalogue_for(cat, moon, transparency)     # moon False: a moonless sky (the form's "Ignore the Moon")
    kw = dict(site=SITE, telescope=telescope, camera=camera_for(telescope, camera), optic_filter=castor_filter, ra=float(ra), dec=float(dec),
              mag=float(mag), observing_time_utc=when.isoformat().replace('+00:00', 'Z'), fwhm=fwhm)
    r = plan.compute_plan(cat, **kw, target_snr=float(snr))
    rec, status = r.get('recommended'), r.get('status')
    if not rec:
        return {'status': status, 'exp': None, 'count': None, 'elapsed': None, 'snr': None}
    if rec['exp_s'] > MAX_EXP_S:     # as many MAX_EXP_S frames as reach the S/N (CASTOR's row for that length)
        row = next((x for x in r.get('rows') or [] if x['exp_s'] == MAX_EXP_S), None)
        if row is None:
            n = max(1, math.ceil(rec['total_s'] / MAX_EXP_S))
            row = plan.compute_snr(cat, **kw, single_exp_time=MAX_EXP_S, num_exposures=n)['chosen']
            while row['snr'] < float(snr) and n < 200:
                n += 1
                row = plan.compute_snr(cat, **kw, single_exp_time=MAX_EXP_S, num_exposures=n)['chosen']
        rec = row
    # longer frames than CASTOR's, up to min_exp, but never into saturation: the target's peak pixel must stay below
    # full well with SAT_MARGIN to spare (better seeing than the median 1.4" puts more light in the peak)
    t_sat = float(r['conditions'].get('saturation_time_s') or 0)
    # (CASTOR's own pick can sit just under saturation too: mag 11 in r, 15 s of a 17.4 s limit)
    want = max(rec['exp_s'], min_exp)
    steps = set(plan.SHORT_EXPOSURES) | set(plan.PREFERRED_EXPOSURES) | set(FRAME_STEPS)
    safe = [t for t in sorted(steps) if t <= want and t < t_sat * SAT_MARGIN]
    if safe and safe[-1] != rec['exp_s']:
        t = safe[-1]
        rec = plan.compute_snr(cat, **kw, single_exp_time=t, num_exposures=max(1, math.ceil(rec['total_s'] / t)))['chosen']
    return {'status': status, 'exp': int(rec['exp_s']), 'count': int(rec['frames']), 'elapsed': int(rec['elapsed_s']),
            'snr': round(float(rec['snr']), 1), 'sat_s': round(t_sat, 1), 'sky': _num(r['conditions'].get('sky_mag_arcsec2'))}


def snr_for(castor_filter, ra, dec, mag, exp, count, when, telescope=TELESCOPE, camera=None, moon=True, cond=None):
    """CASTOR's S/N for count frames of exp s in one filter at `when` (the target form: frames typed by hand)."""
    plan, cat = _castor()
    fwhm, transparency, _ = conditions(telescope, cond)
    cat = _catalogue_for(cat, moon, transparency)
    kw = dict(site=SITE, telescope=telescope, camera=camera_for(telescope, camera), optic_filter=castor_filter, ra=float(ra), dec=float(dec),
              mag=float(mag), observing_time_utc=when.isoformat().replace('+00:00', 'Z'), fwhm=fwhm)
    row = plan.compute_snr(cat, **kw, single_exp_time=float(exp), num_exposures=int(count))['chosen']
    return round(float(row['snr']), 1)


def _num(v, nd=2):
    try:
        return round(float(v), nd)
    except (TypeError, ValueError):
        return None


def moon_effect(castor_filter, ra, dec, when, telescope=TELESCOPE, camera=None):
    """How much the Moon brightens the sky under the target at `when`, by CASTOR (Krisciunas & Schaefer 1991 on the
    site's moonless sky): {'sky', 'dark', 'dmag', 'factor', 'level', 'illum', 'sep', 'moon_alt'}. dmag is the sky's
    brightening (mag/arcsec2); factor = 10**(0.4 dmag) is the extra exposure a sky-limited target needs."""
    plan, cat = _castor()
    kw = dict(site=SITE, telescope=telescope, camera=camera_for(telescope, camera), optic_filter=castor_filter, ra=float(ra),
              dec=float(dec), mag=20.0, observing_time_utc=when.isoformat().replace('+00:00', 'Z'), fwhm=_fwhm(cat, telescope),
              single_exp_time=60, num_exposures=1)
    lit = plan.compute_snr(cat, **kw)['conditions']
    dark = plan.compute_snr(_NoMoon(cat), **kw)['conditions']
    sky, dsky = _num(lit.get('sky_mag_arcsec2')), _num(dark.get('sky_mag_arcsec2'))
    dmag = round(max(0.0, dsky - sky), 2) if sky is not None and dsky is not None else None
    factor = round(10 ** (0.4 * dmag), 2) if dmag is not None else None
    level = None if dmag is None else ('none' if dmag < 0.1 else 'low' if dmag < 0.5 else 'moderate' if dmag < 1.2 else 'high')
    return {'sky': sky, 'dark': dsky, 'dmag': dmag, 'factor': factor, 'level': level,
            'illum': _num(lit.get('moon_illumination'), 3), 'sep': _num(lit.get('moon_separation_deg'), 1),
            'moon_alt': _num(lit.get('moon_elevation_deg'), 1)}


WHY = {'saturated': 'saturates even the shortest frame', 'unreachable': 'cannot reach the S/N (sky background)',
       'below_horizon': 'not above the horizon tonight'}


def clean_mags(m):
    """{script filter: magnitude} typed on a target (5 to 30 mag), the rest dropped."""
    out = {}
    for sf, v in (m or {}).items():
        try:
            v = float(str(v).lstrip('>').strip())
        except (TypeError, ValueError):
            continue
        if sf in ALL and 5 <= v <= 30:
            out[sf] = round(v, 2)
    return out


def compute(name, ra, dec, typed_mag=None, snr=None, choice=None, day=None, detections=None, now_mjd=None,
            telescope=TELESCOPE, camera=None, mags_set=None, moon=True, cond=None):
    """The target's plan for tonight for the filters picked (choice), at its own S/N or (snr None) auto_snr's.
    Raises NoMagnitude when there is nothing to compute it from."""
    picked = selection(choice)
    # a magnitude typed for a filter (the form's MAG column) replaces the automatic one; 'auto_mag' keeps that
    mags_set = clean_mags(mags_set)
    if typed_mag in (None, '') and mags_set:
        typed_mag = min(mags_set.values())          # no photometry: the typed ones stand in for the rest
    mags = magnitudes(name, typed_mag, detections, now_mjd)
    for sf, v in mags_set.items():
        mags[sf] = {'mag': v, 'from': 'set', 'auto_mag': mags[sf]['mag'], 'auto_from': mags[sf]['from']}
    snr_auto = not snr
    camera_auto = camera not in CAMERAS.get(telescope, {})
    if camera_auto:                         # no camera of its own: the one the telescope last used
        camera, _ = last_camera(telescope)
    snr, brightest = (auto_snr(mags) if snr_auto else (float(snr), min(m['mag'] for m in mags.values())))
    when, alt = best_time(ra, dec, day)
    filters, notes = {}, []
    for sf, b, cf in BANDS:
        p = plan_filter(cf, ra, dec, mags[sf]['mag'], snr, when, telescope=telescope, camera=camera, moon=moon, cond=cond)
        filters[sf] = {**p, **mags[sf]}
        if p['exp'] is None:
            notes.append(f'{b}: {WHY.get(p["status"], p["status"])}')
    options = {}
    for k, fs in PLANS.items():
        usable = [sf for sf in fs if filters[sf]['exp']]
        options[k] = {'total_s': sum(filters[sf]['elapsed'] for sf in usable), 'filters': usable}
    usable = [sf for sf in picked if filters[sf]['exp']]
    plan = [{'filter': sf, 'exp': filters[sf]['exp'], 'count': filters[sf]['count']} for sf in usable]
    total = sum(filters[sf]['elapsed'] for sf in usable)
    if alt < MIN_ALT_DEG:
        notes.append(f'highest tonight only {alt:.0f}°')
    try:                                    # the Moon's effect at that time, in r (shown whether or not it is planned for)
        moon_fx = moon_effect('Sloan_r', ra, dec, when, telescope=telescope, camera=camera)
    except Exception:
        moon_fx = None
    return {'computed_at': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'night': (day or datetime.now(TZ8).date()).isoformat(),
            'when': when.isoformat(), 'alt': round(alt, 1), 'telescope': telescope, 'camera': camera_for(telescope, camera),
            'camera_name': CAMERAS[telescope][camera_for(telescope, camera)], 'camera_auto': camera_auto, 'snr': snr, 'snr_auto': snr_auto, 'brightest': round(brightest, 2), 'selected': picked, 'total_s': total,
            'filters': filters, 'options': options, 'plan': plan, 'too_long': total > MAX_TOTAL_S,
            'max_total_s': MAX_TOTAL_S, 'min_exp_s': MIN_EXP_S, 'notes': notes, 'latest': _latest(mags),
            'moon': moon_fx, 'moon_ignored': not moon, 'conditions': _conditions_out(telescope, cond)}


def _conditions_out(telescope, cond):
    """What the plan assumed, and the defaults, for the form: {'fwhm', 'transparency', 'default': {...}, 'custom'}."""
    fwhm, transparency, d = conditions(telescope, cond)
    return {'fwhm': fwhm, 'transparency': transparency, 'default': d, 'custom': bool(clean_conditions(cond))}


def _latest(mags):
    """The newest detection the plan was computed from ({'mag', 'filter', 'mjd', 'source'}), None when typed."""
    ds = [m for m in mags.values() if m.get('from') not in ('typed', 'set') and m.get('mjd') is not None]
    if not ds:
        return None
    d = max(ds, key=lambda m: m['mjd'])
    return {k: d.get(k) for k in ('mag', 'filter', 'mjd', 'source')}


def latest_mag(result):
    """The magnitude to show on the target (its Newest Mag): the latest detection it was computed from."""
    d = result.get('latest') or _latest(result.get('filters') or {})
    return d['mag'] if d else None


def apply(target, **kw):
    """Compute and store one target's plan (its filters follow it). Returns the result, or raises NoMagnitude."""
    from app.db.obs import set_auto_exposure_result
    res = compute(target['name'], target['ra'], target['dec'], None,          # its stored mag may be old: not used target.get('auto_snr') or None,
                  target.get('auto_plan'), telescope=(target.get('telescope') or TELESCOPE).upper(),
                  camera=target.get('auto_camera'), mags_set=target.get('auto_mags'),
                  moon=not target.get('auto_no_moon'), cond=target.get('auto_conditions'), **kw)
    set_auto_exposure_result(target['id'], res, filters=res['plan'] or None, mag=latest_mag(res))
    return res


def update_all(day=None):
    """Every active auto-exposure target (SLT and LOT): tonight's plan from its latest magnitudes. A summary line."""
    from app.db.obs import get_observation_targets, set_auto_exposure_result
    done, failed = 0, []
    for t in get_observation_targets(active_only=True):
        if not t.get('auto_exposure') or (t.get('telescope') or '').upper() not in CAMERAS:
            continue
        try:
            apply(t, day=day)
            done += 1
        except NoMagnitude as e:
            prev = t.get('auto_result') or {}
            set_auto_exposure_result(t['id'], {**prev, 'error': str(e), 'computed_at': datetime.now(timezone.utc).isoformat(timespec='seconds')})
            failed.append(t['name'])
        except Exception:
            logger.exception('auto exposure: %s', t.get('name'))
            failed.append(t['name'])
    line = f'auto exposure: {done} targets planned' + (f'; failed: {", ".join(failed)}' if failed else '')
    logger.info(line)
    return line
